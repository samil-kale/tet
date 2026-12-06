import * as crypto from "node:crypto";
import { hookCommand } from "../hook-command";
import { hookToolCall } from "../hook-payload";
import { HOST_TARGET, type HookTarget } from "../hook-target";
import type { HookEvent } from "../../../shared/ctl";
import type { ControlSide } from "../../../shared/ctl-side";
import { systemPrompt } from "../system-prompt";

/**
 * Codex runs only *trusted* hooks: a sha256 over the normalized event name, matcher and command,
 * matched against a `trusted_hash` in its config. An unknown hash opens a blocking "Hooks need
 * review" screen, so TET reproduces the hash and passes it with the hook.
 *
 * `timeout` is hashed at its effective value: the one an entry sets (HookEntry.timeout), else 600,
 * Codex's default for every other event TET uses. Keys sort recursively alphabetical (`matcher`
 * after `hooks`). `async` stays `false`: Codex refuses async hooks and drops them from the trust
 * listing.
 *
 * The serialization is Codex's private one; a changed normalization only shows the hook as
 * "Modified" and the review screen once.
 */
export function hookTrustedHash(eventLabel: string, command: string, matcher?: string, timeout = 600): string {
  const identity: Record<string, unknown> = { event_name: eventLabel };
  if (matcher !== undefined) {
    identity.matcher = matcher;
  }
  identity.hooks = [{ async: false, command, timeout, type: "command" }];
  const canonical = JSON.stringify(sortKeysDeep(identity));
  return `sha256:${crypto.createHash("sha256").update(canonical, "utf8").digest("hex")}`;
}

function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeysDeep);
  }
  if (value !== null && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      sorted[key] = sortKeysDeep((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

/**
 * The synthetic config path Codex assigns command-line hooks, used only in trust keys. A sandboxed
 * Codex runs on Linux whatever the host, hence `target.posix`, not the host's platform — the win32
 * form would reopen the review screen in a Windows host's sandbox.
 */
function sessionFlagsSource(target: HookTarget): string {
  return target.posix ? "/<session-flags>/config.toml" : String.raw`C:\<session-flags>\config.toml`;
}

/**
 * A hook's trust key: the event's one matcher group and its one handler (`group_index` and the
 * handler's index both `0`).
 */
function trustKey(eventLabel: string, target: HookTarget): string {
  return `${sessionFlagsSource(target)}:${eventLabel}:0:0`;
}

/**
 * A TOML literal string (`'...'`), verbatim so backslashes and `"` need no escaping. A value
 * holding `'` (a user or repository name can) falls back to a basic string with `\` and `"` escaped.
 */
function tomlValue(value: string): string {
  if (!value.includes("'")) {
    return `'${value}'`;
  }
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

interface HookEntry {
  /** PascalCase, as in `config.toml`. */
  event: string;
  /** snake_case, as in a trust key. */
  label: string;
  command: string;
  /** Only the question tools' `PreToolUse` needs one. */
  matcher?: string;
  /** Seconds, where Codex's default would not fit; omitted: its default. */
  timeout?: number;
}

/**
 * One `-c hooks={…}` value with every hook and its trust entry: separate `-c hooks.…` arguments do
 * not reliably merge, and `-c`'s key path splits on every `.`, corrupting a trust key like
 * `config.toml`. Inside one value, a real TOML parser reads the quoted key.
 */
function buildHooksArg(entries: HookEntry[], target: HookTarget): string {
  const hookGroups = entries
    .map((entry) => {
      const matcherPart = entry.matcher !== undefined ? `matcher=${tomlValue(entry.matcher)},` : "";
      const timeoutPart = entry.timeout !== undefined ? `,timeout=${entry.timeout}` : "";
      return `${entry.event}=[{${matcherPart}hooks=[{type='command',command=${tomlValue(entry.command)}${timeoutPart}}]}]`;
    })
    .join(",");
  const stateEntries = entries
    .map((entry) => {
      const hash = hookTrustedHash(entry.label, entry.command, entry.matcher, entry.timeout);
      return `${tomlValue(trustKey(entry.label, target))}={trusted_hash=${tomlValue(hash)}}`;
    })
    .join(",");
  return `hooks={${hookGroups},state={${stateEntries}}}`;
}

/** The question tool that returns at once, its answer arriving as a prompt of its own. */
const ASYNC_QUESTION_TOOL = "request_user_input_async";

/**
 * The `-c` argument registering Codex's hooks, pre-trusted. Nothing is written: each hook is a
 * `tet-ctl hook <event>` (hook-command.ts), and `-c` applies to this process only — Codex's
 * `config.toml` and `hooks.json` are never touched.
 *
 * One command per event; what each prints back is codexHookReply's.
 *
 * TET's system prompt is `SessionStart`'s added context, not `-c developer_instructions`, which
 * replaces the user's own; `-c hooks` adds to the user's hooks.
 *
 * No end-of-turn guard: a subagent-only turn reports through `SubagentStop`, which TET does not hook.
 */
export function setupCodexHooks(target: HookTarget = HOST_TARGET): string[] {
  const entries: HookEntry[] = [
    { event: "SessionStart", label: "session_start", command: hookCommand("session-start") },
    { event: "UserPromptSubmit", label: "user_prompt_submit", command: hookCommand("prompt-submit") },
    { event: "Stop", label: "stop", command: hookCommand("stop") },
    // A turn the user cut short (an Escape, a declined approval), for which `Stop` never fires
    // (codexStopCutShort). Codex gives it one second unless told, three at most: the most, for a
    // sandbox's login shell.
    { event: "Interrupt", label: "interrupt", command: hookCommand("stop"), timeout: 3 },
    // Waiting: an approval about to be asked, or a question tool about to run, the blocking one or
    // the asynchronous one (codexToolCall). `|` lists exact names; Codex matches no prefix.
    { event: "PermissionRequest", label: "permission_request", command: hookCommand("permission") },
    {
      event: "PreToolUse",
      label: "pre_tool_use",
      command: hookCommand("question"),
      matcher: `request_user_input|${ASYNC_QUESTION_TOOL}`,
    },
    // Every tool run: it is what follows an answered question or approval, which no hook reports.
    // Only the call the tab waits on counts (AgentTurns.toolCallOf). A declined approval interrupts
    // the turn instead (`Interrupt`).
    { event: "PostToolUse", label: "post_tool_use", command: hookCommand("answered") },
  ];

  return ["-c", buildHooksArg(entries, target)];
}

/**
 * AgentTurns.toolCallOf: hookToolCall's, but none for the asynchronous question about to run. It
 * waits on no call: its own run follows at once, unanswered, and its answer is the next prompt
 * (`prompt-submit`), within the turn or after it (AgentTurns.questionOutlivesTurn).
 */
export function codexToolCall(payload: string): string | undefined {
  try {
    const parsed = JSON.parse(payload) as { hook_event_name?: unknown; tool_name?: unknown } | null;
    if (parsed?.hook_event_name === "PreToolUse" && parsed.tool_name === ASYNC_QUESTION_TOOL) {
      return undefined;
    }
  } catch {
    return undefined;
  }
  return hookToolCall(payload);
}

/** AgentTurns.stopCutShort: Codex fires `Interrupt` only for a turn interrupted, never for one
 *  replaced or out of budget, so every one is the user's. */
export function codexStopCutShort(payload: string): boolean {
  try {
    return (JSON.parse(payload) as { hook_event_name?: unknown } | null)?.hook_event_name === "Interrupt";
  } catch {
    return false;
  }
}

/**
 * What a hook prints back into Codex (AgentTurns.hookReply). `session-start` carries TET's system
 * prompt as added context, appended to the user's instructions, in the first turn and again on
 * `resume` — a sandbox's without the environment variables (systemPrompt). `prompt-submit`'s stdout
 * would be appended to the prompt: "". Every other hook writes one JSON value, which Codex parses
 * for Stop: `{}`.
 */
export function codexHookReply(event: HookEvent, side: ControlSide): string {
  if (event === "session-start") {
    return JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: systemPrompt(side) } });
  }
  return event === "prompt-submit" ? "" : "{}";
}
