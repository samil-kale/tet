import { memo, useCallback, useEffect, useRef, useState, type HTMLAttributes, type ReactNode } from "react";
import type { AgentId, AgentInfo } from "../../shared/types/agents";
import { LINK_KINDS, turnMarked, type LinkRef, type TabDescriptor } from "../../shared/types/terminals";
import { inOrder, PANE_LABELS, paneOf, PRESET_PANES, visibleTabIds } from "./pane-layout";
import type { PaneId, ProjectLayout } from "./pane-layout";
import { agentEntry } from "../ui/agent-icons";
import { agentInfo } from "../ui/use-agents";
import { SEPARATOR, useContextMenu, type ContextMenuEntry } from "../ui/ContextMenu";
import { askName, confirmed, refusal } from "../ui/Dialog";
import { FilterField } from "../ui/FilterField";
import { MenuButton } from "../ui/MenuButton";
import { notify } from "../ui/Notices";
import { Section } from "../ui/Section";
import { TabMark } from "../ui/TabMark";
import { clearTerminalOutput, hasTerminal, isTabAnnotating, resetMouseModes, setAnnotating } from "./terminal-views";
import { editorLabel, keepMoved, kindOf, paneTabKind, terminalLabel, type PaneTab, type PaneTabKind } from "./pane-tab";
import { LINK_FACES, setTabDrag, tabFace, TabIcon } from "./tab-face";
import { groupTabs } from "./tab-groups";
import { tabMarkOf } from "./tab-marks";
import { useEditorBusy } from "../editor/EditorHost";
import { openContactTab, openTrackedTab, type OpenEditor } from "../editor/editor-tab";
import { getEditorSnapshot, keepEditor } from "../editor/editor-views";
import { sendTabTrackedToAgent } from "../editor/tracked/tracked-views";
import { trackedSessionEntry } from "../editor/tracked/TrackedBar";
import { linkedSessionsOf, useWatchedSessions } from "../editor/tracked/use-linked-sessions";
import { IconButton } from "../ui/IconButton";
import { CloseIcon, PlusIcon } from "../ui/icons";
import { reorder, useDragReorder } from "../ui/drag-reorder";
import type { ProjectRef } from "../../shared/types/project";
import type { ResolvedRef } from "../resolved-ref";

/** What VS Code's own tab rename accepts. */
export const MAX_TITLE_LENGTH = 50;

/** The drag that reorders the list. Beside it a row carries `TAB_DRAG_TYPE`, which the panes take. */
const ROW_DRAG_TYPE = "application/x-tet-tab-row";

interface TabListProps {
  /** The active repository or worktree. */
  resolved: ResolvedRef;
  /** Its tabs, listed in the layout's order. */
  tabs: PaneTab[];
  layout: ProjectLayout;
  agents: AgentInfo[];
  /** One of its tabs starting, or its sessions being listed. */
  busy: boolean;
  /** Tabs whose finished turn is not yet seen, and those stopped on an unanswered question — App
   *  decides, this draws. */
  finishedTabIds: string[];
  waitingTabIds: string[];
  /** Shows a tab where it lies, or in `paneId`. By `refKey`, as the callbacks below. */
  onActivateTab: (refKey: string, tabId: string, paneId?: PaneId) => void;
  onReorderTabs: (refKey: string, tabIds: string[]) => void;
  /** Editor tabs are renderer-only, unknown to `tabs.close`. */
  onCloseEditors: (refKey: string, tabIds: string[]) => void;
  onNewTab: (agentId: AgentId) => void;
  /** Opens a file or issue in an editor tab, answering the tab. */
  onOpenEditor: (ref: ProjectRef, path: string, how?: OpenEditor) => string;
}

/**
 * The tabs of the active repository or worktree, whichever pane they lie in: terminals and editors
 * in one order, a session's framed with those of what it is linked to (`groupTabs`). A click shows one
 * in its pane; dragged onto a pane or a snap zone it moves there (`TabArea`), within the list its group is
 * reordered by the first tab, disabled while filtering. Keyed by repository or worktree by the app.
 */
export const TabList = memo(function TabList({
  resolved,
  tabs: unordered,
  layout,
  agents,
  busy,
  finishedTabIds,
  waitingTabIds,
  onActivateTab,
  onReorderTabs,
  onCloseEditors,
  onNewTab,
  onOpenEditor,
}: TabListProps) {
  const { ref: at, refKey, path: folder } = resolved;
  // Read by a tab's menu alone, when it opens.
  useWatchedSessions("issue", at.projectId);
  useWatchedSessions("change-request", at.projectId);
  const [filter, setFilter] = useState("");
  const query = filter.trim().toLowerCase();
  const groups = groupTabs(inOrder(layout.order, unordered));
  const tabs = groups.flat();
  const nameOf = (tab: PaneTab): string => {
    const kinded = kindOf(tab);
    return kinded.kind === "editor" ? editorLabel(kinded.tab) : terminalLabel(kinded.tab, agents);
  };
  // A session's tab stays above one of its group that matches.
  const shownGroups = groups
    .map((group, index) => {
      const matching = group.filter((tab) => nameOf(tab).toLowerCase().includes(query));
      return { index, shown: matching.length === 0 || matching.includes(group[0]) ? matching : [group[0], ...matching] };
    })
    .filter(({ shown }) => shown.length > 0);
  const shownTabs = shownGroups.flatMap(({ shown }) => shown);
  const activeTabId = layout.activeTab[layout.focusedPane];
  const onScreen = visibleTabIds(layout);

  const tabMenu = useContextMenu<string>();
  const closeTabMenu = tabMenu.close;
  const rowElements = useRef(new Map<string, HTMLDivElement>());
  const activate = useCallback((tabId: string, paneId?: PaneId) => onActivateTab(refKey, tabId, paneId), [onActivateTab, refKey]);

  // Disabled while filtering: a drag's index is the full list's, and a filtered-out row no longer sits there.
  const reorderable = query === "";
  const { targetProps, handleProps, listProps, rowClasses } = useDragReorder({
    dragType: ROW_DRAG_TYPE,
    count: groups.length,
    payloadOf: (index) => groups[index][0].tabId,
    indexOf: (tabId) => groups.findIndex(([lead]) => lead.tabId === tabId),
    onMove: (from, to) => {
      keepMoved(groups[from][0].tabId);
      onReorderTabs(
        refKey,
        reorder(groups, from, to)
          .flat()
          .map((tab) => tab.tabId),
      );
    },
  });

  // A new or newly activated tab can lie past the list's visible height.
  useEffect(() => {
    if (activeTabId) {
      rowElements.current.get(activeTabId)?.scrollIntoView({ block: "nearest" });
    }
  }, [activeTabId]);

  const editorBusy = useEditorBusy(at, unordered);

  /** A tab's "Open Issue", "Open Pull/Merge Request" or "Open Contact": what its session is linked to,
   *  in the preview tab. */
  const openLinked = ({ kind, number }: LinkRef): void => {
    if (kind === "contact") {
      openContactTab(onOpenEditor, at, number);
    } else {
      openTrackedTab(onOpenEditor, at, { kind, number });
    }
  };

  /**
   * Editor tabs close in the renderer, terminals in main. Their unsaved-edit question may keep them
   * open while the same "Close All"'s terminals go — deleting their sessions for good, a session
   * still running in a terminal (`openedInTerminal`) asked about first.
   */
  const closeTabs = useCallback(
    async (tabIds: string[]) => {
      const opened = unordered.filter((tab) => {
        const kinded = kindOf(tab);
        return tabIds.includes(tab.tabId) && kinded.kind === "terminal" && kinded.tab.openedInTerminal === true;
      }).length;
      if (
        opened > 0 &&
        !(await confirmed({
          title: "Close tab",
          message:
            opened === 1
              ? "This session is open in a terminal. Close its tab?"
              : `${opened} sessions are open in a terminal. Close their tabs?`,
          detail: "Closing the tab deletes the session.",
          confirmLabel: opened === 1 ? "Delete session" : "Delete sessions",
        }))
      ) {
        return;
      }
      const byKind: Record<PaneTabKind, string[]> = { terminal: [], editor: [] };
      for (const tabId of tabIds) {
        byKind[paneTabKind(tabId)].push(tabId);
      }
      if (byKind.editor.length > 0) {
        onCloseEditors(refKey, byKind.editor);
      }
      if (byKind.terminal.length > 0) {
        void window.tet.tabs.close(at, byKind.terminal);
      }
    },
    [at, refKey, onCloseEditors, unordered],
  );

  const restartTab = useCallback(
    (tabId: string) => {
      // The menu closing under the pointer sends a mouse move; a process already quitting echoes it as text.
      resetMouseModes(at, tabId);
      void window.tet.tabs.restart(at, tabId);
    },
    [at],
  );

  /** The tab menu's Archive: keeps the session, to the Archive lane. */
  const archiveTab = useCallback((tabId: string) => void window.tet.tabs.archive(at, [tabId]), [at]);

  /** The tab stops for it, so a turn still running is asked about first. */
  const openInTerminal = useCallback(
    async (tab: TabDescriptor) => {
      const answer =
        !turnMarked(tab) ||
        (await confirmed({
          title: "Open in Terminal",
          message: "Open this session in a terminal?",
          detail: "Its turn is still running. The tab stops and the turn is cut short.",
          confirmLabel: "Open in Terminal",
        }));
      if (answer) {
        await window.tet.tabs.openInTerminal(at, tab.tabId);
      }
    },
    [at],
  );

  /** The tab menu's Mount File and Mount Folder: the picked path is mounted like a dropped one
   *  (handPaths says the mount or its refusal as a notice); nothing is typed into the tab. */
  const mountPath = useCallback(
    async (tabId: string, kind: "file" | "folder") => {
      const title = `Mount a ${kind} into the sandbox`;
      const picked = await (kind === "file"
        ? window.tet.projects.pickFile(title, [folder])
        : window.tet.projects.pickDirectory(title, [folder]));
      if (picked !== null) {
        await window.tet.drops.handPaths(at, tabId, [picked]);
      }
    },
    [at, folder],
  );

  /** The new tab opens beside this one; no question is up to show a refusal, so it is a notice. */
  const handOver = useCallback(
    async (tabId: string, agentId: AgentId) => {
      const result = await window.tet.tabs.handOver(at, tabId, agentId);
      if (result.ok) {
        activate(result.tab.tabId);
      } else {
        notify("error", result.error);
      }
    },
    [at, activate],
  );

  // The menu's tab closed under it (`tet-ctl`): its close entries, counted without that tab, would close
  // the whole group. Not drawn until the effect closes it.
  const tabMenuOpen = tabMenu.target !== undefined && tabs.some((tab) => tab.tabId === tabMenu.target);
  useEffect(() => {
    if (tabMenu.target !== undefined && !tabMenuOpen) {
      closeTabMenu();
    }
  }, [tabMenu.target, tabMenuOpen, closeTabMenu]);

  const askRename = useCallback(
    async (tab: TabDescriptor) => {
      await askName({
        title: "Rename session",
        current: tab.title,
        confirmLabel: "Rename",
        maxLength: MAX_TITLE_LENGTH,
        submit: async (name) => refusal(await window.tet.tabs.rename(at, tab.tabId, name)),
      });
    },
    [at],
  );

  /**
   * Restart, Clear for the shell, the close actions, rename and archive and hand-over for an agent
   * with sessions, the mounts for a sandboxed tab, and the moves to the other panes. A close acts on the
   * rows listed of the tab's own kind, so closing the editors deletes no session; with nothing to
   * close it is disabled. An editor tab gets "Keep Open" while a preview, the close actions
   * and the moves. First the other side of an issue's link: an issue's tab opens its session, or
   * sends the issue to an agent while it has none; a session's tab opens its issue.
   */
  const tabMenuEntries = (tabId: string): ContextMenuEntry[] => {
    const menuTab = tabs.find((tab) => tab.tabId === tabId);
    const ids = shownTabs.map((tab) => tab.tabId).filter((id) => paneTabKind(id) === paneTabKind(tabId));
    const siblingPanes = PRESET_PANES[layout.preset].filter((id) => id !== paneOf(layout, tabId));
    const closeAction = (label: string, targets: string[]): ContextMenuEntry => ({
      label,
      run: targets.length > 0 ? () => void closeTabs(targets) : undefined,
    });
    const moveEntries: ContextMenuEntry[] =
      siblingPanes.length > 0
        ? [
            SEPARATOR,
            ...siblingPanes.map((target): ContextMenuEntry => ({
              label: `Move to ${PANE_LABELS[layout.preset][target]}`,
              run: () => {
                keepMoved(tabId);
                activate(tabId, target);
              },
            })),
          ]
        : [];
    const closeEntries: ContextMenuEntry[] = [
      closeAction("Close", [tabId]),
      closeAction(
        "Close Others",
        ids.filter((id) => id !== tabId),
      ),
      closeAction("Close All", ids),
    ];
    const kinded = menuTab && kindOf(menuTab);
    const linkEntries = (entry: ContextMenuEntry | undefined): ContextMenuEntry[] => (entry ? [entry, SEPARATOR] : []);
    if (kinded?.kind !== "terminal") {
      const tracked = kinded?.kind === "editor" ? kinded.tab.tracked : undefined;
      return kinded?.kind === "editor"
        ? [
            ...linkEntries(
              tracked === undefined
                ? undefined
                : trackedSessionEntry(linkedSessionsOf(tracked.kind, at.projectId)[tracked.number], agents, (agentId) =>
                    sendTabTrackedToAgent(tabId, agentId),
                  ),
            ),
            // VS Code's wording; a kept tab has nothing to keep.
            { label: "Keep Open", run: getEditorSnapshot(tabId).preview ? () => keepEditor(tabId) : undefined },
            SEPARATOR,
            ...closeEntries,
            ...moveEntries,
          ]
        : [...closeEntries, ...moveEntries];
    }
    const terminal = kinded.tab;
    const withSession = terminal.sessionId !== undefined ? terminal : undefined;
    // A saved command restarts anytime; an agent once started — a running one quits first and its
    // session resumes (restartTab), so it takes up what was saved meanwhile (RestartNote).
    const restartable =
      terminal.savedCommand === true || terminal.status === "running" || terminal.status === "stopped" || terminal.status === "error";
    const info = agentInfo(agents, terminal.agentId);
    // Rename and hand-over act on a session: an agent that keeps none never offers them.
    const hasSessions = info?.hasSessions === true;
    // Every other agent that starts on a prompt — the shell takes none; nothing to hand over
    // before the session is persisted.
    const handOverAgents = agents.filter((agent) => agent.takesPrompt && agent.id !== terminal.agentId);
    const handOverEntries: ContextMenuEntry[] =
      hasSessions && handOverAgents.length > 0
        ? [
            SEPARATOR,
            {
              label: "Hand over to",
              entries: withSession && handOverAgents.map((agent) => agentEntry(agent, () => void handOver(withSession.tabId, agent.id))),
            },
          ]
        : [];
    // Two entries, as the SBX Settings has two buttons: one native picker cannot offer both.
    const mountEntries: ContextMenuEntry[] =
      terminal.sandboxed === true
        ? [
            SEPARATOR,
            { label: "Mount File...", run: () => void mountPath(tabId, "file") },
            { label: "Mount Folder...", run: () => void mountPath(tabId, "folder") },
          ]
        : [];
    const linkedEntries = LINK_KINDS.flatMap((kind): ContextMenuEntry[] => {
      const number = terminal.linked?.[kind];
      return number === undefined ? [] : [{ label: LINK_FACES[kind].open, run: () => openLinked({ kind, number }) }];
    });
    const linked: ContextMenuEntry[] = linkedEntries.length > 0 ? [...linkedEntries, SEPARATOR] : [];
    const annotating = isTabAnnotating(at, tabId);
    return [
      ...linked,
      {
        label: "Restart",
        run: restartable ? () => restartTab(tabId) : undefined,
      },
      // Plain line output only (AgentInfo.clearable): an agent's TUI would not redraw what was wiped.
      ...(info?.clearable === true ? [{ label: "Clear", run: () => clearTerminalOutput(at, tabId) }] : []),
      // Where the feedback has a prompt to go to (AgentInfo.takesPrompt); a terminal never shown has
      // nothing to mark. Its tab comes forward, where the mode's bar is, which ends the mode.
      ...(info?.takesPrompt === true && !annotating
        ? [
            {
              label: "Annotate",
              run: hasTerminal(at, tabId)
                ? () => {
                    setAnnotating(at, tabId, true);
                    activate(tabId);
                  }
                : undefined,
            },
          ]
        : []),
      SEPARATOR,
      ...closeEntries,
      ...(hasSessions
        ? ([
            SEPARATOR,
            // No persisted session, nothing to rename: the host would revert the label.
            {
              label: "Rename...",
              run: withSession ? () => void askRename(withSession) : undefined,
            },
            // Unlike Close, keeps the session; without one it would only close (closeKeepingSessions).
            { label: "Archive", run: withSession ? () => archiveTab(tabId) : undefined },
            // On this machine only: a sandbox's session resumes with TET's mounts alone, so a sandboxed
            // tab has no entry, not a disabled one.
            ...(terminal.sandboxed === true
              ? []
              : [{ label: "Open in Terminal", run: withSession ? () => void openInTerminal(withSession) : undefined }]),
          ] satisfies ContextMenuEntry[])
        : []),
      ...mountEntries,
      ...handOverEntries,
      ...moveEntries,
    ];
  };

  /** A tab's row. `handle`: it leads its group, whose drag it starts; any other drags to the panes alone. */
  const tabRow = (tab: PaneTab, handle: HTMLAttributes<HTMLElement> | undefined): ReactNode => {
    const face = tabFace(tab, agents);
    const kinded = kindOf(tab);
    const mark = kinded.kind === "terminal" ? tabMarkOf(kinded.tab, waitingTabIds, finishedTabIds) : undefined;
    return (
      <div
        key={tab.tabId}
        ref={(element) => {
          if (element) {
            rowElements.current.set(tab.tabId, element);
          } else {
            rowElements.current.delete(tab.tabId);
          }
        }}
        className={[
          "list-row",
          "tab-row",
          ...(tab.tabId === activeTabId ? ["active"] : onScreen.includes(tab.tabId) ? ["on-screen"] : []),
          ...(face.inactive ? ["inactive"] : []),
        ].join(" ")}
        draggable
        {...handle}
        onDragStart={(event) => {
          event.dataTransfer.effectAllowed = "move";
          handle?.onDragStart?.(event);
          setTabDrag(event.dataTransfer, tab);
        }}
        onClick={() => activate(tab.tabId)}
        // Keeps the terminal focused across a right-click: mousedown would blur xterm's
        // textarea to <body>, leaving no typing once the menu closes.
        onMouseDown={(event) => {
          if (event.button === 2) {
            event.preventDefault();
          }
        }}
        onContextMenu={(event) => tabMenu.open(event, tab.tabId)}
        title={face.tooltip}
      >
        <TabIcon face={face} />
        <span className="list-main">{face.label}</span>
        {mark && (
          <span className="status-icon">
            <TabMark kind={mark} />
          </span>
        )}
        <IconButton title={face.closeTitle} isolated onClick={() => void closeTabs([tab.tabId])}>
          <CloseIcon />
        </IconButton>
      </div>
    );
  };

  return (
    <>
      <Section
        title="Tabs"
        count={tabs.length}
        busy={busy || editorBusy}
        actions={
          <MenuButton
            className="icon-button"
            title="New tab"
            entries={agents.map((agent) => agentEntry(agent, () => onNewTab(agent.id)))}
            menuClassName="new-tab-menu"
          >
            <PlusIcon />
          </MenuButton>
        }
      >
        <div className="filter-list">
          <FilterField placeholder="Filter tabs..." value={filter} onChange={setFilter} />
          <div className="tree" {...(reorderable ? listProps : {})}>
            {shownGroups.map(({ shown, index }) => (
              <div
                key={shown[0].tabId}
                className={["tab-group", ...(shown.length > 1 ? ["framed"] : []), ...rowClasses(index)].join(" ")}
                {...(reorderable ? targetProps(index) : {})}
              >
                <div className="tab-group-rows">
                  {shown.map((tab, position) => tabRow(tab, position === 0 ? handleProps(index) : undefined))}
                </div>
              </div>
            ))}
          </div>
        </div>
      </Section>
      {tabMenuOpen && tabMenu.render(tabMenuEntries)}
    </>
  );
});
