import { getAgent } from "../agents";
import type { AgentDefinition } from "../agents/agent";
import type { HookEvent } from "../../shared/ctl";
import type { AgentId } from "../../shared/types/agents";
import type { NoticeMark } from "../../shared/types/app";
import type { NotificationSettings } from "../../shared/types/settings";
import type { ProgramStatus } from "./program-status";
import { endLeavesQuestion, endTurnQuietly, setTurn, type TabState } from "./tab-state";
import { reportApplies } from "./turn-order";

/** What a hook shows the user (ctl-verb.ts's ControlTerminals.hookEvent). */
export interface HookNotification {
  title: string;
  message: string;
  mark: NoticeMark;
  agentId: AgentId;
}

export type NotificationKind = "finished" | "failed" | "permission" | "question" | "idle";

export interface TurnReportOutcome {
  changed: boolean;
  notify?: NotificationKind;
}

const UNCHANGED: TurnReportOutcome = { changed: false };

/**
 * A hook report applied to its tab's marks ("Turns and tab marks" in AGENTS.md), the tab changed in
 * place. `at` is when the hook *fired*, not arrived (turn-order.ts).
 */
export function applyTurnReport(tab: TabState, event: HookEvent, payload: string, at: number): TurnReportOutcome {
  // A stale report gets no mark and no notification, which would contradict the marks — "Finished" over
  // a tab working again (turn-order.ts).
  const fresh = reportApplies(tab.turnReportAt, at);
  // A report sent before the exit can arrive after it (Codex's aborted hook, an extension's post, a
  // sandbox's latency) and would mark a tab whose process is gone until the next stop.
  const exited = tab.status === "stopped" || tab.status === "error";
  const agent = getAgent(tab.agentId);
  switch (event) {
    case "session-start":
      // Only names the session (bindReportedSession). Codex fires it with the first prompt, whose turn
      // prompt-submit marks.
      return UNCHANGED;
    case "prompt-submit":
      if (fresh && !exited) {
        setTurn(tab, true, at);
        // No context for the model: TET's system prompt went in once per session (system-prompt.ts).
        return { changed: true };
      }
      return UNCHANGED;
    case "stop": {
      if (!fresh) {
        return UNCHANGED;
      }
      if (agent.turns?.workOutlivesStop?.(payload)) {
        return UNCHANGED;
      }
      // A turn the user cut short (AgentTurns.stopCutShort) ends as reconcile ends one, no mark
      // and no notification.
      if (agent.turns?.stopCutShort?.(payload)) {
        endTurnQuietly(tab);
        tab.turnReportAt = at;
        return { changed: true };
      }
      return endTurn(tab, agent, at, "finished");
    }
    case "stop-failure":
      // An error ended the turn, in place of `stop`: marked as finished, told apart.
      return fresh ? endTurn(tab, agent, at, "failed") : UNCHANGED;
    case "permission":
    case "question":
      if (!fresh || exited) {
        return UNCHANGED;
      }
      // Not through setTurn: the turn is still open, `inTurn` is untouched.
      tab.turnReportAt = at;
      // One question can report twice (Claude Code's AskUserQuestion fires `question`, then
      // `permission`): only the first marks and notifies.
      if (tab.waitingAt !== undefined) {
        return UNCHANGED;
      }
      tab.waitingAt = at;
      tab.waitingFor = agent.turns?.toolCallOf?.(payload);
      return { changed: true, notify: event };
    case "answered":
      // The dialog closed, whatever closed it; the turn, if any, runs on.
      if (!fresh || exited || tab.waitingAt === undefined) {
        return UNCHANGED;
      }
      // Reported by a hook on every tool call: another call finishing says nothing of the question,
      // nor does any of a question that names no call (an MCP server's).
      if (agent.turns?.toolCallOf && agent.turns.toolCallOf(payload) !== tab.waitingFor) {
        return UNCHANGED;
      }
      tab.waitingAt = undefined;
      tab.turnReportAt = at;
      return { changed: true };
    case "idle":
      // About a turn already ended, so nothing to mark. Its hook exists only while the switch is on
      // (AgentPaths.idleReminder), sparing a process per idle prompt.
      return fresh ? { changed: false, notify: "idle" } : UNCHANGED;
  }
}

/**
 * A program status report (AgentTurns.programStatus) applied to its tab's marks, as the `event` it
 * comes to. The same state is reported again when only its text changed, and `done` also of no turn
 * that is open: neither may mark or notify twice.
 */
export function applyProgramStatus(tab: TabState, { state, kind }: ProgramStatus, at: number): TurnReportOutcome & { event?: HookEvent } {
  const as = (event: HookEvent): TurnReportOutcome & { event: HookEvent } => ({ event, ...applyTurnReport(tab, event, "", at) });
  switch (state) {
    case "working":
      if (!tab.inTurn) {
        return as("prompt-submit");
      }
      return tab.waitingAt === undefined ? UNCHANGED : as("answered");
    case "blocked":
      // Not `auth`: a CLI renewing its login reports it too, with nothing to answer.
      return kind === "permission" || kind === "question" ? as(kind) : UNCHANGED;
    case "done":
      return tab.inTurn ? as("stop") : UNCHANGED;
    case "error":
      return tab.inTurn ? as("stop-failure") : UNCHANGED;
    case "idle":
    case "clear":
      // In a turn, one the user cut short: a finished one is `done` first.
      if (!tab.inTurn) {
        return UNCHANGED;
      }
      endTurnQuietly(tab);
      tab.turnReportAt = at;
      return { event: "stop", changed: true };
  }
}

/** A turn's end, told as `kind`. */
function endTurn(tab: TabState, agent: AgentDefinition, at: number, kind: NotificationKind): TurnReportOutcome {
  // Read before setTurn, which may clear it.
  const asked = endLeavesQuestion(tab, agent);
  setTurn(tab, false, at, asked);
  // The question already notified this moment (see setTurn).
  return asked ? { changed: true } : { changed: true, notify: kind };
}

/**
 * Records the session a report names, for a tab with none or one that moved on (`/clear`, `/new`,
 * `/resume`). Whatever the turn marks' age (`turnReportAt`), but ordered against the reports naming
 * sessions (turn-order.ts): a late hook of the session left behind would take it back. Reconcile
 * claims it once listed; the session left behind becomes its own tab next start. Returns whether
 * the tab named a session it had not before.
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
  idle: { title: "Idle", mark: "finished", setting: "idleReminder" },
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
