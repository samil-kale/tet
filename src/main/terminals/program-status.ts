/** One report of the program status protocol (OSC 7501), of the program itself. */
export interface ProgramStatus {
  state: "idle" | "working" | "done" | "blocked" | "error" | "clear";
  /** What a `blocked` one waits for, where it says. */
  kind?: string;
}

const STATES: readonly string[] = ["idle", "working", "done", "blocked", "error", "clear"] satisfies ProgramStatus["state"][];

const START = "\x1b]7501;";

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
  const state = values.get("state");
  // One with an id is of a part of the program, a subagent say; a query (`?`) has no state.
  if (state === undefined || !STATES.includes(state) || values.has("id")) {
    return undefined;
  }
  return { state: state as ProgramStatus["state"], kind: values.get("kind") };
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
export function createProgramStatusReader(): (chunk: string) => ProgramStatus[] {
  let held = "";
  return (chunk) => {
    const text = held + chunk;
    held = "";
    const reports: ProgramStatus[] = [];
    let start = text.indexOf(START);
    while (start !== -1) {
      END.lastIndex = start + START.length;
      const end = END.exec(text);
      if (!end) {
        held = text.length - start <= MAX_LENGTH ? text.slice(start) : "";
        return reports;
      }
      const brokenOff = end[0] === "\x18" || end[0] === "\x1a" || end.index - start > MAX_LENGTH;
      const report = brokenOff ? undefined : parse(text.slice(start + START.length, end.index));
      if (report) {
        reports.push(report);
      }
      start = text.indexOf(START, end.index);
    }
    held = startedAtEnd(text);
    return reports;
  };
}
