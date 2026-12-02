import { envNameKey } from "../../shared/env-rules";
import { PLATFORM } from "../util/host-platform";

/**
 * How the environment variables kept in TET (environment.ts) meet this machine's — apart from the
 * store, so the control server and pty.ts reach it without electron. What a name may be is
 * src/shared/env-rules.ts, which the Settings' tab shares.
 */

/** Names the variables a tab got from the ones kept in TET, so a TET started from that tab does
 *  not take them for the machine's (`machineSets`). */
export const KEPT_ENV_NAME = "TET_KEPT_ENV";

/** A variable's name as this machine compares it: win32 ignores case. */
export function machineName(name: string): string {
  return envNameKey(name, PLATFORM.envNamesIgnoreCase);
}

/** Deletes from `env` the variables `names` replace, and returns it: on win32 names ignore case, a
 *  name in another case would be a second variable, and of the two the child sees the inherited one
 *  — so a replacement removes its name in any spelling. */
export function withoutNames(env: Record<string, string>, names: string[]): Record<string, string> {
  const replaced = new Set(names.map(machineName));
  for (const name of Object.keys(env).filter((key) => replaced.has(machineName(key)))) {
    delete env[name];
  }
  return env;
}

/** Takes out of this process's environment what a TET it was started from kept in that tab (a tab
 *  of it running `npm start`): not the machine's, and git run from here would otherwise act on that
 *  TET's account and git login. Before anything starts a process. */
export function dropOuterKept(): void {
  for (const name of (process.env[KEPT_ENV_NAME] ?? "").split(",").filter((entry) => entry !== "")) {
    delete process.env[name];
  }
  delete process.env[KEPT_ENV_NAME];
}

/** Whether the environment TET was started with — what every tab would inherit — has the name. One
 *  a TET it was started from set itself (a tab of it running `npm start`) is not the machine's. */
export function machineSets(name: string): boolean {
  const wanted = machineName(name);
  const inherited = (process.env[KEPT_ENV_NAME] ?? "").split(",").map(machineName);
  return !inherited.includes(wanted) && Object.keys(process.env).some((key) => machineName(key) === wanted);
}
