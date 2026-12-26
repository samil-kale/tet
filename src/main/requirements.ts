import * as os from "node:os";
import { AGENTS, agentInstalled } from "./agents";
import { worktreesSupported } from "../shared/types/git";
import type { Requirement, Requirements } from "../shared/types/agents";
import { git } from "./git/git-client";
import { isSimulatedMissing } from "./util/simulate";
import { augmentAgentPath } from "./agents/agent-path";
import { findsExecutable } from "./util/process";

const GIT: Omit<Requirement, "installed"> = {
  name: "Git",
  command: "git",
};

/** Only the binary: checking sign-in and policy (SbxSettingsDialog's) would call Docker. */
const SBX: Omit<Requirement, "installed"> = {
  name: "Docker Sandboxes",
  command: "sbx",
};

/** For the e2e tests: a CI runner with git and no agent still opens, shell only. */
const SHELL_SUFFICES = process.argv.includes("--allow-shell-only");

/** The agents to install; the shell has no `install`. */
const INSTALLABLE = AGENTS.filter((agent) => agent.install !== undefined);

/** Looked up, never started. */
function found(command: string): boolean {
  return !isSimulatedMissing(command) && findsExecutable(command);
}

/**
 * Needed before the app opens: git, and an agent or sbx, as a sandboxed tab runs the agent's CLI in
 * its sandbox (AgentPlaces.sbxOnly). Met, ipc/app.ts's `startup:check` opens the workspace; unmet,
 * `RequirementsDialog` is a wall and installs nothing. Each re-check re-scans the managers' bin
 * dirs (`augmentAgentPath`); an install elsewhere needs a restart.
 *
 * Only git is started: its version says whether worktrees can be made. The agents and sbx are
 * looked up on PATH, as starting each would hold the whole start for the slowest; one that fails to
 * run says so in its tab (`agentInstalled`).
 */
export async function checkRequirements(): Promise<Requirements> {
  const gitVersion = isSimulatedMissing(GIT.command) ? Promise.resolve(undefined) : git.version().catch(() => undefined);
  const agents = INSTALLABLE.map((agent) => ({
    name: agent.displayName,
    command: agent.executable(),
    installed: found(agent.executable()),
  }));
  const sbx = found(SBX.command);
  const version = await gitVersion;
  const installed = version !== undefined;
  return {
    met: installed && (SHELL_SUFFICES || agents.some((agent) => agent.installed) || sbx),
    git: { ...GIT, installed },
    agents,
    sbx: { ...SBX, installed: sbx },
    worktrees: worktreesSupported(version),
  };
}

/**
 * Checking an agent spawns it, on win32 mostly via cmd.exe, whose process creation blocks the
 * event loop. A tick between each keeps these blocks from merging into one long freeze.
 */
function yieldToLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/**
 * Whether any agent CLI is installed now, deciding sbx-only: add-repository opens the SBX Settings
 * when none is, and SbxSettingsDialog locks on it. Never stored or polled; PATH is re-read first,
 * since the user may just have installed one (`augmentAgentPath` joins a running call, so beside
 * `sbx:status` it costs one login shell). Each agent is started, not looked up: the tabs reuse this
 * answer (`agentInstalled`), so they find an agent installed since they asked.
 */
export async function anyAgentInstalled(): Promise<boolean> {
  await augmentAgentPath();
  // No repository's directory: the checks are about the programs.
  const cwd = os.tmpdir();
  const checks: Promise<boolean>[] = [];
  for (const agent of INSTALLABLE) {
    checks.push(agentInstalled(agent, cwd, true));
    await yieldToLoop();
  }
  return (await Promise.all(checks)).some(Boolean);
}
