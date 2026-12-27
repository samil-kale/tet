import { createByteThresholdCheck } from "../cli-ready";
import { antigravityIcon } from "./icon";
import type { AgentDefinition } from "../agent";
import { antigravityHookReply, antigravitySessionId, setupAntigravityHooks } from "./hooks";
import { antigravitySessionProvider } from "./sessions";
import { logError } from "../../util/error-log";

/**
 * Its shared server, which the user can turn on, would run the hooks outside the tab's environment.
 * `--settings` holds for one session, over what the user's own name:
 * - Always fullscreen: it owns the viewport on the alternate screen, so a resize redraws in place.
 * - The terminal's own colors, so an open tab changes with TET's theme too.
 */
const BASE_ARGS = ["--no-server", "--settings", JSON.stringify({ altScreenMode: "always", colorScheme: "terminal" })];

/** Reports its turns (AgentTurns.programStatus) without asking the terminal first. */
const ENV = { AGY_CLI_OSC7501: "on" };

/**
 * Google's Antigravity CLI, `agy`. No `ask`: its print mode takes no question on stdin and leaves a
 * conversation behind.
 */
export const antigravityAgent: AgentDefinition = {
  id: "antigravity",
  displayName: "antigravity",
  icon: antigravityIcon,
  // Its input field is no shell: only a space needs quoting, in double quotes.
  quotePath: (filePath) => (/\s/.test(filePath) ? `"${filePath}"` : filePath),
  executable: () => "agy",
  install: { versionArgs: ["--version"], verifiedVersion: "1.6.4" },
  terminal: {
    initialPromptArgs: (prompt) => ["-i", prompt],
    // Above the start-up handshake, below what the folder-trust question shows while it waits for
    // an answer.
    createIsCliReady: () => createByteThresholdCheck(400),
    // The first only offers to exit, the second takes it up; in a turn one more cuts that short
    // before. An idle one takes the third while it shuts down, and still leaves cleanly.
    quitPresses: 3,
    // ESC+CR, which its input reads as a newline rather than a submit.
    shiftEnter: "\x1b\r",
    labelsDrops: true,
  },
  sessions: antigravitySessionProvider,
  turns: {
    sessionIdOf: antigravitySessionId,
    // No hook tells a permission prompt or a turn cut short.
    programStatus: true,
    hookReply: antigravityHookReply,
  },
  host: {
    prepare: (_executable, paths) => {
      try {
        return Promise.resolve({ args: [...BASE_ARGS, ...setupAntigravityHooks(paths.agentDir)], env: ENV });
      } catch (error) {
        // Swallowed, never rejected — see AgentHost.prepare.
        logError("could not write Antigravity's hooks", error);
        return Promise.resolve({ args: BASE_ARGS, env: ENV });
      }
    },
  },
};
