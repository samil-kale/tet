import { useCallback, useEffect, type ReactNode } from "react";
import type { AgentId, AgentInfo } from "../../shared/types/agents";
import type { ProjectRef } from "../../shared/types/project";
import { LINK_KINDS, turnMarked, type LinkKind, type LinkRef, type TabDescriptor } from "../../shared/types/terminals";
import { openContactTab, openTrackedTab, type OpenEditor } from "../editor/editor-tab";
import { getEditorSnapshot, keepEditor } from "../editor/editor-views";
import { sendTabTrackedToAgent } from "../editor/tracked/tracked-views";
import { trackedSessionEntry } from "../editor/tracked/TrackedBar";
import { linkedSessionsOf } from "../editor/tracked/use-linked-sessions";
import type { ResolvedRef } from "../resolved-ref";
import { agentEntry } from "../ui/agent-icons";
import { SEPARATOR, useContextMenu, type ContextMenuAction, type ContextMenuEntry } from "../ui/ContextMenu";
import { askName, confirmed, refusal } from "../ui/Dialog";
import { notify } from "../ui/Notices";
import { agentInfo } from "../ui/use-agents";
import { useLatest } from "../ui/use-latest";
import { PANE_LABELS, paneOf, PRESET_PANES, type PaneId, type ProjectLayout } from "./pane-layout";
import { keepMoved, kindOf, paneTabKind, type PaneTab, type PaneTabKind } from "./pane-tab";
import { LINK_FACES } from "./tab-face";
import { clearTerminalOutput, hasTerminal, isTabAnnotating, resetMouseModes, setAnnotating } from "./terminal-views";

/** What VS Code's own tab rename accepts. */
export const MAX_TITLE_LENGTH = 50;

/** An action of a terminal's tab: an entry of its menu, or a button of its bar titled by the label. */
type TerminalAction = ContextMenuAction & { label: string };

/** What a terminal's menu and its bar (`TerminalBar`) both offer. One without `run` or `entries` is
 *  disabled for now, one left out is nothing its agent can do. */
export interface TerminalActions {
  /** Opens what the session is linked to. */
  linked: (TerminalAction & { kind: LinkKind })[];
  restart: TerminalAction;
  clear?: TerminalAction;
  rename?: TerminalAction;
  archive?: TerminalAction;
  handOver?: TerminalAction;
  close: TerminalAction;
}

interface TabMenuOptions {
  /** The repository or worktree the tabs are of. */
  resolved: ResolvedRef;
  /** All of its tabs. */
  tabs: PaneTab[];
  /** Those "Close Others" and "Close All" act on. */
  listed: PaneTab[];
  layout: ProjectLayout;
  agents: AgentInfo[];
  /** By `refKey`, as `onCloseEditors`. */
  onActivateTab: (refKey: string, tabId: string, paneId?: PaneId) => void;
  onCloseEditors: (refKey: string, tabIds: string[]) => void;
  onOpenEditor: (ref: ProjectRef, path: string, how?: OpenEditor) => string;
}

/**
 * A tab's context menu, the same on its row and on its bar: `open` from `onContextMenu`
 * with the tab's id, `render` where the menu goes, `closeTabs` as its close entries close,
 * `terminalActions` those of its actions a terminal's bar offers too, stable for the memoized panes. A view
 * opening it on an issue's or change request's tab watches their sessions (`useWatchedSessions`).
 */
export function useTabMenu({ resolved, tabs, listed, layout, agents, onActivateTab, onCloseEditors, onOpenEditor }: TabMenuOptions) {
  const { ref: at, refKey, path: folder } = resolved;
  const tabMenu = useContextMenu<string>();
  const closeTabMenu = tabMenu.close;
  const activate = useCallback((tabId: string, paneId?: PaneId) => onActivateTab(refKey, tabId, paneId), [onActivateTab, refKey]);

  /** A tab's "Open Issue", "Open Pull/Merge Request" or "Open Contact": what its session is linked to,
   *  in the preview tab. */
  const openLinked = useCallback(
    ({ kind, number }: LinkRef): void => {
      if (kind === "contact") {
        openContactTab(onOpenEditor, at, number);
      } else {
        openTrackedTab(onOpenEditor, at, { kind, number });
      }
    },
    [at, onOpenEditor],
  );

  /** A ref so `closeTabs`, and with it `terminalActions`, stays stable. */
  const tabsRef = useLatest(tabs);

  /**
   * Editor tabs close in the renderer, terminals in main. Their unsaved-edit question may keep them
   * open while the same "Close All"'s terminals go — deleting their sessions for good, a session
   * still running in a terminal (`openedInTerminal`) asked about first.
   */
  const closeTabs = useCallback(
    async (tabIds: string[]) => {
      const opened = tabsRef.current.filter((tab) => {
        const kinded = kindOf(tab);
        return tabIds.includes(tab.tabId) && kinded.kind === "terminal" && kinded.tab.openedInTerminal === true;
      }).length;
      if (
        opened > 0 &&
        !(await confirmed({
          title: "Close Tab",
          message:
            opened === 1
              ? "This session is open in a terminal. Close its tab?"
              : `${opened} sessions are open in a terminal. Close their tabs?`,
          detail: "Closing the tab deletes the session.",
          confirmLabel: opened === 1 ? "Delete Session" : "Delete Sessions",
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
    [at, refKey, onCloseEditors, tabsRef],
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
      const title = `Mount a ${kind === "file" ? "File" : "Folder"} into the Sandbox`;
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
        title: "Rename Session",
        current: tab.title,
        confirmLabel: "Rename",
        maxLength: MAX_TITLE_LENGTH,
        submit: async (name) => refusal(await window.tet.tabs.rename(at, tab.tabId, name)),
      });
    },
    [at],
  );

  const terminalActions = useCallback(
    (terminal: TabDescriptor): TerminalActions => {
      const { tabId } = terminal;
      const withSession = terminal.sessionId !== undefined ? terminal : undefined;
      // A saved command restarts anytime; an agent once started — a running one quits first and its
      // session resumes (restartTab), so it takes up what was saved meanwhile (RestartNote).
      const restartable =
        terminal.savedCommand === true || terminal.status === "running" || terminal.status === "stopped" || terminal.status === "error";
      const info = agentInfo(agents, terminal.agentId);
      // Every other agent that starts on a prompt — the shell takes none; nothing to hand over
      // before the session is persisted.
      const handOverAgents = agents.filter((agent) => agent.takesPrompt && agent.id !== terminal.agentId);
      return {
        linked: LINK_KINDS.flatMap((kind) => {
          const number = terminal.linked?.[kind];
          return number === undefined ? [] : [{ kind, label: LINK_FACES[kind].open, run: () => openLinked({ kind, number }) }];
        }),
        restart: { label: "Restart", run: restartable ? () => restartTab(tabId) : undefined },
        // Plain line output only (AgentInfo.clearable): an agent's TUI would not redraw what was wiped.
        ...(info?.clearable === true && { clear: { label: "Clear", run: () => clearTerminalOutput(at, tabId) } }),
        // These act on a session: an agent that keeps none never offers them.
        ...(info?.hasSessions === true && {
          // No persisted session, nothing to rename: the host would revert the label.
          rename: { label: "Rename...", run: withSession && (() => void askRename(withSession)) },
          // Unlike Close, keeps the session; without one it would only close (closeKeepingSessions).
          archive: { label: "Archive", run: withSession && (() => archiveTab(tabId)) },
          ...(handOverAgents.length > 0 && {
            handOver: {
              label: "Hand Over To",
              entries: withSession && handOverAgents.map((agent) => agentEntry(agent, () => void handOver(tabId, agent.id))),
            },
          }),
        }),
        close: { label: "Close", run: () => void closeTabs([tabId]) },
      };
    },
    [at, agents, openLinked, restartTab, archiveTab, askRename, handOver, closeTabs],
  );

  /**
   * Restart, Clear for the shell, the close actions, rename and archive and hand-over for an agent
   * with sessions, the mounts for a sandboxed tab, and the moves to the other panes. A close acts on the
   * `listed` tabs of the tab's own kind, so closing the editors deletes no session; with nothing to
   * close it is disabled. An editor tab gets "Keep Open" while a preview, the close actions
   * and the moves. First the other side of an issue's link: an issue's tab opens its session, or
   * sends the issue to an agent while it has none; a session's tab opens its issue.
   */
  const tabMenuEntries = (tabId: string): ContextMenuEntry[] => {
    const menuTab = tabs.find((tab) => tab.tabId === tabId);
    const ids = listed.map((tab) => tab.tabId).filter((id) => paneTabKind(id) === paneTabKind(tabId));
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
    const info = agentInfo(agents, terminal.agentId);
    const { linked, restart, clear, rename, archive, handOver: handOverTo } = terminalActions(terminal);
    // Two entries, as the SBX Settings has two buttons: one native picker cannot offer both.
    const mountEntries: ContextMenuEntry[] =
      terminal.sandboxed === true
        ? [
            SEPARATOR,
            { label: "Mount File...", run: () => void mountPath(tabId, "file") },
            { label: "Mount Folder...", run: () => void mountPath(tabId, "folder") },
          ]
        : [];
    const annotating = isTabAnnotating(at, tabId);
    return [
      ...(linked.length > 0 ? [...linked, SEPARATOR as ContextMenuEntry] : []),
      restart,
      ...(clear ? [clear] : []),
      // Where the feedback has a prompt to go to (AgentInfo.takesPrompt); a terminal never shown has
      // nothing to mark. Its tab comes forward, where the mode's island is, which ends the mode.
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
      ...(rename && archive
        ? ([
            SEPARATOR,
            rename,
            archive,
            // On this machine only: a sandbox's session resumes with TET's mounts alone, so a sandboxed
            // tab has no entry, not a disabled one.
            ...(terminal.sandboxed === true
              ? []
              : [{ label: "Open in Terminal", run: withSession ? () => void openInTerminal(withSession) : undefined }]),
          ] satisfies ContextMenuEntry[])
        : []),
      ...mountEntries,
      ...(handOverTo ? ([SEPARATOR, handOverTo] satisfies ContextMenuEntry[]) : []),
      ...moveEntries,
    ];
  };

  const render = (): ReactNode => tabMenuOpen && tabMenu.render(tabMenuEntries);
  return { open: tabMenu.open, close: closeTabMenu, render, closeTabs, terminalActions };
}
