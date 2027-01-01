import type { AgentDefinition, AgentSessionInfo } from "../agents/agent";
import type { ProgramState } from "../../shared/ctl";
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
  /** What a tab opened on it is called (`TabState.givenTitle`); of no use to a file typed into one. */
  title: string;
}

/** A file's text and `attachments`, files of this machine handed along after it (a message's media). */
export interface FetchedContent {
  text: string;
  attachments: string[];
}

/** How a program's turn ends; `idle`: cut short by the user, as a finished one is `done` first. */
export type TurnEnd = Extract<ProgramState, "done" | "error" | "idle">;

export interface TabState extends TabDescriptor {
  /** The session this tab's CLI named (AgentTurns), claimed as `sessionId`
   *  once listed. */
  reportedSessionId?: string;
  /** When the latest report naming a session was made (a hook's: ControlRequest.at) — see bindReportedSession. */
  sessionReportAt?: number;
  /** Mirrors AgentSessionInfo.provisionalTitle. */
  provisionalTitle?: boolean;
  /** The name TET gives the tab's session once it is claimed (reconcile), in place of the agent's own;
   *  the tab shows it meanwhile. */
  givenTitle?: string;
  /** Mirrors AgentSessionInfo.sandbox. */
  sandbox?: string;
  /** Where its latest start ran it (resolvePlace); until then where its session was listed. None for a
   *  tab not started yet that has no session. */
  place?: TabPlace;
  /** Opened or started by `tet-ctl` from a sandbox: runs in the sandbox or not at all (resolvePlace), or the
   *  sandbox could disable SBX in tet.json and open itself a tab on this machine. */
  sandboxOnly?: true;
  /** Who waits for the user: PROGRAM_ASKER, a part of it (ProgramStatus.part) or HOOK_ASKER.
   *  `waitingAt` stands while there is one; both are set by `ask`, `answer` and `endTurnQuietly` alone. */
  askers?: string[];
  /** The parts of the program at work (ProgramStatus.part), a background command say: `inTurn` while
   *  there is one, whatever the program says of its own turn (applyProgramStatus). */
  workingParts?: string[];
  /** How the program ended the turn its `workingParts` keep open: it ends so with the last of them. */
  heldEnd?: TurnEnd;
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
  /** Another agent's session this tab takes over (handOver), never converted, so no format change of
   *  the agent's breaks it. Made the first prompt on the first start, once it is known where the tab
   *  runs, and dropped then, like `initialPrompt`. */
  handover?: HandoverFiles;
  /** A handover's copy its start made (Launch.handoverDir), deleted with the tab. */
  handoverDir?: string;
  /** Restarted (`restartTab`): the next `running` wipes the old run's output (`clearOutput`). */
  restarted?: true;
}

/** This tab's CLI named a session it has not claimed: its first, or one it moved on to. */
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

/** The CLI itself among `TabState.askers`: no part's id is empty. */
export const PROGRAM_ASKER = "";

/** A question told by a hook, the program status leaving it out (applyHookReport): no part's id holds
 *  a colon, which ends a value there. */
export const HOOK_ASKER = ":hook";

/** `asker` waits for the user. Returns whether the tab waited for nothing before. */
export function ask(tab: TabState, asker: string, at: number): boolean {
  const askers = tab.askers ?? [];
  if (!askers.includes(asker)) {
    tab.askers = [...askers, asker];
  }
  if (tab.waitingAt !== undefined) {
    return false;
  }
  tab.waitingAt = at;
  return true;
}

/** The askers `answered` picks wait no longer. Returns whether the tab waits for nothing any more. */
export function answer(tab: TabState, answered: (asker: string) => boolean): boolean {
  tab.askers = tab.askers?.filter((asker) => !answered(asker));
  if (tab.waitingAt === undefined || tab.askers?.length) {
    return false;
  }
  tab.waitingAt = undefined;
  return true;
}

/**
 * Ends a turn that leaves no mark, neither the bubble for one finished out of sight nor its
 * question: the user cut it short in that tab, or its process is gone and nothing finished.
 */
export function endTurnQuietly(tab: TabState): void {
  tab.inTurn = false;
  tab.waitingAt = undefined;
  tab.askers = undefined;
  tab.workingParts = undefined;
  tab.heldEnd = undefined;
}

/**
 * A tab reopened or going into the archive with no process: in no turn, and waiting for its
 * first fit. Unless it is open in a terminal, as no fit starts it then (`handleResize`): the Restart
 * that `stopped` offers takes the session back.
 */
export function settleWithoutProcess(tab: TabState): void {
  endTurnQuietly(tab);
  tab.status = tab.openedInTerminal ? "stopped" : "ready";
}

/**
 * Whether terminal input can answer a question told by a hook (HOOK_ASKER, see `write`): Codex reports
 * nothing of one skipped. Enter and any character count, its skip key (Ctrl+]) among them. Arrows,
 * Tab and the mouse do not, nor a bare Escape, which only closes its dialog, the question still open.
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

export function resumeArgsOf(tab: TabState, agent: AgentDefinition): string[] {
  return tab.sessionId && agent.sessions ? agent.sessions.resumeArgs(tab.sessionId) : [];
}
