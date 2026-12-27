import { PROGRAM_STATES, type ProgramState } from "../../shared/ctl";

/** One report of the program status protocol (OSC 7501). */
export interface ProgramStatus {
  state: ProgramState;
  /** What a `blocked` one waits for, where it says. */
  kind?: string;
  /** The part of the program it is about, beside the program's own: a dialog at its start, say, or a
   *  subagent. Omitted: the program itself. */
  part?: string;
}

const START = "\x1b]7501;";

/** What a program sends to ask whether the terminal reads its reports, and the answer that it does:
 *  Claude Code and pi report nothing without it. */
export const PROGRAM_STATUS_QUERY = `${START}?\x1b\\`;

/** What one chunk of output held. */
export interface ProgramStatusOutput {
  reports: ProgramStatus[];
  /** The program asked (PROGRAM_STATUS_QUERY), and waits for the same back. */
  asked: boolean;
}

/** The longest sequence the protocol allows: what grows past it is dropped. */
const MAX_LENGTH = 4096;

/** BEL or ST's ESC; CAN and SUB break a sequence off. */
// eslint-disable-next-line no-control-regex
const END = /[\x07\x1b\x18\x1a]/g;

function parse(body: string): ProgramStatus | undefined {
  // A repeated key counts with its last value.
  const values = new Map<string, string>();
  for (const pair of body.split(":")) {
    const [key, value] = pair.split("=");
    if (value !== undefined) {
      values.set(key, value);
    }
  }
  const state = PROGRAM_STATES.find((known) => known === values.get("state"));
  // The query has no state.
  if (state === undefined) {
    return undefined;
  }
  return { state, kind: values.get("kind"), part: values.get("id") };
}

/** How much of the end of `text` may be the start of a sequence. */
function startedAtEnd(text: string): string {
  for (let length = Math.min(START.length - 1, text.length); length > 0; length -= 1) {
    if (text.endsWith(START.slice(0, length))) {
      return START.slice(0, length);
    }
  }
  return "";
}

/** Reads the reports out of one process's output, chunk by chunk, which can cut one anywhere. */
export function createProgramStatusReader(): (chunk: string) => ProgramStatusOutput {
  let held = "";
  return (chunk) => {
    const text = held + chunk;
    held = "";
    const reports: ProgramStatus[] = [];
    let asked = false;
    let start = text.indexOf(START);
    while (start !== -1) {
      END.lastIndex = start + START.length;
      const end = END.exec(text);
      if (!end) {
        held = text.length - start <= MAX_LENGTH ? text.slice(start) : "";
        return { reports, asked };
      }
      const brokenOff = end[0] === "\x18" || end[0] === "\x1a" || end.index - start > MAX_LENGTH;
      const body = brokenOff ? "" : text.slice(start + START.length, end.index);
      asked ||= body === "?";
      const report = parse(body);
      if (report) {
        reports.push(report);
      }
      start = text.indexOf(START, end.index);
    }
    held = startedAtEnd(text);
    return { reports, asked };
  };
}
