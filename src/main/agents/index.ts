import * as os from "node:os";
import * as path from "node:path";
import { checkAgentInstalled, commandFound, isAgentInstalled } from "./install-check";
import { errorMessage } from "../../shared/errors";
import type { AgentId, AgentInfo, AskModelsResult } from "../../shared/types/agents";
import { hasSandbox } from "./agent";
import type { AgentDefinition, SandboxedAgent } from "./agent";
import { antigravityAgent } from "./antigravity";
import { claudeAgent } from "./claude";
import { codexAgent } from "./codex";
import type { AgentHomes } from "./homes";
import { piAgent } from "./pi";
import { shellAgent } from "./shell";
import { machineName } from "../store/env-names";
import { logError } from "../util/error-log";
import { normalizeHostPath, samePath } from "../util/path-inside";

/** Also the order of the "new terminal" menu. */
export const AGENTS: AgentDefinition[] = [claudeAgent, codexAgent, antigravityAgent, piAgent, shellAgent];

/** In registration order. */
export const SANDBOXED_AGENTS: SandboxedAgent[] = AGENTS.filter(hasSandbox);

/**
 * Whether `agent`'s CLI answers its version check here; the shell has none and always counts as
 * installed. The last answer is reused unless `fresh` (the requirements check, which follows new
 * installs).
 */
export function agentInstalled(agent: AgentDefinition, cwd: string, fresh = false): Promise<boolean> {
  if (!agent.install) {
    return Promise.resolve(true);
  }
  const check = fresh ? checkAgentInstalled : isAgentInstalled;
  return check(agent.executable(), agent.install.versionArgs, cwd);
}

/**
 * Whether `agent`'s CLI is on PATH, for the repositories and worktrees opening: a version check of each
 * would hold their tabs back for the slowest. One that is there but fails to run says so in its tab.
 */
export function agentFound(agent: AgentDefinition): boolean {
  return !agent.install || commandFound(agent.executable());
}

/** In registration order. */
export async function listAskableAgents(cwd: string): Promise<AgentId[]> {
  const askable = AGENTS.filter((agent) => agent.ask && agent.install);
  const installed = await Promise.all(askable.map((agent) => agentInstalled(agent, cwd)));
  return askable.filter((_, index) => installed[index]).map((agent) => agent.id);
}

/** The models `agent` answers with at `cwd`, run with `env` (agentEnv), for the commit prompt and
 *  `tet-ctl`; an agent not installed, or one whose listing fails, answers why. */
export async function listAskModels(agent: AgentDefinition, cwd: string, env: NodeJS.ProcessEnv): Promise<AskModelsResult> {
  if (!agent.ask) {
    return { models: [] };
  }
  if (!(await agentInstalled(agent, cwd))) {
    return { models: [], error: `${agent.displayName} is not installed` };
  }
  try {
    return { models: await agent.ask.models(agent.executable(), cwd, env) };
  } catch (error) {
    return { models: [], error: `Could not list ${agent.displayName}'s models: ${errorMessage(error)}` };
  }
}

export function getAgent(id: AgentId): AgentDefinition {
  const agent = AGENTS.find((candidate) => candidate.id === id);
  if (!agent) {
    throw new Error(`Unknown agent: ${id}`);
  }
  return agent;
}

/** The variable of an agent's home (SessionProvider.homeEnv) that `name` is on this machine, spelled
 *  as the agent does; undefined for any other. */
export function homeEnvOf(name: string): string | undefined {
  return AGENTS.map((agent) => agent.sessions?.homeEnv).find(
    (homeEnv) => homeEnv !== undefined && machineName(homeEnv) === machineName(name),
  );
}

/** The agents' homes among the variables kept in TET (EnvStore.values), for setAgentHomes. Absolute: no
 *  shell expands a `~` there, and an agent takes a relative one from where it starts. */
export function homesOf(stored: Record<string, string>): AgentHomes {
  return Object.fromEntries(
    Object.entries(stored).flatMap(([name, value]): [string, string][] => {
      const homeEnv = homeEnvOf(name);
      return homeEnv === undefined || value.trim() === "" ? [] : [[homeEnv, path.resolve(normalizeHostPath(value))]];
    }),
  );
}

/** The variables kept in TET as a tab takes them: the agents' homes as the project opened with them
 *  (agentHomes), whatever was saved since. */
export function withAgentHomes(homes: AgentHomes, stored: Record<string, string>): Record<string, string> {
  const others = Object.entries(stored).filter(([name]) => homeEnvOf(name) === undefined);
  return { ...Object.fromEntries(others), ...homes };
}

export function agentsMoved(from: AgentHomes, to: AgentHomes): AgentId[] {
  return AGENTS.filter(({ sessions }) => sessions && !samePath(sessions.home(from), sessions.home(to))).map(({ id }) => id);
}

/** Deletes every session the agents keep on this machine for `cwd`, under any of `homes`: a worktree
 *  TET deleted, whose sandboxes' sessions went with its folder in `~/.tet`. What fails is only logged:
 *  the worktree is gone either way. */
export async function removeAllSessions(cwd: string, homes: AgentHomes[]): Promise<void> {
  await Promise.all(
    AGENTS.map(async (agent) => {
      const { sessions } = agent;
      if (!sessions) {
        return;
      }
      const folders = homes.map((kept) => sessions.home(kept));
      // Each folder once, and one after another: an agent may start its CLI to delete a session.
      for (const home of folders.filter((folder, index) => folders.findIndex((other) => samePath(other, folder)) === index)) {
        const store = sessions.at(home, cwd, agent.executable());
        for (const { id } of await store.list()) {
          await store.remove(id).catch((error: unknown) => logError(`could not delete ${agent.displayName} session ${id}`, error));
        }
      }
    }),
  );
}

/** `tet-ctl agents-list`' answer. */
export function listInstalledAgents(): Promise<{ id: AgentId; name: string; installed: boolean }[]> {
  return Promise.all(
    AGENTS.map(async (agent) => ({ id: agent.id, name: agent.displayName, installed: await agentInstalled(agent, os.tmpdir()) })),
  );
}

export function listAgents(): AgentInfo[] {
  return AGENTS.map((agent) => ({
    id: agent.id,
    displayName: agent.displayName,
    icon: agent.icon,
    hasSessions: agent.sessions !== undefined,
    takesPrompt: agent.terminal !== undefined,
    shiftEnter: agent.terminal?.shiftEnter,
    labelsDrops: agent.terminal?.labelsDrops === true,
    clearable: agent.clearable === true,
    sandboxed: hasSandbox(agent),
    homeEnv: agent.sessions?.homeEnv,
  }));
}
