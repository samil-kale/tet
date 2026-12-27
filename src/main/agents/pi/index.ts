import * as fs from "node:fs";
import * as path from "node:path";
import { HOST_TARGET, SANDBOX_HOME, SANDBOX_TARGET, type HookTarget } from "../hook-target";
import { createByteThresholdCheck } from "../cli-ready";
import { piIcon } from "./icon";
import type { AgentPaths, SandboxedAgent } from "../agent";
import { writeIfChanged } from "../../util/generated-file";
import { listPiModels } from "./models";
import { piAgentDir, piSandboxSessions, piSessionProvider } from "./sessions";
import { systemPrompt } from "../system-prompt";
import { HOST_SIDE, SANDBOX_SIDE, type ControlSide } from "../../../shared/ctl-side";
import { logError } from "../../util/error-log";

/**
 * Appended to pi's system prompt for this run, as a file: pi repeats the argument in its resume report
 * (`turns`), which with the text itself outgrows the protocol's limit and names no session. A file that
 * could not be written leaves the text.
 */
function systemPromptArgs(paths: AgentPaths, side: ControlSide, target: HookTarget = HOST_TARGET): string[] {
  const prompt = systemPrompt(side);
  const file = path.join(paths.agentDir, "system-prompt.md");
  // The extension that named the session before pi's resume report did. Goes on 2027-06-01.
  fs.promises
    .rm(path.join(paths.agentDir, "tet"), { recursive: true, force: true })
    .catch((error: unknown) => logError("could not delete pi's former extension", error));
  try {
    writeIfChanged(file, prompt);
    return ["--append-system-prompt", target.embed(file)];
  } catch (error) {
    logError("could not write pi's system prompt", error);
    return ["--append-system-prompt", prompt];
  }
}

/** The session of `pi --session <id>`. None for a path, a session kept outside pi's own folder. */
function resumedSession(command: string[]): string | undefined {
  const flag = command.indexOf("--session");
  const session = flag === -1 ? undefined : command[flag + 1];
  return session !== undefined && !/[\\/]/.test(session) ? session : undefined;
}

/**
 * pi (`@earendil-works/pi-coding-agent`): a minimal TUI read through JSONL transcripts, naming
 * its session by the resume command it reports. It is fullscreen by default: it owns the viewport on the
 * alternate screen, so a resize redraws in place, and turns on mouse reporting: pi scrolls,
 * selects and pastes on a right click itself (terminal-views.ts).
 *
 * Deliberately unset: `PI_CODING_AGENT_DIR` (would move the user's sessions and auth) and
 * `PI_OFFLINE`.
 */
export const piAgent: SandboxedAgent = {
  id: "pi",
  displayName: "pi",
  icon: piIcon,
  // Its input field is no shell: only a space needs quoting, in double quotes.
  quotePath: (filePath) => (/\s/.test(filePath) ? `"${filePath}"` : filePath),
  executable: () => "pi",
  // On win32 a `pi.cmd` npm shim, routed through cmd.exe by resolveCommand.
  install: { versionArgs: ["--version"], verifiedVersion: "1.12.0" },
  terminal: {
    // A positional message, submitted as the first prompt.
    initialPromptArgs: (prompt) => [prompt],
    // Above the start-up handshake and below what the project-trust dialog shows while it waits
    // for an answer.
    createIsCliReady: () => createByteThresholdCheck(1000),
    // One Ctrl+C clears the editor; two in quick succession exit, which TET's gap between presses
    // meets.
    quitPresses: 2,
    // ESC+CR, which its input reads as a newline rather than a submit.
    shiftEnter: "\x1b\r",
    labelsDrops: true,
  },
  // The prompt on stdin, the answer on stdout. `--no-session` leaves no transcript behind.
  ask: { args: ["-p", "--no-session", "--no-tools"], models: listPiModels, modelArgs: (model) => ["--model", model] },
  sessions: piSessionProvider,
  turns: { resumedSession },
  host: {
    // Built-in themes are `dark` and `light`; `--use-theme` applies to this run only, leaving
    // settings.json untouched.
    prepare: (_executable, paths) => Promise.resolve({ args: ["--use-theme", paths.theme.kind, ...systemPromptArgs(paths, HOST_SIDE)] }),
  },
  sandbox: {
    // `-a`/`--approve` skips the project-trust dialog (pi's only gate): the sandbox is the safety
    // boundary, and the pi kit does not set it.
    prepare: (paths) => ({
      args: ["--use-theme", paths.theme.kind, "-a", ...systemPromptArgs(paths, SANDBOX_SIDE, SANDBOX_TARGET)],
    }),
    // Skills in `~/.pi/agent/skills` and `~/.agents/skills`, `~/.pi/agent/AGENTS.md`
    // (`AGENTS.override.md` preferred) — under the agent dir the sessions are read from.
    skills: () => {
      const agentDir = piAgentDir({});
      const instructionsHost = [path.join(agentDir, "AGENTS.override.md"), path.join(agentDir, "AGENTS.md")].find((file) =>
        fs.existsSync(file),
      );
      return {
        skills: [{ host: path.join(agentDir, "skills"), target: `${SANDBOX_HOME}/.pi/agent/skills` }],
        instructions: instructionsHost ? [{ host: instructionsHost, target: `${SANDBOX_HOME}/.pi/agent/AGENTS.md` }] : [],
      };
    },
    sharedSkillsTarget: `${SANDBOX_HOME}/.agents/skills`,
    // pi has no built-in kit, so it is Docker's, whose image sbx pulls on the first create; home is
    // SANDBOX_HOME like every built-in's. It is `create`'s first positional (`--kit` means a mixin);
    // `sbx run` reattaches by `--name` alone, the agent read from the sandbox. Auth is not TET's: the
    // kit takes an Anthropic credential from sbx's store, without which every model call fails.
    kit: "docker.io/docker/sbx-kit-pi:latest",
    sessions: piSandboxSessions,
  },
};
