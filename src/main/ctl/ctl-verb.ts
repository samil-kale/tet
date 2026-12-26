import { errorMessage } from "../../shared/errors";
import type {
  ControlErrorCode,
  ControlEvent,
  ControlRequest,
  ControlResults,
  ControlVerbName,
  HELP_VERB,
  HookEvent,
} from "../../shared/ctl";
import { profileNameKey } from "../../shared/env-rules";
import type { EnvProfile } from "../../shared/types/environment";
import { projectRef } from "../../shared/types/project";
import type { AgentId, AskModelsResult } from "../../shared/types/agents";
import type { EditorListing, EditorReport, NoticeMark, NoticeReport, NoticeSeverity } from "../../shared/types/app";
import type { ExplorerListing, ExplorerSettings } from "../../shared/types/files";
import type { CheckoutTarget, GitActionResult, GitCommandResult, RepositoryState } from "../../shared/types/git";
import type { AddRepositoryResult, Project, ProjectCommand, ProjectRef } from "../../shared/types/project";
import type {
  ChangeRequestCreateResult,
  ChangeRequestFindResult,
  ChangeRequestInput,
  ChangeRequestPeopleResult,
  ChangeRequestTargetResult,
  TrackedKind,
  TrackedRef,
} from "../../shared/types/providers";
import type { ActionResult } from "../../shared/types/action";
import type { HandoverResult, LinkRef, LinkedSession, LinkResult, TabDescriptor, TabRef } from "../../shared/types/terminals";
import type { AgentDefinition } from "../agents/agent";
import type { ChangeRequestOps, ContactOps, IssueOps, TrackedOps } from "../ops";
import type { SbxOperations } from "../sbx/sbx-operations";
import type { HookOutcome } from "../terminals/session-manager";
import type { InspectedTab } from "../../shared/types/terminals";
import type { CallerSide } from "./caller-side";
import type { EnvStore } from "../store/environment";
import type { EnvRequests } from "./env-requests";
import type { ProjectLookup } from "../store/project-store";
import { notOpenMessage, PROJECT_NOT_FOUND } from "../store/runtime-ref";
import type { SettingsAccess } from "../store/settings";

/** What a verb is made of, shared by ctl-server.ts and the verb files beside it: the handler,
 *  its dependencies (ControlDeps) and the lookups every verb file uses. */

export class ControlError extends Error {
  constructor(
    readonly code: ControlErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/** `after` runs once the response reached the CLI: a verb ending the caller's process must reply
 *  first, or the CLI dies with an empty stdout. */
export interface Answer<R = unknown> {
  result: R;
  after?: () => void;
}

/** The request's caller, and the side its tab runs on (CallerSide). */
export type Caller = ControlRequest["caller"] & { side: CallerSide };

export type Handler<R = unknown> = (
  args: Record<string, unknown>,
  caller: Caller,
  /** See ControlRequest.at. */
  at: number | undefined,
  /** Aborted once the CLI is gone (Ctrl+C) before its answer: nothing waits for it any more. */
  gone: AbortSignal,
) => Promise<Answer<R>> | Answer<R>;

/** Every verb's handler but `help`, which the CLI answers itself, each held to its answer
 *  (`ControlResults`). */
export type Handlers = { [V in Exclude<ControlVerbName, typeof HELP_VERB>]: Handler<ControlResults[V]> };

/** The handlers of the verbs whose names start with `prefix`, for the verb files beside this one. */
export type HandlersOf<Prefix extends string> = Pick<Handlers, Extract<keyof Handlers, `${Prefix}${string}`>>;

export function text(args: Record<string, unknown>, name: string, what: string): string {
  const value = args[name];
  if (typeof value !== "string" || value === "") {
    throw new ControlError("bad_args", `missing ${what}`);
  }
  return value;
}

/** One of `values`, typed as it: anything else is refused with the list to pick from. */
export function oneOf<T extends string>(args: Record<string, unknown>, name: string, what: string, values: readonly T[]): T {
  const value = text(args, name, what);
  const known = values.find((candidate) => candidate === value);
  if (known === undefined) {
    throw new ControlError("bad_args", `unknown ${what}: ${value} (one of ${values.join(", ")})`);
  }
  return known;
}

/** A switch's `on` or `off`, as true or false. */
export function onOff(args: Record<string, unknown>, name: string): boolean {
  return oneOf(args, name, "value", ["on", "off"]) === "on";
}

/** Refuses what only the user decides until `--confirm` says they did; `why` is what it does, a sentence. */
export function requireConfirm(args: Record<string, unknown>, why: string): void {
  if (args.confirm !== true) {
    throw new ControlError("bad_args", `${why} Ask the user, then pass --confirm.`);
  }
}

/** A text flag or positional, undefined when absent or empty. */
export function optionalText(args: Record<string, unknown>, name: string): string | undefined {
  const value = args[name];
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** The server's lookup of the repository or worktree a verb acts on (resolveCallerRef). */
export type RefFrom = (args: Record<string, unknown>, caller: ControlRequest["caller"]) => { project: Project; ref: ProjectRef };

/** ctl-verbs.ts's lookup of the tab a verb acts on, checked to exist and to be the caller's to reach. */
export type OwnedTab = (args: Record<string, unknown>, caller: Caller) => TabRef & { tabs: ControlTerminals; own: boolean };

/** Brings the tab a verb opened or started to the front, unless `--background` leaves it behind. */
export function bringToFront(deps: Pick<ControlDeps, "showTab">, args: Record<string, unknown>, ref: ProjectRef, tabId: string): void {
  if (args.background !== true) {
    deps.showTab(ref, tabId);
  }
}

/** A positive whole number as `value` spells it; undefined for anything else. */
export function positiveInteger(value: unknown): number | undefined {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : undefined;
}

/** A positive integer flag, or `fallback` when absent. */
export function count(args: Record<string, unknown>, name: string, fallback: number): number {
  if (args[name] === undefined) {
    return fallback;
  }
  const value = positiveInteger(args[name]);
  if (value === undefined) {
    throw new ControlError("bad_args", `--${name} takes a positive whole number`);
  }
  return value;
}

/** A variadic positional's arguments; none is an empty list. */
export function list(args: Record<string, unknown>, name: string): string[] {
  const value = args[name];
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

/** The `number` positional, the number of the `noun` it names. */
export function numberArg(args: Record<string, unknown>, noun: string): number {
  return positiveIntegerArg(args, "number", `${noun} number`);
}

/** The positive whole number the argument `name` holds, `what` saying what it is ("contact id"). */
export function positiveIntegerArg(args: Record<string, unknown>, name: string, what: string): number {
  const typed = text(args, name, what);
  const number = positiveInteger(typed);
  if (number === undefined) {
    throw new ControlError("bad_args", `not ${/^[aeiou]/.test(what) ? "an" : "a"} ${what}: ${typed}`);
  }
  return number;
}

/** `--label`'s comma-separated names; none narrows nothing. */
export function labelsArg(args: Record<string, unknown>): string[] {
  return (optionalText(args, "label") ?? "")
    .split(",")
    .map((label) => label.trim())
    .filter((label) => label !== "");
}

/** An issue or change request as the CLI answers it: the pictures of the people it names belong to the
 *  section. */
export function withoutAvatars<T extends object>(item: T): Omit<T, "avatars"> {
  // Its own entries but one: what Omit says of it.
  return Object.fromEntries(Object.entries(item).filter(([key]) => key !== "avatars")) as Omit<T, "avatars">;
}

/**
 * Handed over by main.ts, not imported: no electron or node-pty here, so test/main/ctl.test.ts
 * runs the server under plain node with these faked. The same singletons ipc/ holds: a second
 * transport onto that logic, never a second implementation (projects.ts's
 * addProject/removeProject).
 */
export interface ControlDeps {
  version: string;
  /** Lets a test tell that app-restart replaced the process. */
  pid: number;
  store: ProjectLookup;
  settings: SettingsAccess;
  tabManagers: {
    get(ref: ProjectRef): ControlTerminals | undefined;
  };
  repositories: {
    get(ref: ProjectRef):
      | {
          at: { path: string };
          started(): Promise<void>;
          getState(): RepositoryState;
          refresh(): Promise<RepositoryState>;
          listExplorer(settings: ExplorerSettings): Promise<ExplorerListing>;
          merge(target: CheckoutTarget, fastForwardOnto?: string): Promise<GitCommandResult>;
          conflictMarkers(base: CheckoutTarget): Promise<string[]>;
        }
      | undefined;
  };
  /** See ControlRecords. */
  records: {
    editor(ref: ProjectRef): EditorReport | undefined;
    editors(ref: ProjectRef): EditorListing[];
    notices(): NoticeReport[];
  };
  /** A repository's or worktree's folder (project-dirs.ts's projectRefPath); undefined for an
   *  unknown project. */
  projectRefPath(ref: ProjectRef): string | undefined;
  /** Opens a file in the repository's or worktree's preview tab, or a kept tab, and brings it to
   *  the front unless `background`. */
  openEditor(ref: ProjectRef, path: string, keep: boolean, background: boolean): void;
  /** The active editor tab's text, asked of the window live — the one thing not kept as a report
   *  (see EditorReport). */
  editorContent(ref: ProjectRef): Promise<string | undefined>;
  /** What a tab's terminal shows, asked of the window live: its xterm has parsed the output.
   *  undefined when the window does not answer. */
  terminalText(ref: ProjectRef, tabId: string): Promise<string | undefined>;
  /** agents/index.ts's listInstalledAgents: the requirements dialog's answer, by id. */
  listAgents(): Promise<{ id: AgentId; name: string; installed: boolean }[]>;
  /** `AGENTS`, so a new agent needs nothing here. */
  agents: readonly AgentDefinition[];
  /** agents/index.ts's listAskModels, the commit prompt's list, in the project's environment. */
  askModels(agent: AgentDefinition, cwd: string, projectId: string): Promise<AskModelsResult>;
  /** projects.ts's, which tell the window their outcome themselves (projectsChanged). */
  addProject(directory: string): Promise<AddRepositoryResult>;
  removeProject(projectId: string): Promise<GitCommandResult>;
  setProjectEnvProfile(projectId: string, profileId: string): Promise<ActionResult>;
  addWorktree(projectId: string, branch: string): Promise<AddRepositoryResult>;
  deleteWorktree(worktree: ProjectRef, force: boolean): Promise<GitActionResult>;
  readCommands(root: string): Promise<ProjectCommand[]>;
  /** issues.ts's, the same the window's IPC takes. */
  issues: IssueOps;
  /** change-requests/tracker.ts's, the same the window's IPC takes. */
  changeRequests: ChangeRequestOps;
  /** change-requests/create.ts's, the same the window's IPC takes. */
  changeRequestTarget(ref: ProjectRef, from?: string): ChangeRequestTargetResult;
  findChangeRequest(ref: ProjectRef, from: string): Promise<ChangeRequestFindResult>;
  changeRequestPeople(ref: ProjectRef, from: string): Promise<ChangeRequestPeopleResult>;
  createChangeRequest(ref: ProjectRef, input: ChangeRequestInput): Promise<ChangeRequestCreateResult>;
  /** tracked.ts's: what an issue and a change request do alike, by kind. */
  tracked: Record<TrackedKind, TrackedOps>;
  /** Opens the project's issue or change request in the repository's or worktree's preview tab, or a
   *  kept tab, and brings it to the front unless `background`. */
  openTracked(ref: ProjectRef, tracked: TrackedRef, keep: boolean, background: boolean): void;
  /** `sandboxOnly` as for `ControlTerminals.createTab`. */
  sendTrackedToAgent(ref: ProjectRef, tracked: TrackedRef, agentId: AgentId, sandboxOnly: boolean): Promise<HandoverResult>;
  /** tracked.ts's: the session linked to the project's issue, change request or contact, as its tab
   *  shows it. */
  linkedSession(projectId: string, link: LinkRef): LinkedSession | undefined;
  /** contact-sessions.ts's, over the contacts the window's IPC reads. */
  contacts: ContactOps;
  /** Opens the contact in the repository's or worktree's preview tab, or a kept tab, and brings it to
   *  the front unless `background`. */
  openContact(ref: ProjectRef, contactId: number, keep: boolean, background: boolean): void;
  /** contact-sessions.ts's; `sandboxOnly` as for `ControlTerminals.createTab`. */
  sendContactToAgent(
    ref: ProjectRef,
    contactId: number,
    messageId: string | undefined,
    agentId: AgentId,
    sandboxOnly: boolean,
  ): Promise<HandoverResult>;
  /** contact-sessions.ts's; `sandboxOnly` as for `ControlTerminals.createTab`. */
  createContactIssue(
    ref: ProjectRef,
    contactId: number,
    messageId: string,
    agentId: AgentId,
    sandboxOnly: boolean,
  ): Promise<HandoverResult>;
  /** main.ts's teardown: ends every session and quits, optionally relaunching. */
  shutdown(relaunch: boolean): void;
  /** Its process starts with the first resize that draws it. */
  showTab(ref: ProjectRef, tabId: string): void;
  /** A desktop notification from this process, which holds the desktop session (a sandboxed hook has
   *  none). Must never throw: `hook` notifications on the way to answering a turn. A click brings
   *  `target` to the front; the notification center lists it with `mark`'s icon. */
  showDesktopNotification(title: string, message: string, target?: TabRef, mark?: NoticeMark, agentId?: AgentId): void;
  /** A notice in the window (Notices.tsx), as every other one main tells the user; a click on it shows
   *  `target`. */
  notice(severity: NoticeSeverity, message: string, title?: string, target?: TabRef): void;
  /** main.ts's, shared with ipc/environment.ts. */
  environment: Pick<EnvStore, "change" | "profile" | "profiles" | "remove">;
  envRequests: Pick<EnvRequests, "ask">;
  /** sbx-operations.ts's, built in main.ts. */
  sbx: SbxOperations;
}

/** The slice of TabSessionManager the verbs use. */
export interface ControlTerminals {
  inspect(): InspectedTab[];
  /** At the last fitted size or a default; false unless the tab awaits its first start. */
  start(tabId: string): boolean;
  /** False for a tab that neither stopped nor failed to start. */
  restart(tabId: string): boolean;
  write(tabId: string, data: string): void;
  /** Oldest first. */
  events(): ControlEvent[];
  /** `sandboxOnly`: opened from a sandbox, so it never runs on this machine. `prompt`: its first,
   *  for an agent that takes one. */
  createTab(agentId: AgentId, sandboxOnly: boolean, prompt?: string): TabDescriptor;
  /** The new tab taking over the tab's session, or why there is none. */
  handOver(tabId: string, agentId: AgentId, sandboxOnly: boolean): Promise<HandoverResult>;
  createCommandTab(command: ProjectCommand): TabDescriptor;
  closeTabs(tabIds: string[]): Promise<void>;
  /** Why the tab cannot be archived, as far as it shows before trying. */
  archiveRefusal(tabId: string): string | undefined;
  /** Takes the tab out of the open ones, keeping its session; answers what refused it. */
  archiveTab(tabId: string): ActionResult;
  /** In the archive's own order. */
  archivedSnapshot(): TabDescriptor[];
  /** Back at the end of the open tabs; answers what refused it. */
  reopenArchived(tabId: string): Promise<ActionResult>;
  /** Host paths where the tab sees them, mounted into its sandbox where it would not; unquoted. */
  seenPaths(tabId: string, hostPaths: string[]): Promise<string[]>;
  /** The agent's refusal, or nothing when it went through. */
  renameTab(tabId: string, title: string): Promise<ActionResult>;
  /** Links the tab's session to the project's issue, change request or contact, or the one it gets;
   *  answers what refused it. */
  link(tabId: string, link: LinkRef): LinkResult;
  /** Takes the tab's session off the project's issue, change request or contact; answers what refused
   *  it. */
  unlink(tabId: string, link: LinkRef): ActionResult;
  /** `at` is when the hook fired, not arrived (ControlRequest.at). An unknown tab is no error: it
   *  may have closed while its CLI ended the turn. */
  hookEvent(tabId: string, event: HookEvent, payload: string, at: number | undefined, side: CallerSide): HookOutcome;
}

/** The repository or worktree the caller's tab runs in; undefined for the run itself. */
export function callerRef(caller: ControlRequest["caller"]): ProjectRef | undefined {
  return caller.projectId === undefined ? undefined : projectRef(caller.projectId, caller.worktree);
}

/** The caller's own tab and the terminals holding it; none for a caller outside a tab. */
export function callerTab(
  deps: Pick<ControlDeps, "tabManagers">,
  caller: Caller,
): { terminals: ControlTerminals; tabId: string } | undefined {
  const own = callerRef(caller);
  const terminals = own && deps.tabManagers.get(own);
  return terminals && caller.tabId !== undefined ? { terminals, tabId: caller.tabId } : undefined;
}

/** A path of this machine where the caller's tab sees it (TabPlace.handPaths): mounted into its
 *  sandbox where it would not; as it is where it is not handed, or for a caller outside a tab. */
export async function seenPath(deps: Pick<ControlDeps, "tabManagers">, caller: Caller, hostPath: string): Promise<string> {
  const own = callerTab(deps, caller);
  return (own && (await own.terminals.seenPaths(own.tabId, [hostPath]))[0]) ?? hostPath;
}

/** A worktree of the project TET made, named as `tet-ctl` names one: by its branch, or else by
 *  its key. One made elsewhere cannot be addressed: TET never opens it. */
export function tetWorktree(project: Project, name: string): { worktree: Project["worktrees"][number]; ref: ProjectRef } {
  const worktree = project.worktrees.find((entry) => entry.branch === name) ?? project.worktrees.find((entry) => entry.key === name);
  if (!worktree) {
    throw new ControlError("not_found", `${project.name} has no worktree ${name} (see projects-list)`);
  }
  if (worktree.key === undefined) {
    throw new ControlError("bad_args", `the worktree of ${name} was made elsewhere, which TET cannot reach: use git`);
  }
  return { worktree, ref: projectRef(project.id, worktree.key) };
}

/**
 * The repository or worktree a verb acts on: without flags the caller's own; `--project` alone that
 * project's repository; `--worktree` one of its worktrees TET made (tetWorktree). Also the gate's
 * answer to "is this the caller's own".
 */
export function resolveCallerRef(
  store: ProjectLookup,
  args: Record<string, unknown>,
  caller: ControlRequest["caller"],
): { project: Project; ref: ProjectRef } {
  const askedProject = optionalText(args, "project");
  const projectId = askedProject ?? caller.projectId;
  if (!projectId) {
    throw new ControlError("bad_args", "no project: pass --project <id> (see projects-list)");
  }
  const project = projectById(store, projectId);
  const asked = optionalText(args, "worktree");
  if (asked === undefined) {
    return { project, ref: projectRef(projectId, askedProject === undefined ? caller.worktree : undefined) };
  }
  return { project, ref: tetWorktree(project, asked).ref };
}

/** The project of `id`, one TET has. */
export function projectById(store: ProjectLookup, id: string): Project {
  const project = store.get(id);
  if (!project) {
    throw new ControlError("not_found", PROJECT_NOT_FOUND);
  }
  return project;
}

/** The environment profile of `name`, in any case. */
export function profileByName(deps: Pick<ControlDeps, "environment">, name: string): EnvProfile {
  const profiles = deps.environment.profiles();
  const profile = profiles.find((candidate) => profileNameKey(candidate.name) === profileNameKey(name));
  if (!profile) {
    const known = profiles.map((candidate) => candidate.name).join(", ");
    throw new ControlError("bad_args", `unknown environment profile: ${name} (one of ${known})`);
  }
  return profile;
}

/** The agent of `id`, one TET has. */
export function agentById(deps: Pick<ControlDeps, "agents">, id: string): AgentDefinition {
  const agent = deps.agents.find((candidate) => candidate.id === id);
  if (!agent) {
    throw new ControlError("bad_args", `unknown agent: ${id} (see agents-list)`);
  }
  return agent;
}

/** `--agent`, one TET has. */
export function agentFlag(deps: Pick<ControlDeps, "agents">, args: Record<string, unknown>): AgentDefinition {
  return agentById(deps, text(args, "agent", "agent: pass --agent <id> (see agents-list)"));
}

/** What the tracker or the account refused, answered as a call the caller can mend. */
export async function refusable<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw new ControlError("bad_args", errorMessage(error));
  }
}

/** `--agent`, one the caller may open a tab of: a shell would run on this machine, so a sandbox
 *  opens only an sbx agent's tab, held to the sandbox (`CallerSide.holdsTabs`). */
export function openableAgent(deps: Pick<ControlDeps, "agents">, args: Record<string, unknown>, caller: Caller): AgentDefinition {
  const agent = agentFlag(deps, args);
  if (!caller.side.opens(agent)) {
    throw new ControlError("unauthorized", `a ${agent.id} tab does not run in a sandbox, so a sandbox cannot open one`);
  }
  return agent;
}

/** The repository's or worktree's terminals; one closed meanwhile is an internal error. */
export function terminalsOf(deps: Pick<ControlDeps, "tabManagers" | "store">, ref: ProjectRef): ControlTerminals {
  const terminals = deps.tabManagers.get(ref);
  if (!terminals) {
    throw new ControlError("internal", notOpenMessage(deps.store, ref));
  }
  return terminals;
}

/** The repository's or worktree's git state; one closed meanwhile is an internal error. */
export function repositoryOf(
  deps: Pick<ControlDeps, "repositories" | "store">,
  ref: ProjectRef,
): NonNullable<ReturnType<ControlDeps["repositories"]["get"]>> {
  const repo = deps.repositories.get(ref);
  if (!repo) {
    throw new ControlError("internal", notOpenMessage(deps.store, ref));
  }
  return repo;
}

/** Only the window asks about unsaved edits; from here they would be lost, whatever --force says. */
export function refuseUnsaved(deps: Pick<ControlDeps, "records">, refs: ProjectRef[], outcome: string): void {
  const unsaved = refs.flatMap((ref) => deps.records.editors(ref)).filter((editor) => editor.dirty);
  if (unsaved.length > 0) {
    throw new ControlError(
      "bad_args",
      `unsaved changes in ${unsaved.map((editor) => editor.path).join(", ")}, ${outcome}: ask the user to save or close them in TET`,
    );
  }
}
