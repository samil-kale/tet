import { PROGRAM_STATES, type ProgramState } from "../../shared/ctl";
import { createOscReader } from "./osc-reader";

/** One report of the program status protocol (OSC 7501). */
export interface ProgramStatus {
  state: ProgramState;
  /** What a `blocked` one waits for, where it says. */
  kind?: string;
  /** The part of the program it is about, beside the program's own: a dialog at its start, say, a
   *  subagent or a background command. Omitted: the program itself. */
  part?: string;
}

/** What a program sends to ask whether the terminal reads its reports, and the answer that it does:
 *  Claude Code and pi report nothing without it. */
export const PROGRAM_STATUS_QUERY = "\x1b]7501;?\x1b\\";

/** What one chunk of output held. */
export interface ProgramStatusOutput {
  reports: ProgramStatus[];
  /** The program asked (PROGRAM_STATUS_QUERY), and waits for the same back. */
  asked: boolean;
}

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

/** Reads the reports out of one process's output (createOscReader). */
export function createProgramStatusReader(): (chunk: string) => ProgramStatusOutput {
  const read = createOscReader(7501);
  return (chunk) => {
    const bodies = read(chunk);
    return { reports: bodies.map(parse).filter((report) => report !== undefined), asked: bodies.includes("?") };
  };
}
