import * as os from "node:os";
import * as path from "node:path";

/** The agents' homes kept in TET, by the variable naming each (SessionProvider.homeEnv). */
let homes: Readonly<Record<string, string>> = {};

/** Once, at TET's start, before any project opens: what starts an agent and what reads its sessions
 *  never differ. */
export function setAgentHomes(kept: Readonly<Record<string, string>>): void {
  homes = kept;
}

export function agentHomes(): Readonly<Record<string, string>> {
  return homes;
}

/** An agent's home: the one kept in TET, else the machine's, else the CLI's default, `fallback` in the
 *  user's home folder. */
export function agentHome(homeEnv: string, ...fallback: string[]): string {
  return homes[homeEnv] ?? process.env[homeEnv] ?? path.join(os.homedir(), ...fallback);
}

/** The environment of an agent TET runs itself, outside a tab. */
export function agentEnv(): NodeJS.ProcessEnv {
  return { ...process.env, ...homes };
}
