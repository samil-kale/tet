import * as path from "node:path";
import { createByteThresholdCheck } from "../cli-ready";
import { claudeIcon } from "./icon";
import type { SandboxedAgent } from "../agent";
import { hookSessionId, hookToolCall } from "../hook-payload";
import { SANDBOX_HOME, SANDBOX_TARGET } from "../hook-target";
import { claudeHookReply, claudeStopCutShort, claudeWorkOutlivesStop, setupClaudeHooks } from "./hooks";
import { claudeConfigDir, claudeSandboxSessions, claudeSessionProvider } from "./sessions";
import { systemPrompt } from "../system-prompt";
import { HOST_SIDE, SANDBOX_SIDE, type ControlSide } from "../../../shared/ctl-side";
import type { AskModel } from "../../../shared/types/agents";
import { logError } from "../../util/error-log";

/** Appended to Claude Code's own system prompt for this process (see system-prompt.ts). */
const systemPromptArgs = (side: ControlSide): string[] => ["--append-system-prompt", systemPrompt(side)];

/**
 * Fullscreen, always: Claude Code turns it off machine-wide after launches that died while it
 * booted (terminal-session.ts), and this variable overrides that.
 */
const FULLSCREEN_ENV = { CLAUDE_CODE_NO_FLICKER: "1" };

const MODEL_ALIASES: AskModel[] = [{ id: "fable" }, { id: "opus" }, { id: "sonnet" }, { id: "haiku" }];

export const claudeAgent: SandboxedAgent = {
  id: "claude",
  displayName: "claude",
  icon: claudeIcon,
  // Its input field is no shell: only a space needs quoting, in double quotes.
  quotePath: (filePath) => (/\s/.test(filePath) ? `"${filePath}"` : filePath),
  executable: () => "claude",
  install: { versionArgs: ["--version"], verifiedVersion: "2.1.337" },
  terminal: {
    // The positional prompt of an interactive session.
    initialPromptArgs: (prompt) => [prompt],
    // Above the start-up handshake, below the chunk that draws the main UI.
    createIsCliReady: () => createByteThresholdCheck(500),
    // The first only offers to exit, the second takes it up.
    quitPresses: 2,
    // ESC+CR, which its input reads as a newline rather than a submit.
    shiftEnter: "\x1b\r",
    labelsDrops: true,
  },
  // Print mode; `--no-session-persistence` leaves no transcript behind (it would become a tab).
  ask: {
    args: ["-p", "--no-session-persistence", "--tools", ""],
    // Its aliases, each the latest model of its line: the CLI lists none without a session.
    models: () => Promise.resolve(MODEL_ALIASES),
    modelArgs: (model) => ["--model", model],
  },
  sessions: claudeSessionProvider,
  turns: {
    sessionIdOf: hookSessionId,
    toolCallOf: hookToolCall,
    workOutlivesStop: claudeWorkOutlivesStop,
    stopCutShort: claudeStopCutShort,
    hookReply: claudeHookReply,
  },
  host: {
    prepare: (_executable, paths) => {
      let args: string[] = [];
      try {
        args = setupClaudeHooks(paths);
      } catch (error) {
        // Swallowed, never rejected — see AgentHost.prepare.
        logError("could not write Claude hook settings", error);
      }
      return Promise.resolve({ args: [...args, ...systemPromptArgs(HOST_SIDE)], env: FULLSCREEN_ENV });
    },
  },
  sandbox: {
    prepare: (paths) => {
      try {
        return { args: [...setupClaudeHooks(paths, SANDBOX_TARGET), ...systemPromptArgs(SANDBOX_SIDE)] };
      } catch (error) {
        logError("could not write Claude sandbox hook settings", error);
        return { args: systemPromptArgs(SANDBOX_SIDE) };
      }
    },
    // Claude Code falls back to its classic renderer where the sandbox's network rule blocks its
    // feature flags; this forces fullscreen.
    env: Object.entries(FULLSCREEN_ENV).map(([key, value]) => `${key}=${value}`),
    // `~/.claude/skills`, `~/.claude/CLAUDE.md` — under the config root the sessions are read from.
    skills: () => {
      const home = claudeConfigDir({});
      return {
        skills: [{ host: path.join(home, "skills"), target: `${SANDBOX_HOME}/.claude/skills` }],
        instructions: [{ host: path.join(home, "CLAUDE.md"), target: `${SANDBOX_HOME}/.claude/CLAUDE.md` }],
      };
    },
    // No `sharedSkillsTarget`: Claude Code reads only its own skills folder, and putting
    // `~/.agents/skills` there would stand in for it.
    sessions: claudeSandboxSessions,
  },
};
