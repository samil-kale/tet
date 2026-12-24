import * as http from "node:http";
import { errorMessage } from "../shared/errors";
import {
  CONTROL_ENV,
  CONTROL_FLAGS,
  CONTROL_HOST,
  CONTROL_GROUPS,
  CONTROL_VERBS,
  ERROR_EXIT_CODES,
  EXIT_CODES,
  HELP_VERB,
} from "../shared/ctl";
import type { ControlRequest, ControlResponse, ControlVerb } from "../shared/ctl";
import { admitsVerb, HOST_SIDE, SANDBOX_SIDE, type ControlSide } from "../shared/ctl-side";
import { ownValue } from "../shared/own-value";

/**
 * `tet-ctl`: how an agent in a TET terminal asks the app. No electron; bundled on its own
 * (esbuild.js), started by the launcher in ~/.tet/bin; the environment says where TET listens and
 * who the caller is (src/shared/ctl.ts). Output is for an agent: JSON on stdout, one line on
 * stderr on failure, and an exit code to branch on.
 */

/** What systemPrompt's one line leaves to this page: it says when to reach for tet-ctl, this when
 *  not to, and how a missing variable is asked for. Beside the verbs, so nothing is installed into
 *  an agent's configuration and every agent reads it alike. */
function whenToUse(side: ControlSide): string[] {
  return [
    "Leave it alone for files and git, worktrees aside: read the repository and run git yourself.",
    "",
    "Typical flows",
    "  Give work to another agent: tabs-create --agent <id> --prompt <text> answers the tab (its",
    "  tabId); tabs-wait <tab-id> --working, then --stopped, waits for its turn; tabs-output",
    "  <tab-id> reads what it did.",
    "  Answer an agent's question: tabs-output <tab-id> shows it, tabs-keys answers it, or",
    "  tabs-text then tabs-keys <tab-id> enter.",
    "  Work in parallel: worktrees-add <branch>, tabs-create --worktree <key> there, and",
    "  worktrees-agent-merge <branch> from the repository when it is done.",
    // Mentioned only where the env verbs answer (ControlSide.admits).
    ...(admitsVerb(side, "env-request")
      ? [
          "",
          "The token of the account added in TET for the project's host is set already: GITLAB_TOKEN with",
          "GITLAB_HOST, GITHUB_TOKEN, or GITHUB_ENTERPRISE_TOKEN with GH_HOST, and git uses it for that host. A",
          "missing one is added under Accounts in Settings, not as a variable.",
          "Any other token or password you need is an environment variable ($STRIPE_KEY); TET sets the ones it",
          "keeps (env-list) in every tab, over the machine's own. When one is missing, never ask for its",
          "value in the chat: ask the user which way they want, naming every missing variable at once —",
          "  1. in TET: env-request NAME [NAME...] opens TET's dialog for them to type the values; TET",
          "     keeps them. This tab takes them up only once restarted: when the answer says saved, ask the",
          "     user to restart it (Restart in the tab's menu, its session resumed) and wait for that",
          "     before using them.",
          "  2. themselves: setx (Windows) or their shell profile, then TET must be restarted (it hands",
          "     its tabs the environment it started with); a value TET keeps under that name still wins.",
          "When a service refuses one (401, 403) it is wrong or expired: say so and ask the same way;",
          "env-request's dialog overwrites a kept value.",
          "env-request waits for the user: run it with your longest command timeout (10 minutes), or",
          "its dialog closes.",
        ]
      : []),
  ];
}

/** `CONTROL_ENV.host` is set on sbx sessions alone (sbx.ts hands it in as the host to reach), so the
 *  CLI knows its side without asking: a sandboxed agent is listed only the verbs the server answers
 *  it, instead of meeting the refusal one verb at a time. */
function ownSide(): ControlSide {
  return process.env[CONTROL_ENV.host] ? SANDBOX_SIDE : HOST_SIDE;
}

/** The verbs a side is told of: one it refuses is left out (ControlSide.admits). */
function listed(side: ControlSide): ControlVerb[] {
  return CONTROL_VERBS.filter((entry) => !entry.unlisted && side.admits(entry));
}

/** The width a group's verbs are wrapped to. */
const HELP_WIDTH = 100;

/** The names, comma-separated, on indented lines of `HELP_WIDTH`. */
function wrapped(names: string[]): string[] {
  const lines: string[] = [];
  let line = "";
  for (const name of names) {
    if (line !== "" && line.length + name.length + 3 > HELP_WIDTH) {
      lines.push(`  ${line},`);
      line = name;
    } else {
      line = line === "" ? name : `${line}, ${name}`;
    }
  }
  return [...lines, `  ${line}`];
}

/** `help` alone: when to use what, and every verb by its name. What each takes is `help <topic>`'s:
 *  all of it at once is longer than an agent's shell shows of an output. */
function overview(): string {
  const side = ownSide();
  const verbs = listed(side);
  const groups = CONTROL_GROUPS.map((group) => ({
    group,
    names: verbs.filter((entry) => entry.group === group).map((entry) => entry.verb),
  })).filter(({ names }) => names.length > 0);
  return [
    "tet-ctl — control the TET app this terminal runs in",
    "",
    ...whenToUse(side),
    "",
    "The verbs, by group. Before using one, read what it takes and answers:",
    "tet-ctl help <group or verb>..., e.g. tet-ctl help tabs worktrees-add",
    ...groups.flatMap(({ group, names }) => ["", group, ...wrapped(names)]),
    "",
    ...side.limits,
  ].join("\n");
}

/** `help <topic>...`: the usage and summary of each verb named, or of every verb of a group named. */
function details(topics: string[]): string {
  const side = ownSide();
  const verbs = listed(side);
  const entries = topics.flatMap((topic) => {
    const found = verbs.filter((entry) => entry.verb === topic || entry.group === topic);
    if (found.length === 0) {
      const refused = CONTROL_VERBS.some((entry) => !entry.unlisted && (entry.verb === topic || entry.group === topic));
      fail(refused ? `${topic} ${side.refusal}` : `no group or verb: ${topic} (see tet-ctl help)`, EXIT_CODES.usage);
    }
    return found;
  });
  return [...new Set(entries)]
    .flatMap((entry) => [entry.usage, `    ${entry.summary}`, ...(entry.details ?? []).map((line) => `      ${line}`)])
    .join("\n");
}

function fail(message: string, code: number): never {
  process.stderr.write(`tet-ctl: ${message}\n`);
  process.exit(code);
}

/** `verb [positionals...] [--<flag> [value]...]`, the flags those the verb takes (`ControlVerb.flags`). After a bare `--` every
 *  argument is a positional, one starting with `--` too. */
function parse(argv: string[]): { verb: string; args: Record<string, unknown>; entry?: ControlVerb } {
  const [verb, ...rest] = argv;
  if (!verb || verb === HELP_VERB || verb === "--help" || verb === "-h") {
    return { verb: HELP_VERB, args: { topics: rest } };
  }
  const entry = CONTROL_VERBS.find((candidate) => candidate.verb === verb);
  if (!entry) {
    fail(`unknown verb: ${verb} (see tet-ctl help)`, EXIT_CODES.usage);
  }
  const args: Record<string, unknown> = {};
  const positionals: string[] = [];
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === "--") {
      positionals.push(...rest.slice(i + 1));
      break;
    }
    const flag = arg.startsWith("--") ? ownValue<"switch" | "value">(CONTROL_FLAGS, arg.slice(2)) : undefined;
    if (flag !== undefined && !entry.flags?.some((name) => name === arg.slice(2))) {
      fail(`${verb} takes no ${arg}\n\n  ${entry.usage}`, EXIT_CODES.usage);
    }
    if (flag === "switch") {
      args[arg.slice(2)] = true;
    } else if (flag === "value") {
      const value = rest[i + 1];
      if (value === undefined) {
        fail(`${arg} needs a value`, EXIT_CODES.usage);
      }
      args[arg.slice(2)] = value;
      i += 1;
    } else if (arg.startsWith("--")) {
      fail(`unknown option: ${arg} (after --, an argument starting with -- is taken as it is)`, EXIT_CODES.usage);
    } else {
      positionals.push(arg);
    }
  }
  if (positionals.length > entry.positionals.length && !entry.variadic) {
    fail(`too many arguments\n\n  ${entry.usage}`, EXIT_CODES.usage);
  }
  entry.positionals.forEach((name, index) => {
    if (entry.variadic && index === entry.positionals.length - 1) {
      args[name] = positionals.slice(index);
    } else if (positionals[index] !== undefined) {
      args[name] = positionals[index];
    }
  });
  return { verb, args, entry };
}

/** HTTP, one request per connection — why is at `startControlServer` (ctl-server.ts).
 *  `idleMs` gives up on a silent connection. */
function send(host: string, port: number, request: ControlRequest, idleMs?: number): Promise<ControlResponse> {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(request);
    const req = http.request(
      {
        host,
        port,
        method: "POST",
        path: "/",
        headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body), Connection: "close" },
      },
      (res) => {
        res.setEncoding("utf8");
        // A drop mid-answer errors here and would throw unheard; a hook must end quietly.
        res.on("error", reject);
        let buffer = "";
        res.on("data", (chunk: string) => {
          buffer += chunk;
        });
        res.on("end", () => {
          const answer = buffer.trim();
          if (!answer) {
            reject(new Error("TET closed the connection without answering"));
            return;
          }
          try {
            resolve(JSON.parse(answer) as ControlResponse);
          } catch {
            reject(new Error(`not an answer: ${answer}`));
          }
        });
      },
    );
    req.on("error", reject);
    if (idleMs !== undefined) {
      req.setTimeout(idleMs, () => req.destroy(new Error(`TET did not answer within ${idleMs / 1000} s`)));
    }
    req.end(body);
  });
}

/**
 * A hook's wait on a stalled app: the agent's turn waits on its hook, which must not hold it for
 * good. Given up on, it answers nothing.
 */
const HOOK_IDLE_MS = 10_000;

/** The server comes up with the workspace, after the terminal may (and after `app-restart`). */
const CONNECT_RETRY_MS = 5000;
const CONNECT_RETRY_GAP_MS = 250;

/** Retries only while nothing listens yet. */
async function sendWhenUp(host: string, port: number, request: ControlRequest, idleMs?: number): Promise<ControlResponse> {
  const deadline = Date.now() + CONNECT_RETRY_MS;
  for (;;) {
    try {
      return await send(host, port, request, idleMs);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ECONNREFUSED" || Date.now() >= deadline) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, CONNECT_RETRY_GAP_MS));
    }
  }
}

/** A hook pipes its JSON and closes stdin; a TTY (run by hand) would block forever. */
async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) {
    return "";
  }
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function main(): Promise<void> {
  const { verb, args, entry } = parse(process.argv.slice(2));
  if (verb === HELP_VERB) {
    const topics = args.topics as string[];
    process.stdout.write((topics.length === 0 ? overview() : details(topics)) + "\n");
    return;
  }
  // A hook never fails and prints nothing of its own: Claude Code appends UserPromptSubmit's stdout
  // to the prompt and can hold it back on failure; Codex parses its Stop hook's stdout as JSON.
  const quiet = entry?.stdout === true;
  if (entry?.stdin) {
    args.payload = await readStdin();
  }
  const portVar = process.env[CONTROL_ENV.port];
  const token = process.env[CONTROL_ENV.token];
  if (!portVar || !token) {
    if (quiet) {
      return;
    }
    fail("not inside a TET terminal (TET_CONTROL_PORT is not set)", EXIT_CODES.internal);
  }
  const request: ControlRequest = {
    token,
    verb,
    args,
    caller: {
      projectId: process.env[CONTROL_ENV.projectId],
      worktree: process.env[CONTROL_ENV.worktree] || undefined,
      tabId: process.env[CONTROL_ENV.tabId],
    },
    // Started when the hook fired, which orders turn reports.
    at: Date.now(),
  };
  let response: ControlResponse;
  try {
    response = await sendWhenUp(process.env[CONTROL_ENV.host] || CONTROL_HOST, Number(portVar), request, quiet ? HOOK_IDLE_MS : undefined);
  } catch (error) {
    if (quiet) {
      return;
    }
    fail(`could not reach TET: ${errorMessage(error)}`, EXIT_CODES.internal);
  }
  if (!response.ok) {
    if (quiet) {
      return;
    }
    const { code, message } = response.error;
    // A code of a newer TET, unknown to this CLI, is a usage error.
    fail(message, ERROR_EXIT_CODES[code] ?? EXIT_CODES.usage);
  }
  if (quiet) {
    const answer = (response.result as { stdout?: unknown } | null)?.stdout;
    process.stdout.write(typeof answer === "string" ? answer : "");
    return;
  }
  process.stdout.write(JSON.stringify(response.result, null, 2) + "\n");
}

void main();
