import * as fs from "node:fs";
import * as path from "node:path";
import { hookCommand } from "../hook-command";
import { nonEmptyString } from "../transcript";
import { systemPrompt } from "../system-prompt";
import { writeIfChanged } from "../../util/generated-file";
import { isRecord } from "../../util/json-file";
import type { HookEvent } from "../../../shared/ctl";
import type { ControlSide } from "../../../shared/ctl-side";

/**
 * Writes Antigravity's hooks into `agentDir`; returns the arguments pointing at them. `~/.gemini` and
 * the repository are never touched: `agentDir` joins the workspace (`--add-dir`), whose
 * `.agents/hooks.json` runs beside the user's.
 *
 * They hand over TET's system prompt and name the session; the turn is told by the CLI's program
 * status (AgentTurns.programStatus). `SessionStart` fires for a new conversation alone, so every
 * model call names it too: the user may have switched to another.
 */
export function setupAntigravityHooks(agentDir: string): string[] {
  const command = (event: HookEvent): { type: string; command: string }[] => [{ type: "command", command: hookCommand(event) }];
  const hooks = { SessionStart: command("session-start"), PreInvocation: command("prompt-submit") };
  const customizations = path.join(agentDir, ".agents");
  fs.mkdirSync(customizations, { recursive: true });
  writeIfChanged(path.join(customizations, "hooks.json"), JSON.stringify({ tet: hooks }, null, 2));
  return ["--add-dir", agentDir];
}

/** AgentTurns.sessionIdOf: a subagent's hooks run too, naming the conversation it works for as its
 *  root. */
export function antigravitySessionId(payload: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(payload);
    return isRecord(parsed) ? (nonEmptyString(parsed.rootConversationId) ?? nonEmptyString(parsed.conversationId)) : undefined;
  } catch {
    return undefined;
  }
}

/** AgentTurns.hookReply: `session-start` carries TET's system prompt as a system message, which stays
 *  in the conversation, a resumed one included. */
export function antigravityHookReply(event: HookEvent, side: ControlSide): string {
  return event === "session-start" ? JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: systemPrompt(side) } }] }) : "{}";
}
