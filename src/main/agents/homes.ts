import * as os from "node:os";
import * as path from "node:path";
import { withoutNames } from "../store/env-names";

/** The agents' homes kept in TET, by the variable naming each (SessionProvider.homeEnv). */
export type AgentHomes = Readonly<Record<string, string>>;

/** By project id. */
const homesOfProjects = new Map<string, AgentHomes>();

/** Called before the project opens, and as an environment profile is applied to it or SBX enabled or
 *  disabled for it (setProjectEnvProfile, sandboxedChanged), never else: what starts an agent there and
 *  what reads its sessions must never differ. */
export function setAgentHomes(projectId: string, homes: AgentHomes): void {
  homesOfProjects.set(projectId, homes);
}

export function agentHomes(projectId: string): AgentHomes {
  return homesOfProjects.get(projectId) ?? {};
}

/** An agent's home: the one kept in TET, else the machine's, else the CLI's default, `fallback` in the
 *  user's home folder. Resolved: one folder spelled two ways is no other home (samePath). */
export function agentHome(homes: AgentHomes, homeEnv: string, ...fallback: string[]): string {
  return path.resolve(homes[homeEnv] ?? process.env[homeEnv] ?? path.join(os.homedir(), ...fallback));
}

/** The environment of an agent TET runs itself, outside a tab: `variables` over the machine's. */
export function agentEnv(variables: Readonly<Record<string, string>>): NodeJS.ProcessEnv {
  return Object.assign(withoutNames({ ...(process.env as Record<string, string>) }, Object.keys(variables)), variables);
}
