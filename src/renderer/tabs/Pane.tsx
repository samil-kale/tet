import { memo, useCallback, useEffect, useRef } from "react";
import type { AgentId, AgentInfo } from "../../shared/types/agents";
import type { ProjectRef } from "../../shared/types/project";
import { LINK_KINDS, turnMarked, type LinkKind, type LinkRef, type TabDescriptor } from "../../shared/types/terminals";
import type { TrackedRef } from "../../shared/types/providers";
import { ARCHIVED_TAB_DRAG_TYPE, PANE_LABELS, PRESET_PANES, SESSION_TAB_DRAG_TYPE, TAB_DRAG_TYPE, TRACKED_DRAG_TYPE } from "./pane-layout";
import type { PaneId, SplitPreset } from "./pane-layout";
import { AgentIcon, agentEntry } from "../ui/agent-icons";
import { agentInfo, agentName } from "../ui/use-agents";
import { BAR_MENU_DROP, BAR_MENU_EDGE, SEPARATOR, useAnchoredMenu, useContextMenu, type ContextMenuEntry } from "../ui/ContextMenu";
import { askName, confirmed, refusal } from "../ui/Dialog";
import { notify } from "../ui/Notices";
import { TerminalHost } from "./TerminalHost";
import { clearTerminalOutput, hasTerminal, isTabAnnotating, resetMouseModes, setAnnotating } from "./terminal-views";
import { editorLabel, kindOf, paneTabKind, terminalLabel, type PaneTab, type PaneTabKind } from "./pane-tab";
import { EditorHost, useEditorBusy, useEditorPreview, useTrackedLabel } from "../editor/EditorHost";
import { getEditorSnapshot, keepEditor } from "../editor/editor-views";
import { sendTabTrackedToAgent } from "../editor/tracked/tracked-views";
import { trackedSessionEntry } from "../editor/tracked/TrackedBar";
import { linkedSessionsOf, useWatchedSessions } from "../editor/tracked/use-linked-sessions";
import { IconButton } from "../ui/IconButton";
import { ChangeRequestIcon, ContactsIcon, CloseIcon, FilesIcon, IssuesIcon, PlusIcon, ShieldIcon, type IconProps } from "../ui/icons";
import { contactLabel, useContacts, useShownBy } from "../editor/contact/use-contacts";
import { TabMark } from "../ui/TabMark";
import { ProgressBar } from "../ui/ProgressBar";
import { useDragReorder } from "../ui/drag-reorder";
import { tabMarkOf } from "./tab-marks";

/** What VS Code's own tab rename accepts. */
export const MAX_TITLE_LENGTH = 50;

/** Local ISO 8601 date/time to the second, space instead of "T". */
function formatIso(ms: number): string {
  const date = new Date(ms);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    ` ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  );
}

interface PaneProps {
  at: ProjectRef;
  /** The repository's or worktree's folder, where the mount pickers open. */
  folder: string;
  paneId: PaneId;
  /** The preset, for this pane's "move to" siblings. */
  preset: SplitPreset;
  /** This pane's tabs in the strip's order (`inOrder`). */
  tabs: PaneTab[];
  activeTabId: string | null;
  agents: AgentInfo[];
  visible: boolean;
  /** Where keyboard focus goes on showing this repository or worktree, or on changing the active
   *  tab; not drawn. */
  focused: boolean;
  /** Shows a tab; in another pane, moves it there. */
  onActivate: (tabId: string, paneId: PaneId) => void;
  onFocus: (paneId: PaneId) => void;
  /** Editor tabs are renderer-only, unknown to `tabs.close`. */
  onCloseEditors: (tabIds: string[]) => void;
  finishedTabIds: string[];
  waitingTabIds: string[];
  /** One of this pane's tabs starting, or — only on pane "a" — a strip-wide reason. */
  busy: boolean;
  /**
   * Pixels: one of the two for a sash-sized pane, neither for the filling one. Numbers, not a
   * style object, so the memo sees an unchanged size as the same prop.
   */
  width?: number;
  height?: number;
  /** Whether the drop would land here — `TabArea` decides. */
  dragOver: boolean;
  onDragStart: (paneId: PaneId) => void;
  onDragOverChange: (paneId: PaneId, position: DragPosition | null) => void;
  /** A tab moved to a pane — dropped, or by "Move to": on the strip with the tab it goes before
   *  (`before`, undefined for the end), anywhere else without (`TabArea` places it). */
  onMoveTab: (paneId: PaneId, tabId: string, strip?: { before: string | undefined }) => void;
  /** An archived tab's row dropped on a pane: reopened there (`TabArea`). */
  onDropArchived: (paneId: PaneId, tabId: string) => void;
  /** An issue's or change request's row dropped on a pane: its tab opened there (`TabArea`). */
  onDropTracked: (paneId: PaneId, tracked: TrackedRef) => void;
  /** The issue, change request or contact a tab's session is linked to, opened (`TabArea`). */
  onOpenLinked: (link: LinkRef) => void;
}

/** What an editor tab on an issue, change request or contact shows as its icon, and a linked tab's menu
 *  offers to open it as. */
const LINK_FACES: Record<LinkKind, { Icon: (props: IconProps) => React.ReactNode; open: string }> = {
  issue: { Icon: IssuesIcon, open: "Open Issue" },
  "change-request": { Icon: ChangeRequestIcon, open: "Open Pull/Merge Request" },
  contact: { Icon: ContactsIcon, open: "Open Contact" },
};

/** A drag's pointer over a pane. `noZone`: it frames the pane alone, whatever snap zone lies under
 *  it: a tab over the tab strip, and what a terminal takes. */
export interface DragPosition {
  x: number;
  y: number;
  noZone: boolean;
}

/** What the strip draws of one tab (faceOf). */
interface TabFace {
  label: React.ReactNode;
  tooltip: string;
  icon: React.ReactNode;
  /** Runs in an sbx sandbox: the shield badge. */
  sandboxed: boolean;
  /** A stopped terminal, drawn dimmed. */
  inactive: boolean;
  closeTitle: string;
}

/** An editor tab's label, in italics while it is the preview — the editor's own state. */
const EditorTabLabel = memo(function EditorTabLabel({ tabId, label }: { tabId: string; label: string }) {
  const preview = useEditorPreview(tabId);
  const tracked = useTrackedLabel(tabId);
  return <span className={`tab-label${preview ? " preview" : ""}`}>{tracked ?? label}</span>;
});

/** A contact's tab label: the name it is shown by as the contacts now read, in italics while it is the
 *  preview. */
const ContactTabLabel = memo(function ContactTabLabel({ tabId, contactId }: { tabId: string; contactId: number }) {
  const preview = useEditorPreview(tabId);
  useContacts();
  useShownBy();
  return <span className={`tab-label${preview ? " preview" : ""}`}>{contactLabel(contactId)}</span>;
});

export const Pane = memo(function Pane({
  at,
  folder,
  paneId,
  preset,
  tabs,
  activeTabId,
  agents,
  visible,
  focused,
  width,
  height,
  onActivate,
  onFocus,
  onCloseEditors,
  finishedTabIds,
  waitingTabIds,
  busy,
  dragOver,
  onDragStart,
  onDragOverChange,
  onMoveTab,
  onDropArchived,
  onDropTracked,
  onOpenLinked,
}: PaneProps) {
  const newTab = useRef<HTMLDivElement>(null);
  // Read by a tab's menu alone, when it opens.
  useWatchedSessions("issue", at.projectId);
  useWatchedSessions("change-request", at.projectId);
  // A pixel into the plus's box (`.new-tab`), in the gap left of its button.
  const plusMenu = useAnchoredMenu(
    (rect) => ({
      x: (newTab.current?.getBoundingClientRect().left ?? rect.left) + 1,
      y: rect.bottom + BAR_MENU_DROP,
      edgeGap: BAR_MENU_EDGE,
    }),
    true,
  );
  const tabMenu = useContextMenu<string>();
  const closeTabMenu = tabMenu.close;
  const strip = useRef<HTMLDivElement>(null);
  const tabElements = useRef(new Map<string, HTMLDivElement>());
  const focusHere = useCallback(() => onFocus(paneId), [onFocus, paneId]);
  // The tab's own drag: the same type the panes and snap zones take, so the one drag reorders,
  // moves and snaps. A drop on the strip is taken here, the pane's own handler leaving it be; one
  // where the tab stands already only shows it.
  const tabDrag = useDragReorder({
    dragType: TAB_DRAG_TYPE,
    count: tabs.length,
    payloadOf: (index) => tabs[index].tabId,
    indexOf: (tabId) => tabs.findIndex((tab) => tab.tabId === tabId),
    onMove: (from, to) => onMoveTab(paneId, tabs[from].tabId, to === from || to === from + 1 ? undefined : { before: tabs[to]?.tabId }),
    onTake: (tabId, to) => onMoveTab(paneId, tabId, { before: tabs[to]?.tabId }),
    halves: true,
  });

  // The wheel scrolls the strip horizontally. By hand: preventDefault needs a non-passive listener.
  useEffect(() => {
    const element = strip.current;
    if (!element) {
      return;
    }
    const onWheel = (event: WheelEvent): void => {
      // Scrolling moves the menu's tab out from under it.
      closeTabMenu();
      if (event.deltaY !== 0) {
        event.preventDefault();
        element.scrollLeft += event.deltaY;
      }
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [closeTabMenu]);

  // A new or newly activated tab can land past the strip's visible width.
  useEffect(() => {
    if (!activeTabId) {
      return;
    }
    tabElements.current.get(activeTabId)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeTabId]);

  const editorBusy = useEditorBusy(at, tabs);
  const createTab = useCallback(
    async (agentId: AgentId) => {
      const descriptor = await window.tet.tabs.create(at, agentId);
      // Behind the pane's last tab, beside the plus that opened it.
      onMoveTab(paneId, descriptor.tabId, { before: undefined });
    },
    [at, paneId, onMoveTab],
  );

  /**
   * Editor tabs close in the renderer, terminals in main. Their unsaved-edit question may keep them
   * open while the same "Close All"'s terminals go — deleting their sessions for good, a session
   * still running in a terminal (`openedInTerminal`) asked about first.
   */
  const closeTabs = useCallback(
    async (tabIds: string[]) => {
      const opened = tabs.filter((tab) => {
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
        onCloseEditors(byKind.editor);
      }
      if (byKind.terminal.length > 0) {
        void window.tet.tabs.close(at, byKind.terminal);
      }
    },
    [at, onCloseEditors, tabs],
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
        onActivate(result.tab.tabId, paneId);
      } else {
        notify("error", result.error);
      }
    },
    [at, paneId, onActivate],
  );

  // The menu's tab closed or moved away under it (`tet-ctl`, another pane): its close entries,
  // counted from that tab's index, would close the whole pane. Not drawn until the effect closes it.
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
   * What the strip draws of a tab, by its kind. A terminal's icon gives way to its mark, ranked
   * error/missing > waiting > working > finished ("Turns and tab marks" in AGENTS.md); the sandbox's
   * badge goes over the mark too, as where a tab runs outlasts its turn.
   */
  const faceOf = (tab: PaneTab): TabFace => {
    const kinded = kindOf(tab);
    switch (kinded.kind) {
      case "editor": {
        const { path, commit, tracked, contact } = kinded.tab;
        const linkKind = contact !== undefined ? "contact" : tracked?.kind;
        const LinkIcon = linkKind && LINK_FACES[linkKind].Icon;
        return {
          label:
            contact !== undefined ? (
              <ContactTabLabel tabId={tab.tabId} contactId={contact} />
            ) : (
              <EditorTabLabel tabId={tab.tabId} label={editorLabel(kinded.tab)} />
            ),
          tooltip: contact !== undefined ? contactLabel(contact) : path + (commit ? ` (${commit.sha.slice(0, 7)})` : ""),
          icon: LinkIcon ? <LinkIcon className="line-icon" /> : <FilesIcon className="line-icon" />,
          sandboxed: false,
          inactive: false,
          closeTitle: "Close file",
        };
      }
      case "terminal": {
        const terminal = kinded.tab;
        const mark = tabMarkOf(terminal, waitingTabIds, finishedTabIds);
        const name = agentName(agents, terminal.agentId);
        const tooltip =
          terminal.status === "missing"
            ? [`${name} was not found — install it and reopen the project`]
            : [`${name}${terminal.title ? `: ${terminal.title}` : ""}`];
        if (terminal.createdAt) {
          tooltip.push(`Created: ${formatIso(terminal.createdAt)}`);
        }
        if (terminal.updatedAt) {
          tooltip.push(`Updated: ${formatIso(terminal.updatedAt)}`);
        }
        return {
          // The session title; a session-less agent's name.
          label: <span className="tab-label">{terminalLabel(terminal, agents)}</span>,
          tooltip: tooltip.join("\n"),
          icon: mark ? <TabMark kind={mark} className="line-icon" /> : <AgentIcon agentId={terminal.agentId} className="line-icon" />,
          sandboxed: terminal.sandboxed === true,
          inactive: terminal.status === "stopped",
          closeTitle: "Close tab",
        };
      }
    }
  };

  const siblingPanes = PRESET_PANES[preset].filter((id) => id !== paneId);

  /**
   * Restart, Clear for the shell, the close actions, rename and archive and hand-over for an agent
   * with sessions, the mounts for a sandboxed tab, and the moves to sibling panes. A close with
   * nothing to close is disabled. An editor tab gets "Keep Open" while a preview, the close actions
   * and the moves. First the other side of an issue's link: an issue's tab opens its session, or
   * sends the issue to an agent while it has none; a session's tab opens its issue.
   */
  const tabMenuEntries = (tabId: string): ContextMenuEntry[] => {
    const ids = tabs.map((tab) => tab.tabId);
    const menuTab = tabs.find((tab) => tab.tabId === tabId);
    const closeAction = (label: string, targets: string[]): ContextMenuEntry => ({
      label,
      run: targets.length > 0 ? () => void closeTabs(targets) : undefined,
    });
    const moveEntries: ContextMenuEntry[] =
      siblingPanes.length > 0
        ? [
            SEPARATOR,
            ...siblingPanes.map((target): ContextMenuEntry => ({
              label: `Move to ${PANE_LABELS[preset][target]}`,
              run: () => onMoveTab(target, tabId),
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
    const openLinked = LINK_KINDS.flatMap((kind): ContextMenuEntry[] => {
      const number = terminal.linked?.[kind];
      return number === undefined ? [] : [{ label: LINK_FACES[kind].open, run: () => onOpenLinked({ kind, number }) }];
    });
    const linked: ContextMenuEntry[] = openLinked.length > 0 ? [...openLinked, SEPARATOR] : [];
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
                    onActivate(tabId, paneId);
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

  // Built only while the menu is open: a pane re-renders on every tab push, and icons are elements.
  const newTabEntries = (): ContextMenuEntry[] => agents.map((agent) => agentEntry(agent, () => void createTab(agent.id)));

  return (
    <div
      className={`pane${width === undefined && height === undefined ? " fill" : ""}${focused ? " focused" : ""}${dragOver ? " drag-over" : ""}`}
      style={width !== undefined ? { width } : height !== undefined ? { height } : undefined}
      // Capture: xterm's mousedown calls stopPropagation() once a TUI turns on mouse tracking.
      onMouseDownCapture={focusHere}
      onDragOver={(event) => {
        if (![TAB_DRAG_TYPE, ARCHIVED_TAB_DRAG_TYPE, TRACKED_DRAG_TYPE].some((type) => event.dataTransfer.types.includes(type))) {
          // A terminal prevents what it takes (terminal-views.ts), before this runs.
          const taken = event.defaultPrevented && (event.target as Element).closest(".terminal-host") !== null;
          onDragOverChange(paneId, taken ? { x: event.clientX, y: event.clientY, noZone: true } : null);
          return;
        }
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        onDragOverChange(paneId, {
          x: event.clientX,
          y: event.clientY,
          noZone: (event.target as Element).closest(".tab-strip") !== null,
        });
      }}
      onDragLeave={(event) => {
        // Also fires for children; only leaving the pane itself counts.
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          onDragOverChange(paneId, null);
        }
      }}
      onDrop={(event) => {
        if (event.dataTransfer.types.includes(ARCHIVED_TAB_DRAG_TYPE)) {
          event.preventDefault();
          onDropArchived(paneId, event.dataTransfer.getData(ARCHIVED_TAB_DRAG_TYPE));
          return;
        }
        if (event.dataTransfer.types.includes(TRACKED_DRAG_TYPE)) {
          event.preventDefault();
          // The section's own drag (`TRACKED_DRAG_TYPE`).
          onDropTracked(paneId, JSON.parse(event.dataTransfer.getData(TRACKED_DRAG_TYPE)) as TrackedRef);
          return;
        }
        if (!event.dataTransfer.types.includes(TAB_DRAG_TYPE)) {
          onDragOverChange(paneId, null);
          // A terminal took it and has the focus now (terminal-views.ts); its pane follows, as on a click.
          if ((event.target as Element).closest(".terminal-host") !== null) {
            focusHere();
          }
          return;
        }
        // The strip took it (`tabDrag`).
        if (event.defaultPrevented) {
          return;
        }
        event.preventDefault();
        const dragged = event.dataTransfer.getData(TAB_DRAG_TYPE);
        if (dragged) {
          onMoveTab(paneId, dragged);
        } else {
          onDragOverChange(paneId, null);
        }
      }}
    >
      {/* The strip's free space is the end of its tabs. */}
      <div className="tab-strip" {...tabDrag.listProps}>
        <div className="tabs" ref={strip}>
          {tabs.map((tab, index) => {
            const face = faceOf(tab);
            const drag = tabDrag.rowProps(index);
            return (
              <div
                key={tab.tabId}
                ref={(element) => {
                  if (element) {
                    tabElements.current.set(tab.tabId, element);
                  } else {
                    tabElements.current.delete(tab.tabId);
                  }
                }}
                className={[
                  "tab",
                  ...(tab.tabId === activeTabId ? ["active"] : []),
                  ...(face.inactive ? ["inactive"] : []),
                  ...tabDrag.rowClasses(index),
                ].join(" ")}
                // Always: even the only pane has the snap zones to drop on.
                {...drag}
                onDragStart={(event) => {
                  drag.onDragStart?.(event);
                  // Only a session to keep or link: archiving any other tab would close it (closeKeepingSessions).
                  const kinded = kindOf(tab);
                  if (kinded.kind === "terminal" && kinded.tab.sessionId !== undefined) {
                    event.dataTransfer.setData(SESSION_TAB_DRAG_TYPE, tab.tabId);
                  }
                  onDragStart(paneId);
                }}
                onClick={() => onActivate(tab.tabId, paneId)}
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
                <span className="tab-icon-box">
                  {face.icon}
                  {face.sandboxed && (
                    <>
                      <ShieldIcon className="tab-badge-ring" />
                      <ShieldIcon className="tab-badge" />
                    </>
                  )}
                </span>
                {face.label}
                <IconButton title={face.closeTitle} isolated onClick={() => void closeTabs([tab.tabId])}>
                  <CloseIcon />
                </IconButton>
              </div>
            );
          })}
        </div>
        {/* This pane's one progress bar: a tab starting, an editor tab busy, or in
            pane "a" the bootstrap session listing. */}
        {(busy || editorBusy) && <ProgressBar />}
        <div ref={newTab} className="new-tab">
          <button className="icon-button" title="New tab" onMouseDown={plusMenu.open}>
            <PlusIcon />
          </button>
        </div>
      </div>

      <div className="pane-body">
        {tabs.map((tab) => {
          const kinded = kindOf(tab);
          const active = tab.tabId === activeTabId;
          switch (kinded.kind) {
            case "editor":
              return <EditorHost key={tab.tabId} at={at} tabId={tab.tabId} active={active} visible={visible} focused={focused} />;
            case "terminal":
              return (
                <TerminalHost
                  key={tab.tabId}
                  at={at}
                  tabId={tab.tabId}
                  shiftEnter={agentInfo(agents, kinded.tab.agentId)?.shiftEnter}
                  labelsDrops={agentInfo(agents, kinded.tab.agentId)?.labelsDrops === true}
                  waiting={kinded.tab.waitingAt !== undefined}
                  active={active}
                  visible={visible}
                  focused={focused}
                />
              );
          }
        })}
        {tabs.length === 0 && <div className="placeholder">No tabs open.</div>}
      </div>

      {tabMenuOpen && tabMenu.render(tabMenuEntries)}
      {plusMenu.render(newTabEntries, "new-tab-menu")}
    </div>
  );
});
