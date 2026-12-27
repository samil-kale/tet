import * as path from "node:path";
import { hookCommand } from "../hook-command";
import { HOST_TARGET, type HookTarget } from "../hook-target";
import { writeIfChanged } from "../../util/generated-file";
import type { AgentPaths } from "../agent";

/**
 * Writes the settings file registering Claude Code's hook into `paths.agentDir`; returns the
 * `--settings` args. Layered over the user's config; `~/.claude/settings.json` is never touched.
 *
 * The hook is a bare `tet-ctl hook <event>`, independent of Claude Code's shell (on win32 a
 * bash, where only the extensionless launcher resolves; ctl-launcher.ts).
 */
export function setupClaudeHooks(paths: AgentPaths, target: HookTarget = HOST_TARGET): string[] {
  // Names the session; its turns are told by the CLI's program status (AgentTurns).
  const hooks = { UserPromptSubmit: [{ hooks: [{ type: "command", command: hookCommand("prompt-submit") }] }] };

  // Claude Code paints dark unless told; `theme` here outranks `~/.claude.json` for this process.
  // Built-in only: a custom theme loads after the first render, drawing a dark frame meanwhile.
  const settingsFile = path.join(paths.agentDir, "tet-hooks-settings.json");
  // Rename into place: a sandbox's copy is rewritten on every spawn while another tab may read it.
  writeIfChanged(settingsFile, JSON.stringify({ hooks, theme: paths.theme.kind }, null, 2));
  return ["--settings", target.embed(settingsFile)];
}
