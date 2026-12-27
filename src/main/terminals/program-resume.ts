import * as crypto from "node:crypto";
import { createOscReader } from "./osc-reader";

/** The variable a program takes its token from (program resume protocol, OSC 7577); without one it
 *  reports nothing. */
export const PROGRAM_RESUME_TOKEN = "OSC7577_TOKEN";

/** What one process is started with and read by. */
export interface ProgramResume {
  /** The value of PROGRAM_RESUME_TOKEN, this process's alone. */
  token: string;
  /** The commands a chunk of its output reported as bringing the program back, each as its arguments. */
  read: (chunk: string) => string[][];
}

/** The command of a report signed with `token`, so none counts that merely passes through the
 *  output (a file printed). None for a report taking its command back. */
function commandOf(body: string, token: string): string[] | undefined {
  const [, signed, mac] = /^(.*):mac=([0-9a-f]{64})$/.exec(body) ?? [];
  if (signed === undefined || crypto.createHash("sha256").update(`${signed}:${token}`).digest("hex") !== mac) {
    return undefined;
  }
  const argv = signed.split(":").find((pair) => pair.startsWith("argv="));
  return argv
    ?.slice("argv=".length)
    .split(",")
    .map((argument) => Buffer.from(argument, "base64").toString("utf8"));
}

export function createProgramResume(): ProgramResume {
  const token = crypto.randomBytes(24).toString("hex");
  const read = createOscReader(7577);
  return {
    token,
    read: (chunk) =>
      read(chunk)
        .map((body) => commandOf(body, token))
        .filter((command) => command !== undefined),
  };
}
