import { runAgent } from "../ask";
import { nonEmptyString, parseLine } from "../transcript";
import type { AgentAsk } from "../agent";
import { antigravitySessionProvider } from "./sessions";
import { isRecord } from "../../util/json-file";
import type { AskModel } from "../../../shared/types/agents";

/** It asks Google for the account's models. */
const LIST_TIMEOUT_MS = 15_000;

/** Denied over whatever the user's own settings allow, a subagent's tools too. Its web search knows no
 *  rule: a question's text could still make it search. */
const DENIED = ["command(*)", "read_file(*)", "write_file(*)", "read_url(*)", "execute_url(*)", "mcp(*)"];

/** The rows of `agy models`, `<id>\t<name>`. */
export function antigravityModelsFrom(output: string): AskModel[] {
  return output.split(/\r?\n/).flatMap((line) => {
    const [id, name] = line.split("\t");
    return id && name ? [{ id }] : [];
  });
}

/** What its `result` event answers, or why it failed; "" where a run was cut off before. */
export function antigravityAnswer(stdout: string): string {
  const result = stdout
    .split("\n")
    .map(parseLine)
    .find((event) => event?.event === "result")?.result;
  return isRecord(result) ? (nonEmptyString(result.response) ?? nonEmptyString(result.error) ?? "").trim() : "";
}

/** Named by its first event, so a run cut off names it too. */
export function antigravityAskedSession(stdout: string): string | undefined {
  return nonEmptyString(parseLine(stdout.split("\n", 1)[0])?.conversation_id);
}

/** Without a prompt argument it takes the question from stdin. It always keeps the conversation. */
export const antigravityAsk: AgentAsk = {
  args: [
    "--no-server",
    "--disable-slash-commands",
    "--output-format",
    "stream-json",
    "--settings",
    JSON.stringify({ permissions: { deny: DENIED } }),
  ],
  models: async (executable, cwd, env) => antigravityModelsFrom(await runAgent("agy", executable, cwd, env, ["models"], LIST_TIMEOUT_MS)),
  modelArgs: (model) => ["--model", model],
  kept: {
    answerOf: antigravityAnswer,
    remove: async (stdout, executable, cwd) => {
      const sessionId = antigravityAskedSession(stdout);
      if (sessionId !== undefined) {
        await antigravitySessionProvider.at(antigravitySessionProvider.home({}), cwd, executable).remove(sessionId);
      }
    },
  },
};
