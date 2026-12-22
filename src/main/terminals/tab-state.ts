import type { AgentDefinition, AgentSessionInfo } from "../agents/agent";
import type { TabDescriptor } from "../../shared/types/terminals";
import type { HandoverFiles, TabPlace } from "./tab-place";

/** A tab as its session manager holds it, and what reads or sets its marks. */

/** What `TabState.initialFile` holds: a file by its name and content, and the prompt its path ends;
 *  a content still to be fetched is asked for only as the file is written, the tab showing progress
 *  meanwhile. */
export interface InitialFile {
  name: string;
  content: string | (() => Promise<FetchedContent>);
  prompt: string;
}

/** A file's text and `attachments`, files of this machine handed along after it (a message's media). */
export interface FetchedContent {
  text: string;
  attachments: string[];
}

export interface TabState extends TabDescriptor {
  /** The session this tab's hooks named (AgentTurns.sessionIdOf), claimed as `sessionId`
   *  once listed. */
  reportedSessionId?: string;
  /** When the latest report naming a session was made (ControlRequest.at) — see bindReportedSession. */
  sessionReportAt?: number;
  /** When Enter last went into this tab while it had named no session — see reportBeforeQuit. */
  submittedAt?: number;
  /** Mirrors AgentSessionInfo.provisionalTitle. */
  provisionalTitle?: boolean;
  /** Mirrors AgentSessionInfo.sandbox. */
  sandbox?: string;
  /** Where its latest start ran it (resolvePlace); until then where its session was listed. None for a
   *  tab not started yet that has no session. */
  place?: TabPlace;
  /** Opened by `tet-ctl` from a sandbox: runs in the sandbox or not at all (resolvePlace), or the
   *  sandbox could disable SBX in tet.json and open itself a tab on this machine. */
  sandboxOnly?: true;
  /** The tool call the standing question is about (AgentTurns.toolCallOf), read only while `waitingAt` is set. */
  waitingFor?: string;
  /** When the running turn was reported started — what a turn end is dated against. */
  turnStartedAt?: number;
  /**
   * When the latest applied turn report was made (ControlRequest.at). Two hooks can race to the
   * channel (a question just before the turn ends); an older one is dropped (turn-order.ts).
   */
  turnReportAt?: number;
  /** A saved command's arguments to the shell running its line. */
  runArgs?: string[];
  /** The process's folder, when not the repository or worktree root. */
  cwd?: string;
  /** A saved command's variables, outranking the machine's. */
  env?: Record<string, string>;
  /** The prompt a new tab starts with (AgentTerminal.initialPromptArgs), on its first start only:
   *  a restart would submit it again. */
  initialPrompt?: string;
  /** A file the tab starts on, its `prompt` naming it as its first prompt: written at the first start,
   *  once it is known where the tab runs. Made `initialPrompt` then. */
  initialFile?: InitialFile;
  /** Files whose prompts are typed into the running CLI once it looks ready (TabRuns.typeFile), each
   *  written where it runs then; kept for its next start while it runs none. */
  filesToType?: InitialFile[];
  /** Another agent's session this tab takes over (handOver), handed over as it is — never converted,
   *  so no format change of the agent's breaks it — and made its first prompt on its first start,
   *  once it is known where the tab runs. Dropped then, like `initialPrompt`. */
  handover?: HandoverFiles;
  /** A handover's copy its start made (Launch.handoverDir), deleted with the tab. */
  handoverDir?: string;
  /** Restarted (`restartTab`): the next `running` wipes the old run's output (`clearOutput`). */
  restarted?: true;
}

/** This tab's hooks named a session it has not claimed: its first, or one it moved on to. */
export function awaitsClaim(tab: TabState): boolean {
  return tab.reportedSessionId !== undefined && tab.reportedSessionId !== tab.sessionId;
}

/** What a tab takes of the listed session it shows: a restored one, or one it claims. */
export function sessionFieldsOf(
  info: AgentSessionInfo,
): Pick<TabState, "sessionId" | "title" | "updatedAt" | "createdAt" | "provisionalTitle" | "sandbox"> {
  const { title, updatedAt, createdAt, provisionalTitle, sandbox } = info;
  return { sessionId: info.id, title, updatedAt, createdAt, provisionalTitle, sandbox };
}

/** No session claimed, no title, or only a stand-in the agent may still replace. */
export function titleUnsettled(tab: TabState): boolean {
  return !tab.sessionId || awaitsClaim(tab) || !tab.title || tab.provisionalTitle === true;
}

/**
 * A turn started or ended. Either end clears `waitingAt` — a question stands within its turn.
 *
 * `keepQuestion`, for AgentTurns.questionOutlivesTurn: the question stays **and the end
 * leaves no bubble beside it**, the question being the more urgent and actionable of the two.
 *
 * A question or permission answered mid-turn is reported as `answered`: by pi's dialog ending, and
 * for Claude Code and Codex by the run of the tool call it waited on (AgentTurns.toolCallOf). One
 * declined reports nothing, so it keeps the mark until the tab is typed into or the turn ends.
 */
export function setTurn(tab: TabState, inTurn: boolean, at: number, keepQuestion = false): void {
  tab.inTurn = inTurn;
  tab.turnReportAt = at;
  if (inTurn) {
    tab.waitingAt = undefined;
    tab.turnStartedAt = at;
    return;
  }
  if (keepQuestion && tab.waitingAt !== undefined) {
    return;
  }
  tab.waitingAt = undefined;
  tab.finishedAt = at;
}

/**
 * Ends a turn that leaves no mark: `setTurn` would set `finishedAt`, the bubble for a turn that
 * finished out of sight. Either the user was in that tab and cut it short — reconcile, reading the
 * end off the session record, and a `stop` reporting one (AgentTurns.stopCutShort) — or its process
 * is gone, and nothing finished.
 */
export function endTurnQuietly(tab: TabState): void {
  tab.inTurn = false;
  // A question can only stand within a turn, as in setTurn.
  tab.waitingAt = undefined;
}

/**
 * A tab going back on the strip or into the archive with no process: in no turn, and waiting for its
 * first fit. Unless it is open in a terminal, as no fit starts it then (`handleResize`): the Restart
 * that `stopped` offers takes the session back.
 */
export function settleWithoutProcess(tab: TabState): void {
  endTurnQuietly(tab);
  tab.status = tab.openedInTerminal ? "stopped" : "ready";
}

/** Whether a question left standing already said this turn's end — see setTurn. */
export function endLeavesQuestion(tab: TabState, agent: AgentDefinition): boolean {
  return agent.turns?.questionOutlivesTurn === true && tab.waitingAt !== undefined;
}

/**
 * Whether terminal input can answer a standing question — see `write`. Besides an agent's `answered`,
 * this and either end of the turn (setTurn) are what clear the mark. Enter and a printable
 * character (Claude Code's permission prompt takes a digit without Enter). Not arrows, Tab,
 * Shift+Tab, a bare Escape or the mouse: a mouse report cannot tell an answer from a click that
 * only focuses the terminal or lands on a CLI that ignores it (Codex's dialog), and a click that
 * does answer (Claude Code's) is reported as `answered` by the tool call's run instead, so the mark
 * never goes while the question stands.
 */
export function answersQuestion(data: string): boolean {
  if (data.includes("\r") || data.includes("\n")) {
    return true;
  }
  // Arrows, function keys, a bare ESC, mouse reports.
  if (data.startsWith("\x1b")) {
    return false;
  }
  return /\S/.test(data);
}

/** `starting` comes from the caller's `indicators`, `sandboxed` from its `placeOf`. */
export function toDescriptor(tab: TabState, starting: boolean, sandboxed: boolean, linked: TabDescriptor["linked"]): TabDescriptor {
  const { tabId, agentId, title, updatedAt, createdAt, status, sessionId, finishedAt, inTurn, waitingAt, command, openedInTerminal } = tab;
  return {
    tabId,
    agentId,
    title,
    updatedAt,
    createdAt,
    status,
    finishedAt,
    inTurn,
    waitingAt,
    starting,
    sandboxed,
    sessionId,
    savedCommand: isSavedCommandTab(tab),
    command,
    openedInTerminal,
    linked,
  };
}

/** Set only by `createCommandTab`. */
export function isSavedCommandTab(tab: TabState): boolean {
  return tab.runArgs !== undefined;
}

/** Resumes this tab's session, on the host or in its sandbox alike. */
export function resumeArgsOf(tab: TabState, agent: AgentDefinition): string[] {
  return tab.sessionId && agent.sessions ? agent.sessions.resumeArgs(tab.sessionId) : [];
}
