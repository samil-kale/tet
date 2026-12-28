import * as path from "node:path";
import { AGENTS, agentInstalled, getAgent } from "../agents";

import type { AgentDefinition, AgentSessionInfo } from "../agents/agent";
import { agentHomes } from "../agents/homes";
import { errorMessage } from "../../shared/errors";
import type { ControlEvent, HookEvent } from "../../shared/ctl";
import type { ControlSide } from "../../shared/ctl-side";
import { hasSandbox } from "../agents/agent";
import type { AgentId } from "../../shared/types/agents";
import type { ProjectCommand, ProjectRef } from "../../shared/types/project";
import type { ActionResult } from "../../shared/types/action";
import {
  LINK_KINDS,
  type HandoverResult,
  type LinkRef,
  type LinkResult,
  type TabDescriptor,
  type InspectedTab,
} from "../../shared/types/terminals";
import type { RuntimeRef } from "../store/runtime-ref";
import type { HostSetups } from "./host-setup";
import type { TrackedLinks } from "./tracked-links";
import { forgetSessionLinks, linkedOfSession } from "../store/session-links";
import { dropsDir } from "../store/project-dirs";
import { readSbxSettings } from "../store/tet-json";
import type { SbxLocalStore } from "../sbx/sbx-local";
import type { SettingsStore } from "../store/settings";
import type { AgentRuntime } from "./agent-runtime";
import { ArchivedTabs } from "./archived-tabs";
import { PlaceResolver } from "./place-resolver";
import type { spawnAgentProcess, TerminalEnv } from "./pty";
import { SessionRemovals } from "./session-removals";
import { HostPlace, SandboxPlace } from "./tab-place";
import type { PlaceContext, TabPlace } from "./tab-place";
import { removeHandoverCopy, TabRuns, type RunCallbacks } from "./tab-runs";
import type { ProgramStatus } from "./program-status";
import type { InitialFile } from "./tab-state";
import {
  applyHookReport,
  applyProgramStatus,
  bindReportedSession,
  notificationFor,
  type HookNotification,
  type NotificationKind,
} from "./turn-reports";
import { awaitsClaim, sessionFieldsOf, settleWithoutProcess, titleUnsettled, toDescriptor, type TabState } from "./tab-state";
import { ReconcileScheduler } from "./reconcile-scheduler";
import { StartIndicators } from "./start-indicators";
import { logError } from "../util/error-log";
import { PLATFORM } from "../util/host-platform";

// How far back `tet-ctl events-tail` can look.
const MAX_RECORDED_EVENTS = 200;
// Across managers, so a repository or worktree reopened in this run never reuses a closed tab's id,
// and so its token; after a stamp of the run, so a shell the window brings back under its id
// (`restore`) never meets a tab of this one.
const RUN_STAMP = Date.now().toString(36);
let newTabCounter = 0;

export interface SessionManagerCallbacks extends RunCallbacks {
  onTabs: (ref: ProjectRef, tabs: TabDescriptor[]) => void;
  /** All archived tabs, on every change. */
  onArchived: (ref: ProjectRef, tabs: TabDescriptor[]) => void;
  /** Whether anything here is still starting: drives the Tabs section's bar. */
  onStartupProgress: (ref: ProjectRef, show: boolean) => void;
  /** Of a turn told in the tab's output (program-status.ts); a hook's goes with its answer
   *  (HookOutcome). */
  onNotification: (ref: ProjectRef, tabId: string, notification: HookNotification) => void;
}

export interface HookOutcome {
  /** What the hook prints back into its agent (AgentHooks.reply). */
  stdout: string;
  /** None where the notification settings say so. */
  notification?: HookNotification;
}

/**
 * The terminal tabs of a project's repository or one of its worktrees, mirroring the agents'
 * persisted sessions: each session found at open becomes a tab. Closing a tab deletes its session
 * (`closeTabs`, `tet-ctl`); the window's close keeps it (`closeKeepingSessions`) as an archived
 * tab (store/archive.ts), with no process, until it is reopened or deleted.
 */
export class TabSessionManager {
  private tabs: TabState[] = [];
  private readonly archived: ArchivedTabs;
  private readonly places: PlaceResolver;
  private readonly runtimes = new Map<AgentId, AgentRuntime>();
  /** The sessions being deleted, of open and archived tabs: reconcile must not claim them again. */
  private readonly removals = new SessionRemovals();
  /** Tabs gone from the UI whose persisted session must still be claimed for deletion. */
  private readonly detachedTabs: TabState[] = [];
  private readonly recorded: ControlEvent[] = [];
  private readonly runs: TabRuns;
  /** Closed: nothing still in flight may start anything back up. */
  private disposed = false;
  private readonly indicators = new StartIndicators(
    (show) => this.callbacks.onStartupProgress(this.at.ref, show),
    () => this.postTabs(),
  );
  /** The tabs on screen, as last reported (`setOnScreen`). */
  private onScreen: ReadonlySet<string> = new Set();
  /** `bootstrap`'s listing of every agent's sessions. */
  private listing: Promise<void> = Promise.resolve();
  /** Whether the window has brought back its tabs (`restore`), and what the start phase waits on
   *  for it (`bootstrap`); settled by `dispose` too, so a closed one stops waiting. */
  private restoredByWindow = false;
  private resolveWindowRestored: () => void = () => undefined;
  private readonly windowRestored = new Promise<void>((resolve) => {
    this.resolveWindowRestored = resolve;
  });

  constructor(
    /** The repository or worktree its tabs run in; it takes the project's SBX settings
     *  (sbx-local.ts) and tet.json (tet-json.ts's configRoot). */
    readonly at: RuntimeRef,
    private readonly dataRoot: string,
    private readonly settings: Pick<SettingsStore, "get">,
    private readonly sbxLocal: SbxLocalStore,
    private readonly hostSetups: HostSetups,
    /** The registry's, shared by the project's repository and worktrees. */
    private readonly trackedLinks: TrackedLinks,
    terminalEnv: TerminalEnv,
    private readonly callbacks: SessionManagerCallbacks,
    /** A test's stands in for the pty. */
    spawnProcess?: typeof spawnAgentProcess,
  ) {
    this.places = new PlaceResolver(at, settings, sbxLocal, {
      placeContext: (agent, executable) => this.placeContext(agent, executable),
      onNotice: (severity, message) => this.callbacks.onNotice(severity, message),
      sandboxChannel: () => ({ control: terminalEnv.control(), dataRoot }),
      sandboxAccount: (host) => terminalEnv.sandboxAccount(host),
    });
    this.archived = new ArchivedTabs(dataRoot, at.ref, {
      agentOf: (tab) => this.runtimeFor(tab.agentId).agent,
      placeOf: (tab) => this.placeOf(tab),
      descriptorsOf: (tabs) => this.descriptorsOf(tabs),
      removals: this.removals,
      takeOut: (tab) => this.takeOut(tab),
      reopened: (tab) => {
        this.tabs.push(tab);
        this.postTabs();
      },
      onChanged: (tabs) => {
        if (!this.disposed) {
          this.callbacks.onArchived(this.at.ref, tabs);
        }
      },
      removeHandoverCopy,
    });
    this.runs = new TabRuns(
      at,
      settings,
      terminalEnv,
      callbacks,
      {
        tabOf: (tabId) => this.tabOf(tabId),
        isOpen: (tab) => this.tabs.includes(tab),
        runtimeFor: (agentId) => this.runtimeFor(agentId),
        canStart: (runtime) => this.canStart(runtime),
        placeOf: (tab) => this.placeOf(tab),
        resolvePlace: (tab, places) => this.places.resolvePlace(tab, places),
        postTabs: () => this.postTabs(),
        programStatus: (tabId, status) => this.programStatus(tabId, status),
        programResume: (tabId, command) => this.programResume(tabId, command),
        indicators: this.indicators,
      },
      spawnProcess,
    );
  }

  snapshot(): TabDescriptor[] {
    return this.descriptorsOf(this.tabs);
  }

  /** Reads the links of all the tabs once. */
  private descriptorsOf(tabs: readonly TabState[]): TabDescriptor[] {
    const links = this.trackedLinks.linksOf(this.at.ref, tabs);
    return tabs.map((tab) =>
      toDescriptor(tab, this.indicators.has(tab.tabId), this.placeOf(tab).sandbox !== undefined, links.get(tab.tabId)),
    );
  }

  private descriptorOf(tab: TabState): TabDescriptor {
    return this.descriptorsOf([tab])[0];
  }

  /** `snapshot` plus what the window never gets, for `tet-ctl tabs-list`. */
  inspect(): InspectedTab[] {
    return this.snapshot().map((descriptor, index) => {
      const tab = this.tabs[index];
      return { ...descriptor, reportedSessionId: tab.reportedSessionId, sandbox: tab.sandbox, sandboxOnly: tab.sandboxOnly };
    });
  }

  /** What `events-tail` answers: the latest hook reports, status changes, sessions named, claims and closes, oldest first. */
  events(): ControlEvent[] {
    return [...this.recorded];
  }

  private record(event: Omit<ControlEvent, "at">): void {
    this.recorded.push({ at: Date.now(), ...event });
    this.recorded.splice(0, this.recorded.length - MAX_RECORDED_EVENTS);
  }

  /** For a changed link of an issue or change request (TrackedLinks). */
  repostTabs(): void {
    this.postTabs();
  }

  private postTabs(): void {
    // A late post would revive a closed repository or worktree in the renderer.
    if (this.disposed) {
      return;
    }
    this.callbacks.onTabs(this.at.ref, this.snapshot());
  }

  /** In the archive's own order. */
  archivedSnapshot(): TabDescriptor[] {
    return this.archived.snapshot();
  }

  /** What onStartupProgress last said: a bootstrap at app start runs before the window exists. */
  isStarting(): boolean {
    return this.indicators.any();
  }

  /**
   * Restores one tab per persisted session of every installed agent. The start phase lasts until
   * the window has brought back its own tabs too (`restore`), and only then is a first agent tab
   * opened where there is none. Lists once `after` settles: the repository or worktree on screen
   * goes first (projects.ts's openStoredProjects).
   */
  async bootstrap(after?: Promise<unknown>): Promise<void> {
    this.indicators.acquire();
    try {
      this.listing = this.listAll(after);
      await this.listing;
      await this.windowRestored;
      this.openFirstAgentTab();
    } finally {
      this.indicators.release();
    }
  }

  private async listAll(after?: Promise<unknown>): Promise<void> {
    await after;
    if (!this.disposed) {
      await Promise.all(AGENTS.map((agent) => this.runtimeFor(agent.id).ready));
    }
  }

  /** Resolves once `bootstrap` listed the persisted sessions. */
  listed(): Promise<void> {
    return this.listing;
  }

  /**
   * The window's restore (`use-tab-restore.ts`), once per repository or worktree: the plain shells
   * it had open when it last closed come back under their ids where free, so its saved layout
   * finds them, and the start phase may end (`bootstrap`). A reloaded window's second call brings
   * nothing back twice. A shell starts as any tab, at its first fit.
   */
  restore(shellIds: string[]): void {
    if (this.restoredByWindow) {
      return;
    }
    this.restoredByWindow = true;
    for (const tabId of shellIds) {
      this.addTab("shell", this.tabOf(tabId) ? {} : { tabId });
    }
    this.resolveWindowRestored();
  }

  /**
   * A repository or worktree with no restored session opens one tab of the first installed agent
   * with sessions (never the shell). Nothing spawns until the first resize; unused, it persists
   * nothing.
   */
  private openFirstAgentTab(): void {
    // Before the window's restore, tabs may still come back.
    if (this.disposed || !this.restoredByWindow || this.tabs.length > 0) {
      return;
    }
    const agent = AGENTS.find((candidate) => candidate.sessions && this.canStart(this.runtimeFor(candidate.id)));
    if (agent) {
      this.createTab(agent.id);
    }
  }

  private runtimeFor(agentId: AgentId): AgentRuntime {
    const existing = this.runtimes.get(agentId);
    if (existing) {
      return existing;
    }
    const agent = getAgent(agentId);
    const executable = agent.executable();
    const context = this.placeContext(agent, executable);
    const runtime: AgentRuntime = {
      agent,
      executable,
      // An agent without a version check (the shell) is always there.
      startable: agent.install === undefined,
      sbxOnly: false,
      host: this.hostPlace(context),
      ...(hasSandbox(agent) && { sandbox: new SandboxPlace({ ...context, agent }) }),
      ready: Promise.resolve(),
    };
    if (agent.sessions) {
      runtime.reconciler = new ReconcileScheduler({
        reconcile: () => this.reconcile(runtime),
        titlesUnsettled: () => this.titlesUnsettled(runtime),
        working: () => this.tabs.some((tab) => tab.agentId === agentId && tab.inTurn),
        disposed: () => this.disposed,
      });
    }
    this.runtimes.set(agentId, runtime);
    runtime.ready = this.prepareRuntime(runtime);
    return runtime;
  }

  /**
   * One agent's sessions here, from each of its places (TabPlace.listSessions): the sandbox's
   * tagged with it, so resolvePlace sends them back.
   */
  private async listSessions({ host, sandbox }: AgentRuntime): Promise<AgentSessionInfo[]> {
    const listed = await Promise.all([host, ...(sandbox ? [sandbox] : [])].map((place) => place.listSessions()));
    return listed.flat();
  }

  /** With the home the project has now (agentHomes). */
  private hostPlace(context: PlaceContext): HostPlace {
    return new HostPlace(context, agentHomes(this.at.ref.projectId), () => this.hostSetups.preparation(context.agent.id));
  }

  private placeContext(agent: AgentDefinition, executable: string): PlaceContext {
    return {
      at: this.at,
      dataRoot: this.dataRoot,
      agent,
      executable,
      onNotice: (severity, message) => this.callbacks.onNotice(severity, message),
    };
  }

  /**
   * Where a tab runs: where its latest start ran it, else where its session lives, so a session is
   * always operated on where it lives.
   */
  private placeOf(tab: TabState): TabPlace {
    const { host, sandbox } = this.runtimeFor(tab.agentId);
    return tab.place ?? (tab.sandbox && sandbox ? sandbox : host);
  }

  private canStart(runtime: AgentRuntime): boolean {
    return runtime.startable && !this.hostSetups.failed(runtime.agent.id);
  }

  private async prepareRuntime(runtime: AgentRuntime): Promise<void> {
    const { agent } = runtime;
    const cwd = this.at.path;

    if (agent.install) {
      runtime.startable = await agentInstalled(agent, cwd);
      // Not here, but the project's sandbox has the CLI. Only the settings are read: checkSbxReady
      // talks to Docker and stays on the spawn (resolvePlace).
      if (!runtime.startable && runtime.sandbox && (await readSbxSettings(cwd)).enabled) {
        this.markSbxOnly(runtime);
      }
    }
    if (!runtime.startable || !agent.sessions) {
      return;
    }
    await this.bringUp(runtime);
  }

  private markSbxOnly(runtime: AgentRuntime): void {
    runtime.startable = true;
    runtime.sbxOnly = true;
  }

  /** A startable agent's setup, its existing sessions as tabs, and the watch keeping them current. */
  private async bringUp(runtime: AgentRuntime): Promise<void> {
    const { agent } = runtime;
    // A failed setup lists nothing: none of its sessions could start. Closed meanwhile: nothing
    // may spawn from here on.
    if (!(await this.hostSetups.prepare(agent)) || this.disposed) {
      return;
    }

    const { host, sandbox } = runtime;
    const infos = await this.listSessions(runtime);
    // Closed while listing: the watcher started below would outlive `dispose`.
    if (this.disposed) {
      return;
    }
    // Runs again for an agent startable later (sbxSettingsChanged): skip sessions already on screen,
    // reported but unclaimed, or still being deleted (as in reconcile). A tab's id too: a restored
    // tab keeps its session's id after moving on to another (`/clear`), and ids must stay unique.
    const known = new Set([
      ...[...this.tabs, ...this.archived.all()].flatMap((tab) => [tab.tabId, tab.sessionId, tab.reportedSessionId]),
      ...this.removals.all(),
    ]);
    const fresh = infos.filter((candidate) => !known.has(candidate.id));
    const archived = this.archived.storedIds();
    const asTab = (info: AgentSessionInfo): TabState => ({
      tabId: info.id,
      agentId: agent.id,
      ...sessionFieldsOf(info),
      place: info.sandbox === undefined ? host : sandbox,
      status: "ready",
    });
    const opened = fresh.filter((info) => !archived.has(info.id)).map(asTab);
    const kept = fresh.filter((info) => archived.has(info.id)).map(asTab);
    if (opened.length > 0) {
      this.tabs.push(...opened);
      // Every agent brings its sessions up on its own: oldest first overall, a tab not listed yet last.
      this.tabs.sort((a, b) => (a.createdAt ?? Infinity) - (b.createdAt ?? Infinity));
      this.postTabs();
    }
    this.archived.add(kept);
    // After the listing, so its first event can't race the bootstrap.
    this.startWatching(runtime);
  }

  /**
   * tet.json was written, by anyone (tet-json.ts's PROJECT_FILE). Picked up now, not at the next
   * start: `addProject` opens the project before the dialog enabling SBX shows, and a machine with
   * no agent would sit at an empty project. Only unstartable runtimes are acted on. `enabled`,
   * whether the file enables SBX, is read once for every repository and worktree (projects.ts's
   * projectFileChanged).
   */
  async sbxSettingsChanged(enabled: boolean): Promise<void> {
    const sbxRuntimes = [...this.runtimes.values()].filter((runtime) => runtime.sandbox !== undefined);
    if (this.disposed || sbxRuntimes.length === 0) {
      return;
    }
    // During bootstrap, a running version check's "not startable" is not "no executable here".
    await Promise.all(sbxRuntimes.map((runtime) => runtime.ready));
    if (this.disposed) {
      return;
    }
    const candidates = sbxRuntimes.filter((runtime) => runtime.sbxOnly || !runtime.startable);
    const brought: Promise<void>[] = [];
    for (const runtime of candidates) {
      if (enabled && !runtime.startable) {
        this.markSbxOnly(runtime);
        // So a tab awaiting `ready` joins this instead of starting on an unprepared runtime.
        runtime.ready = this.bringUp(runtime);
        brought.push(runtime.ready);
      } else if (!enabled && runtime.sbxOnly) {
        // Open tabs keep their session (a spawn gets resolvePlace's notice); new tabs show missing.
        runtime.startable = false;
        runtime.sbxOnly = false;
      }
    }
    if (brought.length === 0) {
      return;
    }
    await Promise.all(brought);
    if (this.disposed) {
      return;
    }
    const startable = new Set(candidates.filter((runtime) => this.canStart(runtime)).map((runtime) => runtime.agent.id));
    for (const tab of this.tabs.filter((candidate) => candidate.status === "missing" && startable.has(candidate.agentId))) {
      this.runs.startMissing(tab);
    }
    // Only when something became startable; otherwise a tab the user closed stays closed.
    this.openFirstAgentTab();
  }

  /**
   * The project's environment profile changed, the homes of the agents in `moved` with it
   * (homesChanged): every other running tab on this machine is restarted to take the new variables; a
   * sandbox takes none. Resolves once the old processes are gone and the new ones' start is underway.
   */
  async profileChanged(moved: readonly AgentId[]): Promise<void> {
    if (this.disposed) {
      return;
    }
    // A tab that does not run takes it all at its start; the host tabs of a moved agent leave.
    const running = this.tabs.filter(
      (tab) => tab.status === "running" && !moved.includes(tab.agentId) && this.placeOf(tab).sandbox === undefined,
    );
    await Promise.all([this.homesChanged(moved), ...running.flatMap((tab) => this.runs.restartTab(tab.tabId, true) ?? [])]);
  }

  /**
   * The home of the agents in `moved` is another folder now (agentHomes): that one's sessions show
   * instead. Nothing is deleted: the sessions, their archive entries and links are there again once
   * the project has that home again.
   */
  async homesChanged(moved: readonly AgentId[]): Promise<void> {
    if (this.disposed) {
      return;
    }
    this.runs.profileChanged();
    const changed = [...this.runtimes.values()].filter((runtime) => moved.includes(runtime.agent.id));
    for (const runtime of changed) {
      // At once: a tab made from here on runs there, and waits for the home's sessions (`ready`).
      runtime.host = this.hostPlace(this.placeContext(runtime.agent, runtime.executable));
      runtime.ready = this.changeHome(runtime, runtime.ready);
    }
    await Promise.all(changed.map((runtime) => runtime.ready));
    if (changed.length > 0) {
      this.openFirstAgentTab();
    }
  }

  /** One agent's tabs of its former home leave, and the sessions of its new one come up. */
  private async changeHome(runtime: AgentRuntime, ready: Promise<void>): Promise<void> {
    const { agent, host } = runtime;
    // What still lists the old home would bring its sessions back as tabs. Its failure was told.
    await ready.catch(() => undefined);
    await runtime.reconciler?.inFlight;
    runtime.stopWatching?.();
    runtime.stopWatching = undefined;
    const elsewhere = ({ agentId, place }: TabState): boolean =>
      agentId === agent.id && place !== undefined && place.sandbox === undefined && place !== host;
    const left = new Set([...this.tabs, ...this.archived.all()].filter(elsewhere));
    const isOpen = this.tabs.filter((tab) => left.has(tab));
    for (const { tabId, sessionId } of isOpen) {
      this.record({ tabId, kind: "closed", sessionId });
    }
    this.tabs = this.tabs.filter((tab) => !left.has(tab));
    this.archived.drop(left);
    if (isOpen.length > 0) {
      this.postTabs();
    }
    const outlived = (): void =>
      this.callbacks.onNotice("error", `A closed ${agent.displayName} session is still running, in the folder it was started in.`);
    await Promise.all(isOpen.flatMap((tab) => this.runs.end(tab, outlived) ?? []));
    if (!this.disposed && runtime.startable) {
      await this.bringUp(runtime);
    }
  }

  private startWatching(runtime: AgentRuntime): void {
    if (runtime.stopWatching) {
      return;
    }
    runtime.stopWatching = runtime.host.watchSessions(() => runtime.reconciler?.watched());
  }

  /** Main drops output it batched for a tab that closed before the batch was flushed
   *  (AppWindow.flushOutput). */
  hasTab(tabId: string): boolean {
    return this.tabs.some((tab) => tab.tabId === tabId);
  }

  /** `prompt` only for an agent with a `terminal`; the caller checks. `title`: `TabState.givenTitle`. */
  createTab(agentId: AgentId, sandboxOnly = false, prompt?: string, title?: string): TabDescriptor {
    return this.addTab(agentId, {
      ...(sandboxOnly && { sandboxOnly }),
      ...(prompt !== undefined && { initialPrompt: prompt }),
      ...(title !== undefined && { givenTitle: title }),
    });
  }

  /** Only for an agent with a `terminal`; the caller checks. */
  createTabOnFile(agentId: AgentId, file: InitialFile, sandboxOnly = false): TabDescriptor {
    return this.addTab(agentId, { initialFile: file, givenTitle: file.title, ...(sandboxOnly && { sandboxOnly }) });
  }

  /**
   * A tab of `agentId` taking over this tab's session: the session's files as the agent keeps them,
   * and a prompt to read them (prompts.ts). This tab stays as it is. Answers what went wrong, as
   * renameTab does: `tabs-hand-over` fails with it, the window notifies.
   */
  async handOver(tabId: string, agentId: AgentId, sandboxOnly = false): Promise<HandoverResult> {
    const tab = this.tabOf(tabId);
    if (!tab) {
      return { ok: false, error: "The tab is closed" };
    }
    const { agent, reconciler } = this.runtimeFor(tab.agentId);
    if (awaitsClaim(tab)) {
      // Its first session, or one it moved on to (`/clear`): that one is handed over.
      await reconciler?.inFlight;
      await reconciler?.run();
      if (this.tabOf(tabId) !== tab) {
        return { ok: false, error: "The tab is closed" };
      }
      const refusal = this.archived.refusal(tab);
      if (refusal !== undefined) {
        return { ok: false, error: refusal };
      }
    }
    if (!tab.sessionId || !agent.sessions) {
      return { ok: false, error: `This ${agent.displayName} tab has no session yet` };
    }
    const target = getAgent(agentId);
    if (agentId === tab.agentId || !target.terminal) {
      return { ok: false, error: `${target.displayName} cannot take over a ${agent.displayName} session` };
    }
    const sessionId = tab.sessionId;
    const actions = this.placeOf(tab).sessionActions();
    const files = (await actions?.files(sessionId)) ?? [];
    if (files.length === 0) {
      return { ok: false, error: `The ${agent.displayName} session's files were not found` };
    }
    const handover = { from: tab.agentId, sessionId, files, within: actions?.root };
    // Its name goes along, but for a stand-in.
    const givenTitle = tab.provisionalTitle ? undefined : tab.title || undefined;
    const taking = this.addTab(agentId, { handover, givenTitle, ...(sandboxOnly && { sandboxOnly }) });
    // The new session takes over this one's issue, change request and contact once it has an id:
    // each has one session.
    for (const kind of LINK_KINDS) {
      const number = linkedOfSession(this.dataRoot, this.at.ref, kind, sessionId);
      if (number !== undefined) {
        this.link(taking.tabId, { kind, number });
      }
    }
    return { ok: true, tab: taking };
  }

  /**
   * Links the tab's session to the project's issue, change request or contact in place of its own,
   * taking it off any other of its kind: at once where it has one, else once it is claimed
   * (reconcile; TrackedLinks.link). Answers what that changed, or what refused it.
   */
  link(tabId: string, link: LinkRef): LinkResult {
    const tab = this.tabOf(tabId);
    if (!tab) {
      return { ok: false, error: "The tab is closed" };
    }
    const { agent } = this.runtimeFor(tab.agentId);
    if (!agent.sessions) {
      return { ok: false, error: `A ${agent.displayName} tab keeps no session` };
    }
    const sessionId = awaitsClaim(tab) ? undefined : tab.sessionId;
    try {
      return { ok: true, ...this.trackedLinks.link(this.at.ref, tabId, sessionId, link) };
    } catch (error) {
      return { ok: false, error: `Could not link the ${agent.displayName} session: ${errorMessage(error)}` };
    }
  }

  /** Takes the session of the tab, open or archived, off the issue, change request or contact, and
   *  drops the link it waits to make. Answers what refused it. */
  unlink(tabId: string, link: LinkRef): ActionResult {
    const tab = this.tabOf(tabId) ?? this.archived.all().find((candidate) => candidate.tabId === tabId);
    if (!tab) {
      return { ok: false, error: "The tab is closed" };
    }
    try {
      this.trackedLinks.unlink(this.at.ref, tabId, tab.sessionId, link);
    } catch (error) {
      return {
        ok: false,
        error: `Could not unlink the ${this.runtimeFor(tab.agentId).agent.displayName} session: ${errorMessage(error)}`,
      };
    }
    return { ok: true };
  }

  /** TabPlace.dropsDir; a closed tab's is the project's host folder. */
  dropsDir(tabId: string): string {
    const tab = this.tabOf(tabId);
    return tab ? this.placeOf(tab).dropsDir() : dropsDir(this.dataRoot, this.at.ref.projectId);
  }

  /** TabPlace.handPaths. A closed tab sees nothing. */
  async seenPaths(tabId: string, hostPaths: string[]): Promise<string[]> {
    const tab = this.tabOf(tabId);
    return tab ? this.placeOf(tab).handPaths(hostPaths) : [];
  }

  /** Dropped or pasted paths of this machine as the words the tab types: where it sees them
   *  (seenPaths), quoted for its input (AgentDefinition.quotePath). A closed tab types nothing. */
  async handPaths(tabId: string, hostPaths: string[]): Promise<string[]> {
    const tab = this.tabOf(tabId);
    if (!tab) {
      return [];
    }
    const { agent } = this.runtimeFor(tab.agentId);
    return (await this.placeOf(tab).handPaths(hostPaths)).map((handed) => agent.quotePath(handed));
  }

  /** A tab whose process is the platform's shell running a saved command's line. */
  createCommandTab(command: ProjectCommand): TabDescriptor {
    return this.addTab("shell", {
      title: command.name ?? command.command,
      command: command.command,
      // `resolve`, not `join`, so an absolute folder is left alone.
      cwd: command.cwd ? path.resolve(this.at.path, command.cwd) : undefined,
      env: command.env,
      runArgs: PLATFORM.shellCommandArgs(command.command),
    });
  }

  private addTab(agentId: AgentId, extra: Partial<TabState>): TabDescriptor {
    const runtime = this.runtimeFor(agentId);
    newTabCounter += 1;
    const tab: TabState = {
      tabId: `new-${RUN_STAMP}-${newTabCounter}`,
      agentId,
      title: extra.givenTitle ?? "",
      status: this.canStart(runtime) ? "ready" : "missing",
      ...extra,
    };
    this.tabs.push(tab);

    this.postTabs();
    // Starting begins with the first fit.
    return this.descriptorOf(tab);
  }

  /**
   * Deletes the tabs' sessions. All leave the UI at once; teardown runs one tab at a time, so
   * listing and removal never overlap.
   */
  async closeTabs(tabIds: string[]): Promise<void> {
    const doomed = new Set(tabIds);
    const tabs = this.tabs.filter((tab) => doomed.has(tab.tabId));
    if (tabs.length === 0) {
      return;
    }
    const indices = new Map(tabs.map((tab) => [tab.tabId, this.tabs.indexOf(tab)]));
    for (const tab of tabs) {
      this.record({ tabId: tab.tabId, kind: "closed", sessionId: tab.sessionId });
    }
    this.tabs = this.tabs.filter((tab) => !doomed.has(tab.tabId));
    this.postTabs();

    // A fresh tab (or one whose session was just replaced, bindReportedSession) may have persisted
    // a session: detachedTabs lets its CLI name it and reconcile claim it for deletion. Joined
    // before any stop: a tab closed right after its prompt reports during the stop's grace period.
    for (const tab of tabs) {
      if (getAgent(tab.agentId).sessions && (!tab.sessionId || awaitsClaim(tab)) && this.runs.hasSession(tab.tabId)) {
        this.detachedTabs.push(tab);
      }
    }
    // All stops start before any is awaited: each takes a grace period (TerminalSession.stop).
    const ends = new Map(tabs.map((tab) => [tab.tabId, this.runs.end(tab)] as const));
    for (const tab of tabs) {
      await this.destroyTab(tab, indices.get(tab.tabId) ?? this.tabs.length, ends.get(tab.tabId));
    }
  }

  /**
   * Deletes a removed tab's persisted session; `index` puts the tab back if that fails. `ended` is
   * its process's end (TabRuns.end), none where it had none.
   */
  private async destroyTab(tab: TabState, index: number, ended: Promise<void> | undefined): Promise<void> {
    const runtime = this.runtimeFor(tab.agentId);
    const { agent } = runtime;
    const detached = this.detachedTabs.includes(tab);
    try {
      // Delete only once the process is gone.
      await ended;
      if (!agent.sessions) {
        return;
      }
      if (detached && awaitsClaim(tab)) {
        // A reconcile underway listed before the session was named; then run one that sees it.
        await runtime.reconciler?.inFlight;
        await runtime.reconciler?.run();
      }
    } finally {
      if (detached) {
        this.detachedTabs.splice(this.detachedTabs.indexOf(tab), 1);
      }
      if (tab.handoverDir !== undefined) {
        removeHandoverCopy(tab.handoverDir);
      }
    }
    const sessionId = tab.sessionId;
    if (!sessionId) {
      return;
    }
    try {
      await this.removals.during(sessionId, ended, async () => {
        await this.placeOf(tab).sessionActions()?.remove(sessionId);
        forgetSessionLinks(this.dataRoot, this.at.ref, sessionId);
      });
    } catch (error) {
      this.callbacks.onNotice("error", `Could not delete ${agent.displayName} session: ${errorMessage(error)}`);
      settleWithoutProcess(tab);
      this.tabs.splice(Math.min(index, this.tabs.length), 0, tab);
      this.postTabs();
    }
  }

  /**
   * Without a sessionId nothing is renamed, and the renderer's optimistic label reverts, but for a tab
   * whose session TET is to name (`givenTitle`): it gets this name instead. Answers
   * what the agent refused rather than notifying it: the window's question shows it under its
   * field, and `tabs-rename` fails.
   */
  async renameTab(tabId: string, title: string): Promise<ActionResult> {
    const tab = this.tabOf(tabId);
    if (!tab) {
      return { ok: true };
    }
    const { agent } = this.runtimeFor(tab.agentId);
    if (!tab.sessionId || !agent.sessions) {
      if (tab.givenTitle !== undefined && title.trim() !== "") {
        tab.givenTitle = title.trim();
        tab.title = tab.givenTitle;
      }
      this.postTabs();
      return { ok: true };
    }
    tab.givenTitle = undefined;
    try {
      await this.placeOf(tab).sessionActions()?.rename(tab.sessionId, title);
      tab.title = title.trim();
      // A name the user picked is final.
      tab.provisionalTitle = false;
    } catch (error) {
      this.postTabs();
      return { ok: false, error: `Could not rename ${agent.displayName} session: ${errorMessage(error)}` };
    }
    this.postTabs();
    return { ok: true };
  }

  /**
   * The window's close: a tab with a session is kept archived (ArchivedTabs.keep); any other closes
   * as `closeTabs` closes it. One whose session cannot be kept stays, said in a notice.
   */
  async closeKeepingSessions(tabIds: string[]): Promise<void> {
    const others: string[] = [];
    for (const tabId of tabIds) {
      const tab = this.tabOf(tabId);
      if (tab?.sessionId === undefined) {
        others.push(tabId);
        continue;
      }
      const kept = this.archived.keep(tab, tab.sessionId);
      if (!kept.ok) {
        this.callbacks.onNotice("error", kept.error);
      }
    }
    await this.closeTabs(others);
  }

  /** Why the tab cannot be archived, as far as it shows before trying (`archiveTab`). */
  archiveRefusal(tabId: string): string | undefined {
    const tab = this.tabOf(tabId);
    if (!tab) {
      return "The tab is closed";
    }
    const { agent } = this.runtimeFor(tab.agentId);
    if (!agent.sessions) {
      return `A ${agent.displayName} tab keeps no session`;
    }
    return tab.sessionId === undefined ? `This ${agent.displayName} tab has no session yet` : this.archived.refusal(tab);
  }

  /** `tet-ctl`'s archive: the tab with its session kept (ArchivedTabs.keep), one without a session
   *  closed instead. Answers what refused it. */
  archiveTab(tabId: string): ActionResult {
    const tab = this.tabOf(tabId);
    return tab?.sessionId === undefined
      ? { ok: false, error: this.archiveRefusal(tabId) ?? "The tab is closed" }
      : this.archived.keep(tab, tab.sessionId);
  }

  /** ArchiveTarget.takeOut: the tab leaves the open ones as closed, its process stopping. */
  private takeOut(tab: TabState): Promise<void> | undefined {
    this.record({ tabId: tab.tabId, kind: "closed", sessionId: tab.sessionId });
    this.tabs = this.tabs.filter((candidate) => candidate !== tab);
    this.postTabs();
    return this.runs.end(tab);
  }

  start(tabId: string, sandboxOnly = false): boolean {
    this.holdInSandbox(tabId, sandboxOnly);
    return this.runs.start(tabId);
  }

  restart(tabId: string, sandboxOnly = false): boolean {
    this.holdInSandbox(tabId, sandboxOnly);
    return this.runs.restart(tabId);
  }

  /** A tab a sandbox starts is held there as one it opens: SBX may be disabled in tet.json, a
   *  sandbox's to write. */
  private holdInSandbox(tabId: string, sandboxOnly: boolean): void {
    const tab = this.tabOf(tabId);
    if (tab && sandboxOnly) {
      tab.sandboxOnly = true;
    }
  }

  restartTab(tabId: string, running = false): Promise<void> | undefined {
    return this.runs.restartTab(tabId, running);
  }

  handleResize(tabId: string, cols: number, rows: number): void {
    this.runs.handleResize(tabId, cols, rows);
  }

  write(tabId: string, data: string): void {
    this.runs.write(tabId, data);
  }

  /** Only for an open tab waiting for no answer, which typing would give. Answers what refused it. */
  typeFile(tabId: string, file: InitialFile): ActionResult {
    const tab = this.tabOf(tabId);
    if (!tab) {
      return { ok: false, error: "The tab is closed" };
    }
    if (tab.waitingAt !== undefined) {
      return { ok: false, error: `The ${this.runtimeFor(tab.agentId).agent.displayName} session is waiting for an answer` };
    }
    this.runs.typeFile(tab, file);
    return { ok: true };
  }

  setOutputPaused(tabId: string, paused: boolean): void {
    this.runs.setOutputPaused(tabId, paused);
  }

  openInTerminal(tabId: string): Promise<void> {
    return this.runs.openInTerminal(tabId);
  }

  reopenArchived(tabId: string): Promise<ActionResult> {
    return this.archived.reopen(tabId);
  }

  reorderArchived(tabIds: string[]): ActionResult {
    return this.archived.reorder(tabIds);
  }

  renameArchived(tabId: string, title: string): Promise<ActionResult> {
    return this.archived.rename(tabId, title);
  }

  deleteArchived(tabId: string): Promise<ActionResult> {
    return this.archived.delete(tabId);
  }

  /**
   * A tab's hook report: its session, and what its program status leaves out ("Turns and tab marks"
   * in AGENTS.md). Addressed by tab (`TET_TAB_ID` in the hook's environment, passed into a sandbox by
   * prepareSbxRun).
   *
   * Answers the agent's stdout and the notification, composed here so settings are read at the
   * event, not baked in at setup. Showing a mark is the renderer's call; no notification for a tab
   * on screen (`setOnScreen`).
   */
  hookEvent(tabId: string, event: HookEvent, payload: string, reportedAt: number | undefined, side: ControlSide): HookOutcome {
    const listed = this.tabOf(tabId);
    // Closed: the hook still gets its reply, but changes nothing.
    const tab = this.disposed ? undefined : listed;
    const bound = tab ?? this.detachedTab(tabId);
    const replying = listed ?? bound;
    const stdout = (replying && getAgent(replying.agentId).turns?.hooks?.reply?.(event, side)) ?? "";
    return { ...this.applyHook(tabId, tab, bound, event, payload, reportedAt), stdout };
  }

  /** hookEvent's state change and notification: `tab` is marked, `bound` (it, or a detached one)
   *  named its session. */
  private applyHook(
    tabId: string,
    tab: TabState | undefined,
    bound: TabState | undefined,
    event: HookEvent,
    payload: string,
    reportedAt: number | undefined,
  ): Omit<HookOutcome, "stdout"> {
    const sessionId = bound ? getAgent(bound.agentId).turns?.hooks?.sessionIdOf(payload) : undefined;
    this.record({ tabId, kind: "hook", event, reportedAt, sessionId });
    // When the hook *fired*, not arrived (turn-order.ts).
    const at = typeof reportedAt === "number" && Number.isFinite(reportedAt) && reportedAt > 0 ? reportedAt : Date.now();
    if (bound && sessionId) {
      this.nameSession(bound, sessionId, at);
    }
    if (!tab) {
      return {};
    }
    // By this machine's clock, as the program status is, not a sandbox's.
    const { changed, notify } = applyHookReport(tab, event, Date.now());
    if (changed) {
      this.postTabs();
    }
    return notify ? { notification: this.notification(tab, notify) } : {};
  }

  /** A tab closed right after its first prompt, which still needs its session named, to delete it. */
  private detachedTab(tabId: string): TabState | undefined {
    return this.detachedTabs.find((candidate) => candidate.tabId === tabId);
  }

  /** The tab's session as a report made at `at` named it, claimed once listed. */
  private nameSession(tab: TabState, sessionId: string, at: number): void {
    if (!bindReportedSession(tab, sessionId, at)) {
      return;
    }
    this.runs.sessionNamed(tab.tabId);
    if (awaitsClaim(tab)) {
      this.runtimeFor(tab.agentId).reconciler?.schedule();
    }
  }

  /** RunsTarget.programResume: names the session of an agent whose CLI reports it itself. */
  private programResume(tabId: string, command: string[]): void {
    const tab = (this.disposed ? undefined : this.tabOf(tabId)) ?? this.detachedTab(tabId);
    const sessionId = tab && getAgent(tab.agentId).turns?.resumedSession?.(command);
    if (!sessionId) {
      return;
    }
    this.record({ tabId, kind: "resume", sessionId });
    this.nameSession(tab, sessionId, Date.now());
  }

  /** RunsTarget.programStatus: how a tab's turn reaches TET. */
  programStatus(tabId: string, status: ProgramStatus): void {
    const tab = this.tabOf(tabId);
    if (!tab) {
      return;
    }
    const { changed, notify } = applyProgramStatus(tab, status, Date.now());
    if (changed) {
      this.record({ tabId, kind: "status", state: status.state, waitsFor: status.kind, part: status.part });
      this.postTabs();
    }
    const notification = notify && this.notification(tab, notify);
    if (notification) {
      this.callbacks.onNotification(this.at.ref, tabId, notification);
    }
  }

  /** As with the marks: a tab on screen was never out of sight. */
  private notification(tab: TabState, kind: NotificationKind): HookNotification | undefined {
    if (this.onScreen.has(tab.tabId)) {
      return undefined;
    }
    return notificationFor(tab, kind, this.at.name(), this.settings.get().notifications);
  }

  /**
   * A tab on screen has its finished turn seen. A question stays: it ends with its answer (`write`,
   * turn-reports.ts) or the turn.
   */
  markSeen(tabId: string): void {
    const tab = this.tabOf(tabId);
    if (tab?.finishedAt === undefined) {
      return;
    }
    tab.finishedAt = undefined;
    this.postTabs();
  }

  /** Tabs on screen in a focused, uncovered window, as only the renderer knows. */
  setOnScreen(tabIds: readonly string[]): void {
    this.onScreen = new Set(tabIds);
  }

  private titlesUnsettled(runtime: AgentRuntime): boolean {
    return this.tabs.some((tab) => tab.agentId === runtime.agent.id && titleUnsettled(tab));
  }

  private tabOf(tabId: string): TabState | undefined {
    return this.tabs.find((candidate) => candidate.tabId === tabId);
  }

  /** Re-lists one agent's sessions to claim reported sessions and refresh known tabs; run through
   *  its ReconcileScheduler only. */
  private async reconcile(runtime: AgentRuntime): Promise<void> {
    const { agent } = runtime;
    if (this.disposed || !agent.sessions || !this.canStart(runtime)) {
      return;
    }
    const infos = await this.listSessions(runtime);
    const ownTabs = this.tabs.filter((tab) => tab.agentId === agent.id);
    const claimed = new Set([...ownTabs.map((tab) => tab.sessionId).filter((id) => id !== undefined), ...this.removals.all()]);
    let changed = false;

    // Each tab takes the session its CLI named (bindReportedSession), once listed, and only from
    // the store where it runs: a sandbox could list a host tab's session id in its own.
    const pendingTabs = [...ownTabs, ...this.detachedTabs.filter((tab) => tab.agentId === agent.id)].filter(awaitsClaim);
    for (const tab of pendingTabs) {
      const store = this.placeOf(tab).sandbox;
      const match = infos.find((info) => info.id === tab.reportedSessionId && info.sandbox === store && !claimed.has(info.id));
      if (!match) {
        continue;
      }
      claimed.add(match.id);
      this.record({ tabId: tab.tabId, kind: "claimed", sessionId: match.id });
      Object.assign(tab, sessionFieldsOf(match), tab.givenTitle !== undefined && { title: tab.givenTitle, provisionalTitle: false });
      // A detached tab is gone from the UI; claiming its id is all that's needed.
      if (this.tabs.includes(tab)) {
        this.trackedLinks.claimed(this.at.ref, tab.tabId, match.id);
        changed = true;
      }
    }

    for (const tab of ownTabs) {
      if (!tab.sessionId) {
        continue;
      }
      const info = infos.find((candidate) => candidate.id === tab.sessionId && candidate.sandbox === tab.sandbox);
      if (!info) {
        continue;
      }
      if (tab.givenTitle !== undefined) {
        // Just claimed: named below.
        continue;
      }
      // Even with an unchanged label: a name equal to the stand-in still ends polling.
      tab.provisionalTitle = info.provisionalTitle;
      if (info.title !== tab.title || info.updatedAt !== tab.updatedAt) {
        tab.title = info.title;
        tab.updatedAt = info.updatedAt;
        changed = true;
      }
    }

    if (changed) {
      this.postTabs();
    }
    for (const tab of ownTabs) {
      await this.giveTitle(tab);
    }
  }

  /** Names a claimed session `TabState.givenTitle`, once: refused, it keeps the agent's own name. */
  private async giveTitle(tab: TabState): Promise<void> {
    const { givenTitle, sessionId } = tab;
    // Closed meanwhile, its session is being deleted.
    if (givenTitle === undefined || !sessionId || !this.tabs.includes(tab)) {
      return;
    }
    // Taken first: a rename from here on goes to the session itself and stands.
    tab.givenTitle = undefined;
    try {
      await this.placeOf(tab).sessionActions()?.rename(sessionId, givenTitle);
    } catch (error) {
      logError(`could not name a ${tab.agentId} session`, error);
    }
  }

  async dispose(): Promise<void> {
    // See ReconcileTarget.disposed.
    this.disposed = true;
    this.resolveWindowRestored();
    // A start still underway spawns only if its tab is still known.
    this.tabs = [];
    this.archived.dispose();
    const stopped = this.runs.dispose();
    this.indicators.dispose();
    for (const runtime of this.runtimes.values()) {
      runtime.reconciler?.dispose();
      runtime.stopWatching?.();
      runtime.stopWatching = undefined;
    }
    await stopped;
  }
}
