import { getAgent } from "../agents";
import type { HookEvent } from "../../shared/ctl";
import type { AgentId } from "../../shared/types/agents";
import type { NoticeMark } from "../../shared/types/app";
import type { NotificationSettings } from "../../shared/types/settings";
import type { ProgramStatus } from "./program-status";
import { answer, ask, endTurnQuietly, HOOK_ASKER, PROGRAM_ASKER, type TabState } from "./tab-state";
import { reportApplies } from "./turn-order";

/** What a hook shows the user (ctl-verb.ts's ControlTerminals.hookEvent). */
export interface HookNotification {
  title: string;
  message: string;
  mark: NoticeMark;
  agentId: AgentId;
}

export type NotificationKind = "finished" | "failed" | "permission" | "question";

export interface TurnReportOutcome {
  changed: boolean;
  notify?: NotificationKind;
}

const UNCHANGED: TurnReportOutcome = { changed: false };

/**
 * A hook report applied to its tab's marks: only what the agent's program status does not say. Its
 * question stands until the next prompt, which answers it, or until typed into; the turn may work on
 * meanwhile, or end.
 */
export function applyHookReport(tab: TabState, event: HookEvent, at: number): TurnReportOutcome {
  switch (event) {
    case "session-start":
      // Only names the session (bindReportedSession).
      return UNCHANGED;
    case "prompt-submit":
      return answer(tab, (asker) => asker === HOOK_ASKER) ? { changed: true } : UNCHANGED;
    case "question":
      // Sent before the exit, it can arrive after it (a sandbox's latency) and would mark a tab whose
      // process is gone.
      if (tab.status === "stopped" || tab.status === "error") {
        return UNCHANGED;
      }
      return ask(tab, HOOK_ASKER, at) ? { changed: true, notify: "question" } : UNCHANGED;
  }
}

/**
 * A program status report applied to its tab's marks ("Turns and tab marks" in AGENTS.md), the tab
 * changed in place. The same state is reported again when only its text changed, and `done` also of no
 * turn that is open: neither may mark or notify twice. A question can stand outside a turn (a dialog
 * of a command, the trust question at the start), so any state but `blocked` answers its asker's, and
 * no other's.
 */
export function applyProgramStatus(tab: TabState, { state, kind, part }: ProgramStatus, at: number): TurnReportOutcome {
  const reporter = part ?? PROGRAM_ASKER;
  // Not `auth`: a CLI renewing its login reports it too, with nothing to answer.
  if (state === "blocked" && (kind === "permission" || kind === "question")) {
    return ask(tab, reporter, at) ? { changed: true, notify: kind } : UNCHANGED;
  }
  // The program's own clear takes its parts along.
  const clearsParts = part === undefined && state === "clear";
  const sameTurn = { changed: answer(tab, (asker) => (clearsParts ? asker !== HOOK_ASKER : asker === reporter)) };
  if (part !== undefined) {
    // Only its question counts: the turn is the program's own.
    return sameTurn;
  }
  switch (state) {
    case "blocked":
      return sameTurn;
    case "working":
      if (tab.inTurn) {
        return sameTurn;
      }
      tab.inTurn = true;
      return { changed: true };
    case "done":
    case "error":
      if (!tab.inTurn) {
        return sameTurn;
      }
      tab.inTurn = false;
      if (tab.waitingAt !== undefined) {
        // A question still stands and already notified: more urgent than a bubble beside it.
        return { changed: true };
      }
      tab.finishedAt = at;
      return { changed: true, notify: state === "done" ? "finished" : "failed" };
    case "idle":
    case "clear":
      // In a turn, one the user cut short: a finished one is `done` first.
      if (!tab.inTurn) {
        return sameTurn;
      }
      endTurnQuietly(tab);
      return { changed: true };
  }
}

/**
 * Records the session a report names, for a tab with none or one that moved on (`/clear`, `/new`,
 * `/resume`), ordered against the other reports naming one (turn-order.ts): a late hook of the
 * session left behind would take it back. Reconcile claims it once listed; the session left behind
 * becomes its own tab next start. Returns whether the tab named a session it had not before.
 */
export function bindReportedSession(tab: TabState, reported: string, at: number): boolean {
  if (!reportApplies(tab.sessionReportAt, at)) {
    return false;
  }
  tab.sessionReportAt = at;
  if (reported === tab.reportedSessionId) {
    return false;
  }
  tab.reportedSessionId = reported;
  return true;
}

const NOTIFICATIONS: Record<NotificationKind, { title: string; mark: NoticeMark; setting: keyof NotificationSettings }> = {
  finished: { title: "Finished", mark: "finished", setting: "finished" },
  failed: { title: "Failed", mark: "finished", setting: "finished" },
  permission: { title: "Permission", mark: "waiting", setting: "waiting" },
  question: { title: "Question", mark: "waiting", setting: "waiting" },
};

/** Where a turn's notice says its tab is; the tab's title tells two tabs of one agent apart. */
function noticePlace(placeName: string, tabTitle: string): string {
  return tabTitle ? `${placeName} - ${tabTitle}` : placeName;
}

/** The settings read at the event, so a switch applies to the next turn of every open project. */
export function notificationFor(
  tab: TabState,
  kind: NotificationKind,
  placeName: string,
  notifications: NotificationSettings,
): HookNotification | undefined {
  const { title, mark, setting } = NOTIFICATIONS[kind];
  if (!notifications[setting]) {
    return undefined;
  }
  const name = getAgent(tab.agentId).displayName;
  return { title: `${title} [${name}]`, message: noticePlace(placeName, tab.title), mark, agentId: tab.agentId };
}
