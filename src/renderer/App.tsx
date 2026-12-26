import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLatest } from "./ui/use-latest";
import type { AgentId } from "../shared/types/agents";
import { EMPTY_REPOSITORY_STATE } from "../shared/types/git";
import { refKeyOf, projectRefsOf, worktreeName } from "../shared/types/project";
import type { EnvRequest } from "../shared/types/environment";
import type { Project, ProjectRef } from "../shared/types/project";
import type { TrackedRef } from "../shared/types/providers";
import { resolvedByRefKey, type ResolvedRef } from "./resolved-ref";
import { AddRepositoryDialog } from "./dialogs/AddRepositoryDialog";
import { EnvDialog } from "./dialogs/EnvDialog";
import { ArchiveList } from "./lanes/archive/ArchiveList";
import { CommandList } from "./lanes/commands/CommandList";
import { useBranchActions } from "./git/run-action";
import { Dialogs } from "./ui/Dialog";
import { SbxSettingsDialog } from "./dialogs/SbxSettingsDialog";
import { FilesLane } from "./lanes/files/FilesLane";
import { GitLane } from "./lanes/git/GitLane";
import { IssueList } from "./lanes/issues/IssueList";
import { ContactList } from "./lanes/contacts/ContactList";
import { useMailStatus, useWhatsAppStatus } from "./editor/contact/use-channel-status";
import { isLinked } from "../shared/types/contacts";
import { ChangeRequestList } from "./lanes/change-requests/ChangeRequestList";
import { Notices, notify, showProgress } from "./ui/Notices";
import { NoticeList } from "./lanes/notifications/NoticeList";
import { ProjectList } from "./lanes/projects/ProjectList";
import { useEnvProfiles } from "./lanes/projects/use-env-profiles";
import { activeAfterChange, activeAtStart, rememberActive } from "./lanes/projects/active-ref";
import { SettingsDialog, type SettingsTab } from "./dialogs/SettingsDialog";
import { useStoredSize } from "./ui/layout-storage";
import { useLanes } from "./lanes/use-lanes";
import { LANES, type Lane, type LaneSide } from "../shared/types/settings";
import { LANES_CHROME_WIDTH, MIN_CONTENT_WIDTH, MIN_AREA_HEIGHT, MIN_AREA_WIDTH, Sash } from "./ui/Sash";
import { TabList } from "./tabs/TabList";
import { TabArea } from "./tabs/TabArea";
import { groupTabs } from "./tabs/tab-groups";
import { NO_IDS } from "./tabs/tab-marks";
import { useTabMarks } from "./tabs/use-tab-marks";
import { PlusIcon } from "./ui/icons";
import { NavigationBar } from "./lanes/NavigationBar";
import { useWindowCovered } from "./ui/window-covered";
import { useHeldWhileHidden } from "./ui/use-held-while-hidden";
import { agentInfo, useAgents } from "./ui/use-agents";
import { focusTerminal, hasTerminal, isTabAnnotating, setAnnotating } from "./tabs/terminal-views";
import { forget, sameList } from "./identity";
import { onRefClosed, refClosed } from "./ref-lifetime";
import { PLATFORM } from "./platform";
import { DEFAULT_LAYOUT, inOrder, paneOf, tabsOnScreen } from "./tabs/pane-layout";
import { NO_TABS } from "./tabs/layout-state";
import { useProjectLayouts } from "./tabs/use-project-layouts";
import { contactOfTab, openTrackedTab, trackedNumberOf, workingTreePathOf, type EditorTab } from "./editor/editor-tab";
import { kindOf, type PaneTab } from "./tabs/pane-tab";
import { commentOnSelection } from "./editor/annotate-views";
import { canDiscardRefEdits } from "./editor/editor-views";
import { useAnnotateTargets } from "./tabs/use-annotate-targets";
import { useEditorOpening } from "./tabs/use-editor-opening";
import { useTabRestore } from "./tabs/use-tab-restore";
import { useEditorSync } from "./tabs/use-editor-sync";
import { useOfferedKinds } from "./lanes/projects/use-offered-kinds";
import { useRefHeads } from "./lanes/projects/use-ref-heads";
import { useWindowFocused } from "./ui/use-window-focused";
import { useWindowShortcuts } from "./ui/use-window-shortcuts";
import { useRefFeeds } from "./use-ref-feeds";

interface AppProps {
  /** Git creates them (Requirements.worktrees). */
  worktreesSupported: boolean;
  /** The lists the views draw first are filled. */
  onLoaded: () => void;
}

export function App({ worktreesSupported, onLoaded }: AppProps) {
  const [projects, setProjects] = useState<Project[]>([]);
  /** The list after an await: the control channel can add a project meanwhile. */
  const projectsRef = useLatest(projects);
  /** Each project's repository and the worktrees TET made, by the `refKey` every record below is
   *  kept under. Identity-stable where unchanged. */
  const refsHeld = useRef<Record<string, ResolvedRef>>({});
  const resolvedRefs = useMemo(() => resolvedByRefKey(refsHeld, projects), [projects]);
  /** The active repository or worktree, by `refKey`. */
  const [activeRefKey, setActiveRefKey] = useState<string | null>(null);
  /** For callbacks the project list gets, read on a click: depending on `activeRefKey` would remake
   *  them, and every row's props, on every switch. */
  const activeRefKeyRef = useLatest(activeRefKey);
  useEffect(() => rememberActive(activeRefKey), [activeRefKey]);
  const loadedProjects = useCallback((stored: Project[]) => {
    setProjects(stored);
    setActiveRefKey((current) => current ?? activeAtStart(stored));
  }, []);
  /** Each repository's or worktree's git state, tabs and starting flag (use-ref-feeds.ts);
   *  everything below is by `refKey` too. */
  const { states, tabs, starting, loaded } = useRefFeeds(projectsRef, loadedProjects);
  useEffect(() => {
    if (loaded) {
      onLoaded();
    }
  }, [loaded, onLoaded]);
  /**
   * Renderer-only, see `editor-tab.ts`; a repository or worktree with none has no entry. Untouched
   * tabs keep their instance across updates: `paneTabs` compares items.
   */
  const [editorTabs, setEditorTabs] = useState<Record<string, EditorTab[]>>({});
  const editorTabsRef = useLatest(editorTabs);
  /** The Tabs section lists terminals and editors; unchanged items retain their identity for panes. */
  const paneTabsRef = useRef<Record<string, PaneTab[]>>({});
  const paneTabs = useMemo(() => {
    const next: Record<string, PaneTab[]> = { ...tabs };
    for (const [refKey, editors] of Object.entries(editorTabs)) {
      next[refKey] = sameList(paneTabsRef.current[refKey], [...(tabs[refKey] ?? []), ...editors], NO_TABS);
    }
    paneTabsRef.current = next;
    return next;
  }, [tabs, editorTabs]);
  /** The editor tabs and plain shells a restart brings back (use-tab-restore.ts). */
  useTabRestore(resolvedRefs, states, tabs, editorTabs, setEditorTabs);
  /**
   * Split state lives here, not in `TabArea`: shortcuts and marks/seen need what is on screen
   * across every pane — one tab per pane (`visibleTabIds`). A pane asks for a selection change
   * through `onActivateTab`. See "Split view" in AGENTS.md.
   */
  const { layouts, activateTab, snapTab, appendTab, reorderTabs, focusPane, placeTab } = useProjectLayouts(paneTabs, starting);
  /** The editors kept in step with the tabs, the layout and the states (use-editor-sync.ts). */
  useEditorSync(editorTabs, layouts, states);
  /** The branch commands' gate, and the git lane's and project list's ways in (run-action.ts). */
  const { activeBranch, projectListBusy, runIn } = useBranchActions(activeRefKey);
  // Section defaults and limits.
  const [branchTreeHeight, setBranchTreeHeight] = useStoredSize("branch-tree", 260, MIN_AREA_HEIGHT);
  const [fileSearchHeight, setFileSearchHeight] = useStoredSize("file-search", 260, MIN_AREA_HEIGHT);
  const [projectsHeight, setProjectsHeight] = useStoredSize("projects-height", 260, MIN_AREA_HEIGHT);
  const [addOpen, setAddOpen] = useState(false);
  /** Window-wide, not per project. `tab`: where a view sent the user to. */
  const [settingsOpen, setSettingsOpen] = useState<{ tab?: SettingsTab } | null>(null);
  const [sbxSettingsProject, setSbxSettingsProject] = useState<Project | null>(null);
  /** What an agent asked for with `tet-ctl env-request`; main sends one at a time. */
  const [envRequest, setEnvRequest] = useState<EnvRequest | null>(null);
  /** The environment profiles, and what changes a project's (use-env-profiles.ts). */
  const { envProfiles, setEnvProfile, applyHomes } = useEnvProfiles(resolvedRefs, tabs);

  // Before onNotice, whose subscription tells main the window listens.
  useEffect(() => window.tet.onNoticeProgress(showProgress), []);
  useEffect(
    () =>
      window.tet.onNotice(({ severity, title, message, toast, target, mark, agentId, opens }) =>
        notify(severity, message, { title, toast, target, mark, agentId, opens }),
      ),
    [],
  );

  /** Makes a repository or worktree active, by its `refKey`, as a row or the git lane picks it. */
  const activateRef: (refKey: string) => void = setActiveRefKey;

  /** The project row's remove, once the row asked about its worktrees; the list follows through
   *  `projects:changed`. */
  const removeProject = useCallback(
    async (projectId: string) => {
      const project = projectsRef.current.find((entry) => entry.id === projectId);
      if (!project || !(await canDiscardRefEdits(...projectRefsOf(project)))) {
        return;
      }
      const result = await window.tet.projects.remove(projectId);
      if (!result.ok) {
        notify("error", result.error);
      }
    },
    [projectsRef],
  );

  const reorderProjects = useCallback((ordered: Project[]) => {
    setProjects(ordered);
    void window.tet.projects.reorder(ordered.map((project) => project.id));
  }, []);

  /**
   * Shows a tab opened from outside the tab area, making its repository or worktree active: a one-off
   * write into the layout (`placeTab`: a saved command's goes where its line last lay).
   */
  const showTab = useCallback(
    (refKey: string, tabId: string, command?: string) => {
      setActiveRefKey(refKey);
      placeTab(refKey, tabId, command);
    },
    [placeTab],
  );

  // A ctl-channel tab, shown like a saved command's: drawing it starts its process.
  useEffect(() => window.tet.tabs.onShow(({ ref, tabId }) => showTab(refKeyOf(ref), tabId)), [showTab]);
  const showNoticeTab = useCallback((ref: ProjectRef, tabId: string) => showTab(refKeyOf(ref), tabId), [showTab]);

  /** The conflicts a notice is about, sent to a new tab of the agent, shown; a notice when refused. */
  const sendConflicts = useCallback(
    (ref: ProjectRef, agentId: AgentId) => {
      void window.tet.tabs.resolveConflicts(ref, agentId).then((result) => {
        if (result.ok) {
          showTab(refKeyOf(ref), result.tab.tabId);
        } else {
          notify("error", result.error);
        }
      });
    },
    [showTab],
  );

  const focused = useWindowFocused();
  const covered = useWindowCovered();

  const activeResolved = (activeRefKey ? resolvedRefs[activeRefKey] : undefined) ?? null;

  /**
   * The active repository's or worktree's tabs on screen (`tabsOnScreen`): the one definition marks,
   * `seen` and notifications (`tabs.reportOnScreen`) go by. Identity-stable: it is reported on
   * change.
   */
  const onScreenTabIdsRef = useRef<string[]>(NO_IDS);
  const onScreenTabIds = useMemo(() => {
    const next = activeRefKey ? tabsOnScreen(layouts[activeRefKey] ?? DEFAULT_LAYOUT, focused, covered) : NO_IDS;
    onScreenTabIdsRef.current = sameList(onScreenTabIdsRef.current, next, NO_IDS);
    return onScreenTabIdsRef.current;
  }, [focused, covered, activeRefKey, layouts]);

  // May include editor tabs, which match no tab in the main process.
  const activeRef = activeResolved?.ref ?? null;
  useEffect(() => {
    window.tet.tabs.reportOnScreen(activeRef, onScreenTabIds);
  }, [activeRef, onScreenTabIds]);

  /** Finished, waiting, starting and working tabs, and the ways to them (use-tab-marks.ts). */
  const { marks, showWorking, showFinished, showWaiting, jumpToWaiting } = useTabMarks(
    tabs,
    activeRefKey,
    activeRef,
    onScreenTabIds,
    showTab,
  );

  useEffect(() => onRefClosed((ref) => setEditorTabs((current) => forget(current, refKeyOf(ref)))), []);

  // The one way the list changes, whoever asked — the dialog, a row's close, the git lane's
  // worktrees or the control channel (projects.ts): main announces, this follows. A project
  // opened where no agent is installed can only run sandboxed, so its SBX Settings open at once,
  // locked (SbxSettingsDialog); not a worktree, which has none.
  useEffect(
    () =>
      window.tet.projects.onChanged(({ projects: list, added, removed, show }) => {
        setProjects(list);
        setActiveRefKey((current) => activeAfterChange(current, list, removed, show));
        for (const ref of removed ?? []) {
          refClosed(ref);
        }
        const opened = added?.find((ref) => ref.worktree === undefined);
        const project = opened && list.find((entry) => entry.id === opened.projectId);
        if (project) {
          void window.tet.startup.anyAgentInstalled().then((installed) => {
            // Never over one already open: its edits are for its own project.
            if (!installed) {
              setSbxSettingsProject((current) => current ?? project);
            }
          });
        }
      }),
    [],
  );

  /** The project rows' HEAD, remote and dirty flag (use-ref-heads.ts). */
  const heads = useRefHeads(states);
  /** A repository's or worktree's first read is underway: until it is in, its state is missing or
   *  the empty one, without a head or an error. */
  const readingStates = Object.keys(resolvedRefs).some((refKey) => !states[refKey]?.head && !states[refKey]?.error);

  /** The title bar's project and branch: the active repository's or worktree's. */
  const activeProject = activeResolved ? projects.find((project) => project.id === activeResolved.ref.projectId) : undefined;
  const activeBranchName = activeResolved
    ? activeResolved.worktree
      ? worktreeName(activeResolved.worktree)
      : heads[activeResolved.refKey]?.head
    : undefined;

  const agents = useAgents();
  const activeLayout = activeRefKey ? (layouts[activeRefKey] ?? DEFAULT_LAYOUT) : DEFAULT_LAYOUT;
  const activePaneTabs = activeRefKey ? paneTabs[activeRefKey] : undefined;
  const activeTabId = activeLayout.activeTab[activeLayout.focusedPane] ?? undefined;
  const activeResolvedRef = useLatest(activeResolved);
  const focusedPaneRef = useLatest(activeLayout.focusedPane);
  /** The Tabs section's plus and an empty pane's: a tab in the focused pane. Stable, as every
   *  `TabArea` is handed it. */
  const newTab = useCallback(
    (agentId: AgentId) => {
      if (activeResolvedRef.current) {
        const { ref, refKey } = activeResolvedRef.current;
        const paneId = focusedPaneRef.current;
        void window.tet.tabs.create(ref, agentId).then((tab) => appendTab(refKey, tab.tabId, paneId));
      }
    },
    [activeResolvedRef, focusedPaneRef, appendTab],
  );

  /** A shell tab in that repository or worktree. */
  const openShellTab = useCallback(
    (ref: ProjectRef) => {
      void window.tet.tabs.create(ref, "shell").then((tab) => showTab(refKeyOf(ref), tab.tabId));
    },
    [showTab],
  );

  /** The `nextTab`/`previousTab` shortcuts, within the focused pane, as the Tabs section lists them. */
  const cycleTab = useCallback(
    (direction: 1 | -1) => {
      if (!activeRefKey) {
        return;
      }
      const layout = layouts[activeRefKey] ?? DEFAULT_LAYOUT;
      const list = groupTabs(inOrder(layout.order, paneTabs[activeRefKey] ?? []))
        .flat()
        .filter((tab) => paneOf(layout, tab.tabId) === layout.focusedPane);
      if (list.length === 0) {
        return;
      }
      const at = list.findIndex((tab) => tab.tabId === layout.activeTab[layout.focusedPane]);
      const next = list[(at + direction + list.length) % list.length];
      activateTab(activeRefKey, next.tabId, layout.focusedPane);
    },
    [activeRefKey, paneTabs, layouts, activateTab],
  );

  /** The `newShellTab` shortcut. */
  const newShellTab = useCallback(() => {
    if (activeRef) {
      openShellTab(activeRef);
    }
  }, [activeRef, openShellTab]);

  /** The `annotate` shortcut: the focused pane's active tab, where it is a terminal of an agent with
   *  a prompt and shown; an editor's has its selection commented on, no mode to put it in. */
  const annotate = useCallback(() => {
    const tab = activeResolved && activeTabId ? activePaneTabs?.find((candidate) => candidate.tabId === activeTabId) : undefined;
    const kinded = tab && kindOf(tab);
    if (!activeResolved || !kinded) {
      return;
    }
    if (kinded.kind === "editor") {
      void commentOnSelection(kinded.tab.tabId);
      return;
    }
    const { tabId, agentId } = kinded.tab;
    if (
      agentInfo(agents, agentId)?.takesPrompt === true &&
      hasTerminal(activeResolved.ref, tabId) &&
      !isTabAnnotating(activeResolved.ref, tabId)
    ) {
      setAnnotating(activeResolved.ref, tabId, true);
      focusTerminal(activeResolved.ref, tabId);
    }
  }, [activeResolved, activeTabId, activePaneTabs, agents]);

  /**
   * Refresh on window focus, for changes the watcher missed. Only the repository or worktree on
   * screen — each other would cost git processes for a state nobody reads.
   */
  useEffect(() => {
    if (!activeRef) {
      return;
    }
    const onFocus = (): void => {
      void window.tet.repository.refresh(activeRef);
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [activeRef]);

  /** The Contacts lane is there only once a channel is set up, WhatsApp linked or the mail account
   *  signed in, with or without a contact yet. */
  const whatsapp = useWhatsAppStatus();
  const mail = useMailStatus();
  const channelSetUp = (whatsapp !== undefined && isLinked(whatsapp)) || mail?.state === "signedIn";
  const offered = useOfferedKinds(activeResolved?.ref.projectId, activeResolved ? heads[activeResolved.refKey]?.remoteUrl : undefined);
  const hasProject = activeResolved !== null;
  /** What the active project has nothing for; every lane on the right but Notifications needs one. */
  const hiddenLanes = useMemo<readonly Lane[]>(() => {
    const has: Partial<Record<Lane, boolean>> = {
      issues: offered.issue,
      "change-requests": offered["change-request"],
      contacts: channelSetUp,
    };
    return LANES.right.filter((lane) => lane !== "notifications" && (!hasProject || has[lane] === false));
  }, [hasProject, offered, channelSetUp]);
  /** The lane each side shows, its width and slide (use-lanes.ts). */
  const lanes = useLanes(hiddenLanes, activeRefKeyRef, setActiveRefKey);
  const { toggleLane, showChanges } = lanes;

  useWindowShortcuts({
    settings: () => setSettingsOpen({}),
    toggleProjects: () => toggleLane("projects"),
    toggleGit: () => toggleLane("git"),
    toggleFiles: () => toggleLane("files"),
    toggleIssues: () => toggleLane("issues"),
    toggleChangeRequests: () => toggleLane("change-requests"),
    toggleArchive: () => toggleLane("archive"),
    toggleNotices: () => toggleLane("notifications"),
    jumpToWaiting,
    nextTab: () => cycleTab(1),
    previousTab: () => cycleTab(-1),
    newShellTab,
    annotate,
  });

  const activeState = (activeRefKey ? states[activeRefKey] : undefined) ?? EMPTY_REPOSITORY_STATE;
  // The lanes reading the state keep the one they last showed while hidden: every push would
  // re-render their trees and lists for nobody.
  const gitLaneState = useHeldWhileHidden(activeState, lanes.right.shownLane === "git", activeRefKey);
  const changeRequestsState = useHeldWhileHidden(activeState, lanes.right.shownLane === "change-requests", activeRefKey);

  // Stable handles, so memoized views re-render only for what they show.
  const openAdd = useCallback(() => setAddOpen(true), []);
  const closeAdd = useCallback(() => setAddOpen(false), []);
  const openSettings = useCallback(() => setSettingsOpen({}), []);
  const openAccounts = useCallback(() => setSettingsOpen({ tab: "accounts" }), []);
  const closeSettings = useCallback(() => setSettingsOpen(null), []);
  const openSbxSettings = useCallback(
    (projectId: string) => setSbxSettingsProject(projects.find((candidate) => candidate.id === projectId) ?? null),
    [projects],
  );
  const closeSbxSettings = useCallback(() => setSbxSettingsProject(null), []);
  /** Opening and closing editor tabs (use-editor-opening.ts). */
  const { openEditor, openActiveDiff, closeEditors } = useEditorOpening(editorTabsRef, setEditorTabs, activateTab, activateRef, activeRef);
  /** The agents' tabs an editor's annotations can be sent to (use-annotate-targets.ts). */
  useAnnotateTargets(useLatest(tabs), useLatest(agents), activateTab);
  /** A notice's issue or change request, in its tab in the project's repository. */
  const openNoticeTracked = useCallback(
    (projectId: string, tracked: TrackedRef) => {
      activateRef(refKeyOf({ projectId }));
      openTrackedTab(openEditor, { projectId }, tracked);
    },
    [openEditor, activateRef],
  );
  useEffect(() => {
    const offRequest = window.tet.env.onRequest(setEnvRequest);
    const offWithdrawn = window.tet.env.onWithdrawn((id) => setEnvRequest((current) => (current?.id === id ? null : current)));
    return () => {
      offRequest();
      offWithdrawn();
    };
  }, []);
  const closeEnvRequest = useCallback(() => setEnvRequest(null), []);
  /** A side's lanes, in a fixed order, each in the DOM at width 0 while not shown (so a slide has a
   *  box to transition) and mounted throughout, so hiding one keeps selection, filter, open folders
   *  and a running action's bar. */
  const renderLanes = (side: LaneSide): ReactNode => {
    const { shownLane, width, setWidth, slidingLanes, stopSliding } = lanes[side];
    const other = lanes[side === "left" ? "right" : "left"];
    return LANES[side].map((lane) => {
      const shown = lane === shownLane;
      const sash = shown && (
        <Sash
          orientation="vertical"
          size={width}
          min={MIN_AREA_WIDTH}
          minOther={MIN_CONTENT_WIDTH + LANES_CHROME_WIDTH + (other.shownLane ? other.width : 0)}
          reverse={side === "right"}
          onResize={setWidth}
        />
      );
      return (
        <Fragment key={lane}>
          {side === "right" && sash}
          <div
            className={["lane", shown && "shown", slidingLanes.has(lane) && "sliding"].filter(Boolean).join(" ")}
            style={{ width: shown ? width : 0 }}
            // Its own width's alone: a child's transition (a sash's hover) bubbles here too.
            onTransitionEnd={(event) => {
              if (event.target === event.currentTarget && event.propertyName === "width") {
                stopSliding(lane);
              }
            }}
          >
            {lane === "projects" && (
              <div className={`lane-content${shown ? "" : " hidden"}`}>
                <ProjectList
                  projects={projects}
                  resolvedRefs={resolvedRefs}
                  activeRefKey={activeRefKey}
                  onActivateRef={activateRef}
                  onRemove={removeProject}
                  onReorder={reorderProjects}
                  onAdd={openAdd}
                  heads={heads}
                  marks={marks}
                  onShowChanges={showChanges}
                  onShowWorking={showWorking}
                  onShowFinished={showFinished}
                  onShowWaiting={showWaiting}
                  onSbxSettings={openSbxSettings}
                  envProfiles={envProfiles}
                  onSetEnvProfile={setEnvProfile}
                  runIn={runIn}
                  busy={projectListBusy || readingStates}
                  worktreesSupported={worktreesSupported}
                  height={activeResolved ? projectsHeight : undefined}
                />
                {activeResolved && (
                  <>
                    <Sash
                      orientation="horizontal"
                      size={projectsHeight}
                      min={MIN_AREA_HEIGHT}
                      minOther={MIN_AREA_HEIGHT}
                      onResize={setProjectsHeight}
                    />
                    <TabList
                      key={activeResolved.refKey}
                      resolved={activeResolved}
                      tabs={activePaneTabs ?? NO_TABS}
                      layout={activeLayout}
                      agents={agents}
                      busy={starting[activeResolved.refKey] ?? false}
                      finishedTabIds={marks[activeResolved.refKey]?.finished ?? NO_IDS}
                      waitingTabIds={marks[activeResolved.refKey]?.waiting ?? NO_IDS}
                      onActivateTab={activateTab}
                      onReorderTabs={reorderTabs}
                      onCloseEditors={closeEditors}
                      onNewTab={newTab}
                      onOpenEditor={openEditor}
                    />
                  </>
                )}
              </div>
            )}
            {lane === "commands" && (
              <div className={`lane-content${shown ? "" : " hidden"}`}>
                <CommandList resolved={activeResolved} onOpenTab={showTab} />
              </div>
            )}
            {lane === "files" && activeResolved && (
              <FilesLane
                resolved={activeResolved}
                shown={shown}
                openPath={workingTreePathOf(editorTabs[activeResolved.refKey], activeTabId)}
                onOpenFile={openEditor}
                searchHeight={fileSearchHeight}
                onSearchHeight={setFileSearchHeight}
              />
            )}
            {lane === "issues" && activeResolved && (
              // Keyed by project: the repository and its worktrees read one tracker.
              <IssueList
                key={activeResolved.ref.projectId}
                resolved={activeResolved}
                shown={shown}
                openIssue={trackedNumberOf("issue", editorTabs[activeResolved.refKey], activeTabId)}
                activeTabId={activeTabId}
                onOpenFile={openEditor}
                onOpenAccounts={openAccounts}
              />
            )}
            {lane === "change-requests" && activeResolved && (
              // Keyed by project: the repository and its worktrees read one remote.
              <ChangeRequestList
                key={activeResolved.ref.projectId}
                resolved={activeResolved}
                state={changeRequestsState}
                shown={shown}
                branch={activeBranch}
                openChangeRequest={trackedNumberOf("change-request", editorTabs[activeResolved.refKey], activeTabId)}
                onOpenFile={openEditor}
                onOpenAccounts={openAccounts}
              />
            )}
            {lane === "contacts" && activeResolved && channelSetUp && (
              <ContactList
                resolved={activeResolved}
                shown={shown}
                projects={projects}
                loading={whatsapp?.state === "syncing"}
                whatsappOnline={whatsapp?.state === "syncing" || (whatsapp?.state === "linked" && whatsapp.connected)}
                openContact={contactOfTab(editorTabs[activeResolved.refKey], activeTabId)}
                activeTabId={activeTabId}
                onOpenFile={openEditor}
              />
            )}
            {lane === "archive" && activeResolved && (
              // Keyed by repository or worktree: each has its own archived tabs.
              <ArchiveList key={activeResolved.refKey} resolved={activeResolved} shown={shown} onOpenTab={showTab} />
            )}
            {lane === "notifications" && (
              <NoticeList shown={shown} onShowTab={showNoticeTab} onOpenTracked={openNoticeTracked} onSendConflicts={sendConflicts} />
            )}
            {lane === "git" && activeResolved && (
              <GitLane
                resolved={activeResolved}
                state={gitLaneState}
                shown={shown}
                branch={activeBranch}
                treeHeight={branchTreeHeight}
                onTreeHeight={setBranchTreeHeight}
                onOpenDiff={openActiveDiff}
                onActivateRef={activateRef}
                onSendConflicts={sendConflicts}
              />
            )}
          </div>
          {side === "left" && sash}
        </Fragment>
      );
    });
  };

  return (
    <div className="app">
      {/* The drag region and the window controls' space. */}
      <div className={PLATFORM.centersTitle ? "titlebar titlebar-centered" : "titlebar"}>
        <img className="titlebar-icon" src="icon.png" alt="" />
        <span className="titlebar-name">TET</span>
        {activeProject && (
          <>
            <span className="titlebar-sep" />
            <span key={activeProject.id} className="titlebar-name titlebar-project" title={activeProject.name}>
              {activeProject.name}
            </span>
            {activeBranchName && (
              <>
                <span className="titlebar-sep" />
                <span key={activeBranchName} className="titlebar-name titlebar-project titlebar-branch" title={activeBranchName}>
                  {activeBranchName}
                </span>
              </>
            )}
          </>
        )}
      </div>

      <div className="body">
        {renderLanes("left")}

        <main className="content">
          {/* Every repository's and worktree's terminals stay mounted, so switching keeps buffers
              and processes. */}
          {Object.values(resolvedRefs).map((resolved) => (
            <TabArea
              key={resolved.refKey}
              resolved={resolved}
              tabs={paneTabs[resolved.refKey] ?? NO_TABS}
              visible={resolved.refKey === activeRefKey}
              agents={agents}
              onOpenEditor={openEditor}
              layout={layouts[resolved.refKey] ?? DEFAULT_LAYOUT}
              onActivateTab={activateTab}
              onSnapTab={snapTab}
              onFocusPane={focusPane}
              onNewTab={newTab}
              onCloseEditors={closeEditors}
            />
          ))}
          {!activeResolved && (
            <div className="empty-workspace">
              <p>No repository open.</p>
              <button className="button" onClick={openAdd}>
                <PlusIcon />
                <span>Add Repository</span>
              </button>
            </div>
          )}
        </main>
        {renderLanes("right")}
        <NavigationBar
          shownLane={lanes.right.shownLane}
          hiddenLanes={hiddenLanes}
          onToggleLane={toggleLane}
          onOpenSettings={openSettings}
        />
      </div>

      {addOpen && <AddRepositoryDialog onClose={closeAdd} />}

      {settingsOpen && <SettingsDialog tab={settingsOpen.tab} onHomesSaved={applyHomes} onClose={closeSettings} />}
      {sbxSettingsProject && <SbxSettingsDialog key={sbxSettingsProject.id} project={sbxSettingsProject} onClose={closeSbxSettings} />}
      {envRequest && <EnvDialog key={envRequest.id} request={envRequest} onClose={closeEnvRequest} />}

      <Notices onShowTab={showNoticeTab} onOpenTracked={openNoticeTracked} onSendConflicts={sendConflicts} />
      <Dialogs />
    </div>
  );
}
