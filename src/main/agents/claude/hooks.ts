import * as path from "node:path";
import { hookCommand } from "../hook-command";
import { HOST_TARGET, type HookTarget } from "../hook-target";
import { writeIfChanged } from "../../util/generated-file";
import type { AgentPaths } from "../agent";
import type { HookEvent } from "../../../shared/ctl";

/**
 * Writes the settings file registering Claude Code's hooks into `paths.agentDir` (the host tabs'
 * one, or a sandbox folder's); returns the `--settings` args. Layered over the user's config;
 * `~/.claude/settings.json` is never touched.
 *
 * Every hook is a bare `tet-ctl hook <event>`, independent of Claude Code's shell (on win32 a bash,
 * where only the extensionless launcher resolves; ctl-launcher.ts).
 * One `UserPromptSubmit` command marks the session working; its answer is empty, since TET's system
 * prompt goes in once at spawn (index.ts).
 */
export function setupClaudeHooks(paths: AgentPaths, target: HookTarget = HOST_TARGET): string[] {
  const command = (event: HookEvent): { type: string; command: string }[] => [{ type: "command", command: hookCommand(event) }];

  const hooks = {
    UserPromptSubmit: [{ hooks: command("prompt-submit") }],
    Stop: [{ hooks: command("stop") }],
    // A turn an API error ended (a usage limit, an outage), for which `Stop` never fires.
    StopFailure: [{ hooks: command("stop-failure") }],
    // A turn cut short (an Escape, a Ctrl+C, a declined permission), for which `Stop` never fires;
    // its `source` says who stopped it (claudeStopCutShort).
    Interrupt: [{ hooks: command("stop") }],
    // Blocked on the user: `PermissionRequest` fires as the dialog opens, with the tool in its
    // payload (the `permission_prompt` notification comes later and names none);
    // `elicitation_dialog` is an MCP server's question. `idle_prompt` fires after a turn ended (the
    // bubble's meaning), so it is only a reminder, registered only when wanted
    // (AgentPaths.idleReminder). No guard on these: they are raised only when Claude Code has
    // actually stopped.
    PermissionRequest: [{ hooks: command("permission") }],
    Notification: [
      { matcher: "elicitation_dialog", hooks: command("permission") },
      ...(paths.idleReminder ? [{ matcher: "idle_prompt", hooks: command("idle") }] : []),
    ],
    // `AskUserQuestion` is a tool, not a Notification event.
    PreToolUse: [{ matcher: "AskUserQuestion", hooks: command("question") }],
    // Every tool run, succeeded or failed: it is what follows an answered permission or question,
    // which no hook reports. Only the call the tab waits on counts (AgentTurns.toolCallOf). A
    // declined one ends the turn instead (`Interrupt`).
    PostToolUse: [{ hooks: command("answered") }],
    PostToolUseFailure: [{ hooks: command("answered") }],
  };

  // Claude Code paints dark unless told; `theme` here outranks `~/.claude.json` for this process.
  // Built-in only: a custom theme loads after the first render, drawing a dark frame meanwhile.
  const settingsFile = path.join(paths.agentDir, "tet-hooks-settings.json");
  // Rename into place: a sandbox's copy is rewritten on every spawn while another tab may read it.
  writeIfChanged(settingsFile, JSON.stringify({ hooks, theme: paths.theme.kind }, null, 2));
  return ["--settings", target.embed(settingsFile)];
}

/** The `background_tasks` types, as Claude Code names them, of work that reports back in a turn of
 *  its own. Not `monitor`: one watches without end, as the two Claude Code starts by itself for an
 *  artifact the session published (its comments, who views it), so its Stop ends the turn and each
 *  of its events is a turn of its own. */
const BACKGROUND_WORK = new Set(["subagent", "shell", "workflow", "teammate", "cloud session", "MCP task"]);

/**
 * AgentTurns.workOutlivesStop. Stop fires when the main turn ends, background work still running;
 * its payload lists it in `background_tasks` (`type` one of BACKGROUND_WORK, `status: "running"`)
 * and each one's end starts a turn of its own (`UserPromptSubmit` with a `<task-notification>`,
 * then Stop). Work that never ends (a server) keeps the tab working until it is stopped; a type not
 * listed ends the turn.
 */
export function claudeWorkOutlivesStop(payload: string): boolean {
  try {
    const tasks = (JSON.parse(payload) as { background_tasks?: unknown } | null)?.background_tasks;
    return (
      Array.isArray(tasks) &&
      tasks.some(
        (task: { type?: unknown; status?: unknown } | null) =>
          typeof task?.type === "string" && BACKGROUND_WORK.has(task.type) && task.status === "running",
      )
    );
  } catch {
    return false;
  }
}

/**
 * AgentTurns.stopCutShort: `Interrupt` reports a turn cut short, its `source` who stopped it. Only
 * the user's ends quietly; one another session or the system stopped ends as a finished turn does,
 * since the user did not stop it.
 */
export function claudeStopCutShort(payload: string): boolean {
  try {
    const parsed = JSON.parse(payload) as { hook_event_name?: unknown; source?: unknown } | null;
    return parsed?.hook_event_name === "Interrupt" && parsed.source === "user";
  } catch {
    return false;
  }
}

/** What a hook prints back into Claude Code (AgentTurns.hookReply): `UserPromptSubmit`'s stdout is
 *  appended to the prompt, so "", and every other hook one JSON value, `{}`. TET's system prompt
 *  goes in at spawn (index.ts), not through a hook. */
export function claudeHookReply(event: HookEvent): string {
  return event === "prompt-submit" ? "" : "{}";
}
