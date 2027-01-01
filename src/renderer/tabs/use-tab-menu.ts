import { useCallback, useEffect, type ReactNode } from "react";
import type { AgentId, AgentInfo } from "../../shared/types/agents";
import { sameTracked } from "../../shared/types/providers";
import type { ProjectRef } from "../../shared/types/project";
import { LINK_KINDS, turnMarked, type LinkKind, type LinkRef, type TabDescriptor } from "../../shared/types/terminals";
import { openContactTab, openTrackedTab, type OpenEditor } from "../editor/editor-tab";
import { contactMenu } from "../editor/contact/ContactView";
import { contactOf, currentContacts } from "../editor/contact/use-contacts";
import { changeRequestOf, trackedRefOf } from "../editor/tracked/tracked-words";
import { getEditorSnapshot, keepEditor } from "../editor/editor-views";
import { deleteTracked, renameTracked, sendTabTrackedToAgent, updateTracked } from "../editor/tracked/tracked-views";
import { trackedMenu, trackedSessionEntry } from "../editor/tracked/TrackedBar";
import { linkedSessionsOf } from "../editor/tracked/use-linked-sessions";
import type { ResolvedRef } from "../resolved-ref";
import { agentEntry } from "../ui/agent-icons";
import { grouped, useContextMenu, type ContextMenuAction, type ContextMenuEntry } from "../ui/ContextMenu";
import { askName, confirmed, refusal } from "../ui/dialog/Dialog";
import { notify } from "../ui/Notices";
import { agentInfo } from "../ui/use-agents";
import { useLatest } from "../ui/use-latest";
import { PANE_LABELS, paneOf, PRESET_PANES, type PaneId, type ProjectLayout } from "./pane-layout";
import { keepMoved, kindOf, paneTabKind, type PaneTab, type PaneTabKind } from "./pane-tab";
import { LINK_FACES } from "./tab-face";
import { clearTerminalOutput, resetMouseModes } from "./terminal-views";

/** An entry of a terminal's tab menu, or a button of its bar titled by the label. */
type TerminalAction = ContextMenuAction & { label: string };

/** Actions for a terminal's menu and its bar (`TerminalBar`), offered by both in one order: rename,
 *  what it is linked to, the terminal's own, hand over, open in a terminal, archive, close. Annotate and
 *  Restart are the bar's alone. One without `run` or `entries` is disabled for now, one left out is
 *  nothing its agent can do. */
export interface TerminalActions {
  /** Opens what the session is linked to. */
  linked: (TerminalAction & { kind: LinkKind })[];
  restart: TerminalAction;
  clear?: TerminalAction;
  rename?: TerminalAction;
  archive?: TerminalAction;
  openInTerminal?: TerminalAction;
  mount?: (TerminalAction & { kind: "file" | "folder" })[];
  handOver?: TerminalAction;
  close: TerminalAction;
}

interface TabActionsOptions {
  resolved: ResolvedRef;
  /** All of its tabs. */
  tabs: PaneTab[];
  agents: AgentInfo[];
  /** By `refKey`, as `onCloseEditors`. */
  onActivateTab: (refKey: string, tabId: string, paneId?: PaneId) => void;
  onCloseEditors: (refKey: string, tabIds: string[]) => void;
  onOpenEditor: (ref: ProjectRef, path: string, how?: OpenEditor) => string;
}

interface TabMenuOptions extends TabActionsOptions {
  /** Those "Close Others" and "Close All" act on. */
  listed: PaneTab[];
  layout: ProjectLayout;
}

/** What a tab's row menu (`useTabMenu`) and its bar do alike: `closeTabs` and `terminalActions`, stable
 *  for the memoized panes. */
export function useTabActions({ resolved, tabs, agents, onActivateTab, onCloseEditors, onOpenEditor }: TabActionsOptions) {
  const { ref: at, refKey, path: folder } = resolved;
  const activate = useCallback((tabId: string, paneId?: PaneId) => onActivateTab(refKey, tabId, paneId), [onActivateTab, refKey]);

  /** Opens what a tab's session is linked to, in the preview tab. */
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

  /** For a stable `closeTabs`, and with it `terminalActions`. */
  const tabsRef = useLatest(tabs);

  /**
   * Editor tabs close in the renderer, terminals in main. Their unsaved-edit question may keep
   * them open while the same "Close All"'s terminals go, deleting their sessions for good; a
   * session still active in its tab (`turnMarked`) or running in a terminal (`openedInTerminal`)
   * is asked about first.
   */
  const closeTabs = useCallback(
    async (tabIds: string[]) => {
      const terminals = tabsRef.current.flatMap((tab) => {
        const kinded = kindOf(tab);
        return tabIds.includes(tab.tabId) && kinded.kind === "terminal" ? [kinded.tab] : [];
      });
      const opened = terminals.filter((tab) => tab.openedInTerminal === true);
      const active = terminals.filter((tab) => tab.openedInTerminal !== true && turnMarked(tab));
      const asked = [...opened, ...active];
      if (asked.length > 0) {
        const one = asked.length === 1;
        const state = [...(active.length > 0 ? ["still active"] : []), ...(opened.length > 0 ? ["open in a terminal"] : [])].join(" or ");
        // An agent run by hand in a shell tab reports its turn too, but its session is not TET's to delete.
        const deletes = asked.some((tab) => agentInfo(agents, tab.agentId)?.hasSessions === true);
        const answer = await confirmed({
          title: one ? "Close Tab" : "Close Tabs",
          message: one ? `This session is ${state}. Close its tab?` : `${asked.length} sessions are ${state}. Close their tabs?`,
          detail: deletes
            ? `Closing the ${one ? "tab deletes the session" : "tabs deletes the sessions"}.`
            : `Closing the ${one ? "tab" : "tabs"} ends what runs in ${one ? "it" : "them"}.`,
          confirmLabel: deletes ? (one ? "Delete Session" : "Delete Sessions") : one ? "Close Tab" : "Close Tabs",
        });
        if (!answer) {
          return;
        }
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
    [at, refKey, agents, onCloseEditors, tabsRef],
  );

  const restartTab = useCallback(
    (tabId: string) => {
      // The menu closing under the pointer sends a mouse move; a process already quitting echoes it as text.
      resetMouseModes(at, tabId);
      void window.tet.tabs.restart(at, tabId);
    },
    [at],
  );

  /** Keeps the session, to the Archive lane. */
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

  /** The picked path is mounted like a dropped one (handPaths says the mount or its refusal as a
   *  notice); nothing is typed into the tab. */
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

  /** No question is up to show a refusal, so it is a notice. */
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

  const askRename = useCallback(
    async (tab: TabDescriptor) => {
      await askName({
        title: "Rename Session",
        current: tab.title,
        confirmLabel: "Rename",
        submit: async (name) => refusal(await window.tet.tabs.rename(at, tab.tabId, name)),
      });
    },
    [at],
  );

  const terminalActions = useCallback(
    (terminal: TabDescriptor): TerminalActions => {
      const { tabId } = terminal;
      const withSession = terminal.sessionId !== undefined ? terminal : undefined;
      // A saved command restarts anytime; an agent once started: a running one quits first and its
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
        // Each kind of path has its own native picker.
        ...(terminal.sandboxed === true && {
          mount: [
            { kind: "file", label: "Mount File...", run: () => void mountPath(tabId, "file") },
            { kind: "folder", label: "Mount Folder...", run: () => void mountPath(tabId, "folder") },
          ],
        }),
        // These act on a session: an agent that keeps none never offers them.
        ...(info?.hasSessions === true && {
          // No persisted session, nothing to rename: the host would revert the label.
          rename: { label: "Rename...", run: withSession && (() => void askRename(withSession)) },
          // Unlike Close, keeps the session; without one it would only close (closeKeepingSessions).
          archive: { label: "Archive", run: withSession && (() => archiveTab(tabId)) },
          // A sandbox's session resumes with TET's mounts alone.
          ...(terminal.sandboxed !== true && {
            openInTerminal: { label: "Open in Terminal", run: withSession && (() => void openInTerminal(withSession)) },
          }),
          ...(handOverAgents.length > 0 && {
            handOver: {
              label: "Hand Over To",
              entries: withSession && handOverAgents.map((agent) => agentEntry(agent, () => void handOver(tabId, agent.id))),
            },
          }),
        }),
        close: { label: info?.hasSessions === true ? "Close and Delete" : "Close", run: () => void closeTabs([tabId]) },
      };
    },
    [at, agents, openLinked, restartTab, archiveTab, askRename, handOver, closeTabs, mountPath, openInTerminal],
  );

  return { activate, closeTabs, terminalActions };
}

/**
 * The context menu of a tab's row: `open` from `onContextMenu` with the tab's id, `render` where the menu
 * goes, `closeTabs` as its close entries close. A view opening it on an issue's or change request's tab
 * watches their sessions (`useWatchedSessions`).
 */
export function useTabMenu({ listed, layout, ...options }: TabMenuOptions) {
  const { resolved, tabs, agents } = options;
  const { ref: at } = resolved;
  const { activate, closeTabs, terminalActions } = useTabActions(options);
  const tabMenu = useContextMenu<string>();
  const closeTabMenu = tabMenu.close;

  // The menu's tab closed under it (`tet-ctl`): its close entries, counted without that tab, would close
  // the whole group.
  const tabMenuOpen = tabMenu.target !== undefined && tabs.some((tab) => tab.tabId === tabMenu.target);
  useEffect(() => {
    if (tabMenu.target !== undefined && !tabMenuOpen) {
      closeTabMenu();
    }
  }, [tabMenu.target, tabMenuOpen, closeTabMenu]);

  /**
   * A close acts on the `listed` tabs of the tab's own kind, so closing the editors deletes no session;
   * with nothing to close it is disabled. First the other side of an issue's link: an issue's tab opens
   * its session, or sends the issue to an agent while it has none; a session's tab opens its issue.
   */
  const tabMenuEntries = (tabId: string): ContextMenuEntry[] => {
    const menuTab = tabs.find((tab) => tab.tabId === tabId);
    const ids = listed.map((tab) => tab.tabId).filter((id) => paneTabKind(id) === paneTabKind(tabId));
    const siblingPanes = PRESET_PANES[layout.preset].filter((id) => id !== paneOf(layout, tabId));
    const closeAction = (label: string, targets: string[]): ContextMenuEntry => ({
      label,
      run: targets.length > 0 ? () => void closeTabs(targets) : undefined,
    });
    const moveEntries = siblingPanes.map((target): ContextMenuEntry => ({
      label: `Move to ${PANE_LABELS[layout.preset][target]}`,
      run: () => {
        keepMoved(tabId);
        activate(tabId, target);
      },
    }));
    const kinded = menuTab && kindOf(menuTab);
    const closeEntries: ContextMenuEntry[] = [
      closeAction(kinded?.kind === "terminal" ? terminalActions(kinded.tab).close.label : "Close", [tabId]),
      closeAction(
        "Close Others",
        ids.filter((id) => id !== tabId),
      ),
      closeAction("Close All", ids),
    ];
    if (kinded?.kind !== "terminal") {
      if (kinded?.kind !== "editor") {
        return grouped(moveEntries, closeEntries);
      }
      const { tracked, contact } = kinded.tab;
      const { trackedDetail, preview } = getEditorSnapshot(tabId);
      const entries: ContextMenuEntry[] = [];
      if (tracked) {
        const session = trackedSessionEntry(linkedSessionsOf(tracked.kind, at.projectId)[tracked.number], agents, (agentId) =>
          sendTabTrackedToAgent(tabId, agentId),
        );
        if (trackedDetail && sameTracked(tracked, trackedRefOf(trackedDetail))) {
          entries.push(
            ...trackedMenu(at.projectId, trackedDetail, changeRequestOf(trackedDetail)?.kind, session, {
              update: (change) => updateTracked(tabId, change, tracked),
              rename: (title) => renameTracked(tabId, tracked, title),
              deleteTracked: () => deleteTracked(tabId, tracked),
            }),
          );
        } else {
          entries.push(session);
        }
      } else if (contact !== undefined) {
        const found = contactOf(currentContacts(), contact);
        if (found) {
          entries.push(...contactMenu(at, found, agents));
        }
      }
      const keepEntry = { label: "Keep Open", run: preview ? () => keepEditor(tabId) : undefined };
      return grouped(entries, [keepEntry], moveEntries, closeEntries);
    }
    const { linked, clear, rename, archive, handOver: handOverTo, openInTerminal: external, mount } = terminalActions(kinded.tab);
    return grouped(
      rename ? [rename] : [],
      linked,
      [...(clear ? [clear] : []), ...(mount ?? [])],
      [...(handOverTo ? [handOverTo] : []), ...(external ? [external] : []), ...(archive ? [archive] : [])],
      moveEntries,
      closeEntries,
    );
  };

  const render = (): ReactNode => tabMenuOpen && tabMenu.render(tabMenuEntries);
  return { open: tabMenu.open, render, closeTabs };
}
