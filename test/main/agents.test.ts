import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as http from "node:http";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { HOST_SIDE, SANDBOX_SIDE } from "../../src/shared/ctl-side";
import * as esbuild from "esbuild";
import { PLATFORM } from "../../src/main/util/host-platform";
import { setupClaudeHooks } from "../../src/main/agents/claude/hooks";
import { hookTrustedHash, setupCodexHooks } from "../../src/main/agents/codex/hooks";
import { antigravityHookReply, antigravitySessionId, setupAntigravityHooks } from "../../src/main/agents/antigravity/hooks";
import { hookSessionId, hookToolCall } from "../../src/main/agents/hook-payload";
import { piStopCutShort, renderPiExtension, writePiExtension } from "../../src/main/agents/pi/extension";
import { systemPrompt } from "../../src/main/agents/system-prompt";
import { createByteThresholdCheck } from "../../src/main/agents/cli-ready";
import { HOST_TARGET, SANDBOX_TARGET } from "../../src/main/agents/hook-target";
import { checkAgentInstalled } from "../../src/main/agents/install-check";
import { CONTROL_ENV, type ControlRequest } from "../../src/shared/ctl";
import { eventually, tempDir, withEnv, withEnvAsync } from "../helpers";
import {
  augmentAgentPath,
  mergePath,
  npmGlobalPrefix,
  parseShellPath,
  shellInvocation,
  win32AgentDirs,
} from "../../src/main/agents/agent-path";
import { agentsMoved, homeEnvOf, homesOf, listAskModels, removeAllSessions, SANDBOXED_AGENTS, withAgentHomes } from "../../src/main/agents";
import { agentEnv, agentHomes, setAgentHomes } from "../../src/main/agents/homes";
import type { AgentDefinition, AgentPaths } from "../../src/main/agents/agent";
import { askAgent } from "../../src/main/agents/ask";
import { claudeAgent } from "../../src/main/agents/claude";
import type { AskModel } from "../../src/shared/types/agents";
import { answerFrom } from "../../src/main/agents/suggest";
import { piModelsFrom } from "../../src/main/agents/pi/models";

/** The agents' own pieces: hooks, readiness, the version check, PATH, the system prompt, asking. */

/**
 * A stand-in control server plus a tab's environment, for pi's generated extension to report to.
 * Reports are fire-and-forget, so a test waits for them.
 */
async function controlChannel(): Promise<{ reports: ControlRequest[]; close: () => Promise<void> }> {
  const reports: ControlRequest[] = [];
  const server = http.createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => (body += chunk));
    request.on("end", () => {
      reports.push(JSON.parse(body) as ControlRequest);
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ ok: true, result: { stdout: "{}" } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  process.env[CONTROL_ENV.port] = String((server.address() as { port: number }).port);
  process.env[CONTROL_ENV.token] = "test-token";
  process.env[CONTROL_ENV.projectId] = "p1";
  process.env[CONTROL_ENV.tabId] = "tab-1";
  // Not a worktree's tab, nor a sandbox's, whatever tab the tests run in.
  delete process.env[CONTROL_ENV.worktree];
  delete process.env[CONTROL_ENV.host];
  return {
    reports,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function reported(reports: ControlRequest[]): string[] {
  return reports.map((report) => String(report.args.event));
}

describe("Claude Code's hooks", () => {
  const hooksOf = (idleReminder: boolean): Record<string, { matcher?: string; hooks: { command: string }[] }[]> => {
    const agentDir = tempDir("tet-claude-hooks-");
    const paths: AgentPaths = { agentDir, idleReminder, theme: { kind: "dark" } as AgentPaths["theme"] };
    const args = setupClaudeHooks(paths);
    const settings = JSON.parse(fs.readFileSync(args[args.indexOf("--settings") + 1], "utf8")) as { hooks: ReturnType<typeof hooksOf> };
    return settings.hooks;
  };

  it("report a question when its tool starts, a permission when its dialog opens, and the answer when a tool ends or fails", () => {
    const hooks = hooksOf(false);
    assert.deepEqual(
      [hooks.PreToolUse, hooks.PermissionRequest, hooks.PostToolUse, hooks.PostToolUseFailure].map((groups) =>
        groups.map((group) => [group.matcher, group.hooks[0].command]),
      ),
      [
        [["AskUserQuestion", "tet-ctl hook question"]],
        [[undefined, "tet-ctl hook permission"]],
        [[undefined, "tet-ctl hook answered"]],
        [[undefined, "tet-ctl hook answered"]],
      ],
    );
  });

  it("report a turn's end, and a turn an API error ended or one cut short, for which Stop never fires", () => {
    const hooks = hooksOf(false);
    assert.deepEqual(
      [hooks.Stop, hooks.StopFailure, hooks.Interrupt].map((groups) => groups.map((group) => [group.matcher, group.hooks[0].command])),
      [[[undefined, "tet-ctl hook stop"]], [[undefined, "tet-ctl hook stop-failure"]], [[undefined, "tet-ctl hook stop"]]],
    );
  });

  it("register the idle reminder only when it is wanted", () => {
    const matchers = (idleReminder: boolean): (string | undefined)[] => hooksOf(idleReminder).Notification.map((group) => group.matcher);
    assert.deepEqual(matchers(false), ["elicitation_dialog"]);
    assert.deepEqual(matchers(true), ["elicitation_dialog", "idle_prompt"]);
  });
});

describe("Codex's hook trust", () => {
  // Codex's own hash (codex/hooks.ts): a change here brings back the "Hooks need review" screen.
  it("hashes the normalized hook the way Codex does", () => {
    assert.equal(hookTrustedHash("stop", "sh /tet/stop.sh"), "sha256:a6f28d9f053daa55c22c826e6aa4ad6ef89ae292a27d171ce959231dd740be62");
    assert.equal(
      hookTrustedHash("pre_tool_use", "sh /tet/q.sh", "request_user_input"),
      "sha256:dea00f0554ef543a061c8aa314c4ffa0ab80a87ea327479fb17378136dcebb24",
    );
    assert.notEqual(hookTrustedHash("stop", "sh /tet/stop.sh"), hookTrustedHash("stop", "sh /tet/stop.sh", "x"));
    // Interrupt's default timeout differs from the others': the hook states its own, hashed with
    // it.
    assert.equal(
      hookTrustedHash("interrupt", "sh /tet/stop.sh", undefined, 3),
      "sha256:e5abbe3f986637852b1ffbb9549f35e3781c3b7b09ac2dc6948e91244c569fa3",
    );
  });

  it("hands every hook in as one TOML value with its trust entry, quoted literally", () => {
    const args = setupCodexHooks();
    const hooks = args[args.indexOf("-c") + 1];
    assert.match(hooks, /^hooks=\{SessionStart=\[/);
    for (const event of ["UserPromptSubmit", "Stop", "Interrupt", "PermissionRequest", "PreToolUse", "PostToolUse"]) {
      assert.ok(hooks.includes(`${event}=[`), event);
    }
    assert.deepEqual(
      hooks.match(/matcher='[^']*'/g),
      ["matcher='request_user_input|request_user_input_async'"],
      "both question tools, exactly; the answer's hook runs on every tool",
    );
    assert.deepEqual(hooks.match(/timeout=\d+/g), ["timeout=3"], "only Interrupt states one");
    assert.match(hooks, /Interrupt=\[\{hooks=\[\{type='command',command='[^']*tet-ctl hook stop',timeout=3\}\]\}\]/);
    const trusted = hooks.match(/trusted_hash='sha256:[0-9a-f]{64}'/g) ?? [];
    assert.equal(trusted.length, 7, "one per event, each its own handler");
    assert.ok(!args.some((arg) => arg.startsWith("hooks.")), "one value, never key paths");
  });

  it("registers one plain tet-ctl call per event, host and sandbox alike", () => {
    for (const target of [HOST_TARGET, SANDBOX_TARGET]) {
      const hooks = setupCodexHooks(target)[1];
      for (const event of ["session-start", "prompt-submit", "stop", "permission", "question", "answered"]) {
        assert.ok(hooks.includes(`command='tet-ctl hook ${event}'`), `${event} on ${target.posix ? "posix" : "win32"}`);
      }
      // No host path in a sandbox's trust key, and nothing written.
      assert.match(hooks, target.posix ? /'\/<session-flags>\/config\.toml:/ : /'C:\\<session-flags>\\config\.toml:/);
    }
  });
});

describe("Antigravity's hooks", () => {
  it("lie in TET's folder, pointed at by the arguments", () => {
    const agentDir = tempDir("tet-antigravity-hooks-");
    assert.deepEqual(setupAntigravityHooks(agentDir), ["--add-dir", agentDir]);
    const { tet } = JSON.parse(fs.readFileSync(path.join(agentDir, ".agents", "hooks.json"), "utf8")) as {
      tet: Record<string, { command: string }[]>;
    };
    assert.deepEqual(
      Object.entries(tet).map(([event, [entry]]) => [event, entry.command]),
      [
        ["SessionStart", "tet-ctl hook session-start"],
        ["PreInvocation", "tet-ctl hook prompt-submit"],
      ],
    );
  });

  it("name the conversation, a subagent's the one it works for", () => {
    assert.equal(antigravitySessionId('{"conversationId":"c1","rootConversationId":"c1"}'), "c1");
    assert.equal(antigravitySessionId('{"conversationId":"c2","rootConversationId":"c1"}'), "c1");
    assert.equal(antigravitySessionId('{"conversationId":"c1"}'), "c1");
    assert.equal(antigravitySessionId("not json"), undefined);
  });

  it("answer with TET's system prompt once", () => {
    const reply = JSON.parse(antigravityHookReply("session-start", HOST_SIDE)) as { injectSteps: unknown[] };
    assert.deepEqual(reply.injectSteps, [{ systemMessage: { systemMessage: systemPrompt(HOST_SIDE) } }]);
    assert.equal(antigravityHookReply("prompt-submit", HOST_SIDE), "{}");
  });
});

describe("session readiness checks", () => {
  it("counts plain bytes across chunks", () => {
    const ready = createByteThresholdCheck(10);
    assert.equal(ready("12345"), false);
    assert.equal(ready("12345"), false);
    assert.equal(ready("1"), true);
  });
});

/**
 * The check runs before the workspace opens (requirements.ts), so it must answer for anything it
 * spawns. Each case hangs forever on the stdio Node gives a spawn by default.
 */
describe("an agent's version check", () => {
  /** node standing in for the agent, `script` its `--version`. */
  const check = (script: string): Promise<boolean> => checkAgentInstalled(process.execPath, ["-e", script], os.tmpdir());

  it("answers for a program that reads stdin, rather than waiting for input nobody sends", async () => {
    // An interactive shim, a login prompt, cmd.exe's "Terminate batch job (Y/N)?": with stdin left
    // open it reads forever; closed, it sees EOF at once.
    assert.equal(await check('process.stdin.on("end", () => process.exit(0)); process.stdin.resume();'), true);
  });

  it("answers for a program that prints more than a pipe holds", async () => {
    // Nothing reads the output, so a piped stdout fills and blocks the child mid-write.
    assert.equal(await check(`process.stdout.write("x".repeat(${4 * 1024 * 1024})); process.exit(0);`), true);
  });

  it("gives up on a program that never exits, counting it as missing", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let answer: boolean | undefined;
    const checked = check("setInterval(() => undefined, 1000);").then((installed) => (answer = installed));
    t.mock.timers.tick(9_999);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(answer, undefined, "still waited for");
    t.mock.timers.tick(1);
    assert.equal(await checked, false);
  });
});

describe("the session a hook report names", () => {
  // Trimmed from what the real hooks write to stdin.
  it("is read off Claude Code's and Codex's payloads alike", () => {
    const claude = `{"session_id":"e1ddb9cf-df0f-40b3-82b2-1343910fc3e4","transcript_path":"C:\\\\x.jsonl","hook_event_name":"UserPromptSubmit","prompt":"ok"}`;
    const codex = `{"session_id":"01a09f45-f0d2-74e1-be90-a8f79f43cb7e","turn_id":"01a09f45-f15d-77e1-b1d3-5375a8ce98d5","hook_event_name":"Stop"}`;
    assert.equal(hookSessionId(claude), "e1ddb9cf-df0f-40b3-82b2-1343910fc3e4");
    assert.equal(hookSessionId(codex), "01a09f45-f0d2-74e1-be90-a8f79f43cb7e");
    for (const nothing of ["", "{}", "null", "not json", `{"session_id":"  "}`, `{"session_id":7}`]) {
      assert.equal(hookSessionId(nothing), undefined, nothing);
    }
  });
});

describe("the tool call a hook report names", () => {
  it("reads alike in the report that asks and the one that follows the run", () => {
    // Claude Code: the same `tool_input` at the dialog and after the run.
    const claudeAsk = `{"hook_event_name":"PermissionRequest","tool_name":"PowerShell","tool_input":{"command":"echo hi","description":"Write hi"}}`;
    const claudeRan = `{"hook_event_name":"PostToolUse","tool_name":"PowerShell","tool_use_id":"t","tool_input":{"command":"echo hi","description":"Write hi"},"tool_response":{}}`;
    const claudeFailed = `{"hook_event_name":"PostToolUseFailure","tool_name":"PowerShell","tool_use_id":"t","tool_input":{"command":"echo hi","description":"Write hi"},"error":"Exit code 3","is_interrupt":false}`;
    // Codex: a description beside the command at the dialog only.
    const codexAsk = `{"hook_event_name":"PermissionRequest","tool_name":"Bash","tool_input":{"command":"echo hi","description":"May I?"}}`;
    const codexRan = `{"hook_event_name":"PostToolUse","tool_name":"Bash","tool_use_id":"t","tool_input":{"command":"echo hi"}}`;
    assert.equal(hookToolCall(claudeAsk), hookToolCall(claudeRan));
    assert.equal(hookToolCall(claudeAsk), hookToolCall(claudeFailed));
    assert.equal(hookToolCall(codexAsk), hookToolCall(codexRan));
    assert.ok(hookToolCall(claudeAsk));
  });

  it("differs for another command, another file, another tool and a subagent's call", () => {
    const call = (tool: string, input: object, agent?: string) =>
      hookToolCall(JSON.stringify({ tool_name: tool, tool_input: input, agent_id: agent }));
    const base = call("Bash", { command: "echo hi" });
    assert.notEqual(call("Bash", { command: "echo other" }), base);
    assert.notEqual(call("Read", { command: "echo hi" }), base);
    assert.notEqual(call("Bash", { command: "echo hi" }, "a1"), base, "a subagent's");
    assert.notEqual(call("Write", { file_path: "a.txt" }), call("Write", { file_path: "b.txt" }));
  });

  it("is none for a payload naming no tool", () => {
    for (const nothing of ["", "{}", "null", "not json", `{"tool_name":" "}`, `{"tool_name":7}`]) {
      assert.equal(hookToolCall(nothing), undefined, nothing);
    }
  });
});

describe("TET's system prompt", () => {
  // It crosses cmd.exe and `sbx run`, safe only as a plain line (system-prompt.ts).
  it("stays one line of letters, digits and plain punctuation", () => {
    for (const side of [HOST_SIDE, SANDBOX_SIDE]) {
      assert.match(systemPrompt(side), /^[A-Za-z0-9 .,;:'_-]+$/);
    }
  });
});

describe("pi's extension", () => {
  // pi exits outright on an extension that does not compile.
  it("compiles as TypeScript", () => {
    assert.doesNotThrow(() => esbuild.transformSync(renderPiExtension(), { loader: "ts" }));
  });

  it("reports both ends of a turn and of a question", async () => {
    const dir = tempDir("tet-pi-ext-");
    const channel = await controlChannel();
    try {
      const source = renderPiExtension();
      const compiled = path.join(dir, "tet.js");
      fs.writeFileSync(compiled, esbuild.transformSync(source, { loader: "ts", format: "cjs" }).code);
      const handlers: Record<string, (event: unknown, ctx: unknown) => unknown> = {};
      (createRequire(__filename)(compiled) as { default: (pi: unknown) => void }).default({
        on: (event: string, handler: (event: unknown, ctx: unknown) => unknown) => {
          handlers[event] = handler;
        },
      });

      assert.equal(handlers.before_agent_start, undefined, "the system prompt comes from pi's own flag");
      const ctx = { sessionManager: { getSessionId: () => "019eba31-566c-7911-bf09-14afe53d7c36" } };
      handlers.agent_start({}, ctx);
      handlers.agent_settled({}, ctx);
      handlers.ui_prompt_start({}, {});
      handlers.ui_prompt_end({}, {});
      // Escape: the same end of a turn, reported as the one the user cut short.
      handlers.agent_settled({ aborted: true }, ctx);
      await eventually("all five reported", () => channel.reports.length === 5, 3000);
      assert.deepEqual(reported(channel.reports), ["prompt-submit", "stop", "permission", "answered", "stop"]);
      // The tab is the address; the session goes along to bind the tab to it.
      assert.deepEqual(channel.reports[0].caller, { projectId: "p1", tabId: "tab-1" });
      assert.equal(hookSessionId(String(channel.reports[0].args.payload)), "019eba31-566c-7911-bf09-14afe53d7c36");
      assert.equal(hookSessionId(String(channel.reports[2].args.payload)), undefined, "a context without a session");
      assert.equal(piStopCutShort(String(channel.reports[1].args.payload)), false, "a run that settled on its own");
      assert.equal(piStopCutShort(String(channel.reports[4].args.payload)), true, "the one the user cut short");
      assert.equal(channel.reports[0].verb, "hook");
      // Reports race; TET orders them by the time each carries.
      assert.ok(
        channel.reports.every((report) => typeof report.at === "number" && report.at > 0),
        "every report says when it was made",
      );
      // A worktree's tab: its token is made with the key, so a report without it is refused.
      process.env[CONTROL_ENV.worktree] = "k1";
      handlers.agent_start({}, ctx);
      await eventually("the worktree's report", () => channel.reports.length === 6, 3000);
      assert.deepEqual(channel.reports[5].caller, { projectId: "p1", worktree: "k1", tabId: "tab-1" });
    } finally {
      delete process.env[CONTROL_ENV.worktree];
      await channel.close();
    }
  });

  // Written on the host, read inside a container too, so nothing in it may depend on where it runs.
  it("writes one file that reads the channel from its environment", () => {
    const agentDir = tempDir("tet-pi-sbx-");
    const file = writePiExtension(agentDir);
    const source = fs.readFileSync(file, "utf8");

    assert.equal(file, path.join(agentDir, "tet", "index.ts"), "pi lists it by its folder's name");
    assert.deepEqual(fs.readdirSync(path.join(agentDir, "tet")), ["index.ts"], "no notify script, no marker directories");
    assert.ok(source.includes(JSON.stringify(CONTROL_ENV)), "the channel is read from the environment, not baked in");
  });
});

describe("the agent PATH", () => {
  it("appends only new directories, keeps order, and leaves an unchanged PATH alone", () => {
    assert.equal(mergePath("/a:/b", ["/c", "/b"], ":"), "/a:/b:/c", "the new one added, the present one not");
    assert.equal(mergePath("/a:/b", ["/b", "/a"], ":"), "/a:/b", "all present — the very same string");
    assert.equal(mergePath("", ["/a"], ":"), "/a", "an empty PATH takes the addition alone, no leading delimiter");
    assert.equal(mergePath("/a", [], ":"), "/a", "nothing to add");
    // On unix the shell's PATH is the base, so its node comes before the distro's.
    assert.equal(mergePath("/nvm/bin:/usr/bin", "/usr/bin:/usr/local/bin".split(":"), ":"), "/nvm/bin:/usr/bin:/usr/local/bin");
  });

  it("asks a Bourne shell as login and interactive, and csh the one way it allows", () => {
    assert.equal(shellInvocation("/bin/zsh")[0], "-ilc");
    assert.match(shellInvocation("/bin/zsh")[1], /^command printf/);
    assert.equal(shellInvocation("/bin/tcsh")[0], "-ic");
    assert.match(shellInvocation("/bin/tcsh")[1], /^printf/);
  });

  it("reads a moved npm prefix from the environment before ~/.npmrc, and nothing from neither", () => {
    assert.equal(npmGlobalPrefix({ NPM_CONFIG_PREFIX: "D:\\env" }, "prefix=D:\\rc"), "D:\\env");
    assert.equal(npmGlobalPrefix({}, "registry=https://x\r\n  prefix = D:\\rc  \r\n"), "D:\\rc");
    assert.equal(npmGlobalPrefix({ HOME: "D:\\h" }, "prefix=${HOME}\\npm"), "D:\\h\\npm", "expanded as npm expands it");
    assert.equal(npmGlobalPrefix({}, "prefix=${GONE}\\npm"), "${GONE}\\npm", "an unset variable stays, as in npm");
    assert.equal(npmGlobalPrefix({}, undefined), undefined);
  });

  it("reads the PATH the login shell printed between the markers, ignoring the noise around it", () => {
    assert.equal(parseShellPath("motd\n__TET_PATH_START__/usr/bin:/opt/bin__TET_PATH_END__\n"), "/usr/bin:/opt/bin");
    assert.equal(parseShellPath("a login banner with no markers"), undefined);
  });

  it("names npm's reported prefix, the manager roots from the environment, and the fixed shim dirs", () => {
    const j = (...p: string[]): string => p.join(path.sep);
    // Every manager's variable, plus npm's reported (moved) prefix.
    const full = win32AgentDirs(
      {
        APPDATA: j("C:", "u", "AppData", "Roaming"),
        LOCALAPPDATA: j("C:", "u", "AppData", "Local"),
        USERPROFILE: j("C:", "u"),
        NVM_SYMLINK: j("C:", "nvm", "node"),
        VOLTA_HOME: j("C:", "volta"),
        SCOOP: j("C:", "scoop"),
      },
      j("D:", "npm-global"),
    );
    assert.deepEqual(full, [
      j("D:", "npm-global"),
      j("C:", "u", "AppData", "Roaming", "npm"),
      j("C:", "nvm", "node"),
      j("C:", "volta", "bin"),
      j("C:", "scoop", "shims"),
      j("C:", "u", "AppData", "Local", "Microsoft", "WinGet", "Links"),
      j("C:", "u", "AppData", "Local", "DockerSandboxes", "bin"),
      j("C:", "u", "AppData", "Local", "agy", "bin"),
    ]);
    // Nothing exported, no npm answer: the managers' default roots.
    const defaults = win32AgentDirs({ APPDATA: j("C:", "Roaming"), LOCALAPPDATA: j("C:", "Local"), USERPROFILE: j("C:", "u") }, undefined);
    assert.deepEqual(defaults, [
      j("C:", "Roaming", "npm"),
      j("C:", "Local", "Volta", "bin"),
      j("C:", "u", "scoop", "shims"),
      j("C:", "Local", "Microsoft", "WinGet", "Links"),
      j("C:", "Local", "DockerSandboxes", "bin"),
      j("C:", "Local", "agy", "bin"),
    ]);
    // No empty entries.
    assert.deepEqual(win32AgentDirs({}, undefined), []);
  });

  // The login shell is interactive, and such a shell ignores SIGTERM: the timeout must not rely on
  // it, or the requirements check waits forever and the app never opens.
  it(
    "gives up on a login shell that ignores being asked to stop",
    { skip: PLATFORM.agentDirsKnown && "posix only", timeout: 30_000 },
    async () => {
      const dir = tempDir("tet-shell-");
      const shell = path.join(dir, "hanging-shell");
      // Blocks in the shell itself, with no child to kill in its place.
      fs.writeFileSync(shell, ["#!/bin/sh", 'trap "" TERM', "read ignored", ""].join("\n"), { mode: 0o755 });
      const pathBefore = process.env.PATH;
      const started = Date.now();
      await withEnvAsync({ SHELL: shell }, () => augmentAgentPath());
      const took = Date.now() - started;
      assert.ok(took < 20_000, `it waited ${took}ms on a shell it had given up on`);
      assert.equal(process.env.PATH, pathBefore, "a shell that answered nothing changes nothing");
    },
  );
});

describe("the agents' homes kept in TET", () => {
  it("are told from the other variables by the agent's own name, in any case where names ignore it", () => {
    for (const name of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "PI_CODING_AGENT_DIR"]) {
      assert.equal(homeEnvOf(name), name);
      assert.equal(homeEnvOf(name.toLowerCase()), PLATFORM.envNamesIgnoreCase ? name : undefined);
    }
    assert.equal(homeEnvOf("GITLAB_TOKEN"), undefined);
  });

  it("are absolute paths, the home folder's ~ expanded, and none where the value is blank", () => {
    assert.deepEqual(
      homesOf({ CLAUDE_CONFIG_DIR: " ~/.claude-work ", CODEX_HOME: "relative", PI_CODING_AGENT_DIR: " ", GITLAB_TOKEN: "t" }),
      { CLAUDE_CONFIG_DIR: path.join(os.homedir(), ".claude-work"), CODEX_HOME: path.resolve("relative") },
    );
  });

  it("are each project's own", () => {
    setAgentHomes("work", { CODEX_HOME: "/work" });
    setAgentHomes("private", { CODEX_HOME: "/private" });
    assert.deepEqual(agentHomes("work"), { CODEX_HOME: "/work" });
    assert.deepEqual(agentHomes("private"), { CODEX_HOME: "/private" });
    assert.deepEqual(agentHomes("another"), {});
  });

  it("reach a tab as its project opened with them, whatever was saved or removed since", () => {
    const homes = { CODEX_HOME: "/opened" };
    assert.deepEqual(withAgentHomes(homes, { GITLAB_TOKEN: "t", CODEX_HOME: "/saved", CLAUDE_CONFIG_DIR: "/saved" }), {
      GITLAB_TOKEN: "t",
      CODEX_HOME: "/opened",
    });
    assert.deepEqual(withAgentHomes(homes, {}), { CODEX_HOME: "/opened" });
  });

  it("move an agent by the folder, one no longer set to the machine's or the agent's default", async () => {
    const home = tempDir("tet-home-");
    const own = path.join(os.homedir(), ".codex");
    await withEnvAsync({ CLAUDE_CONFIG_DIR: undefined, CODEX_HOME: undefined, PI_CODING_AGENT_DIR: undefined }, async () => {
      assert.deepEqual(agentsMoved({}, {}), []);
      assert.deepEqual(agentsMoved({}, { CODEX_HOME: home }), ["codex"]);
      assert.deepEqual(agentsMoved({ CODEX_HOME: home, CLAUDE_CONFIG_DIR: home }, { CLAUDE_CONFIG_DIR: home }), ["codex"]);
      assert.deepEqual(agentsMoved({ CODEX_HOME: home }, { CODEX_HOME: path.join(home, "x", "..") }), [], "another spelling");
      assert.deepEqual(agentsMoved({ CODEX_HOME: own }, {}), [], "the default spelled out");
    });
    await withEnvAsync({ CODEX_HOME: home }, async () => {
      assert.deepEqual(agentsMoved({ CODEX_HOME: home }, {}), [], "the machine's");
    });
  });

  it("are all gone through for a deleted worktree's sessions, each folder once", async () => {
    const homes = [tempDir("tet-home-"), tempDir("tet-home-")];
    const cwd = tempDir("tet-worktree-");
    const transcripts = homes.map((home, index) => {
      const dir = path.join(home, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `s${index}.jsonl`);
      fs.writeFileSync(file, `${JSON.stringify({ type: "user", origin: { kind: "human" }, message: { content: "p" } })}\n`);
      return file;
    });
    const none = tempDir("tet-home-");
    await withEnvAsync({ CLAUDE_CONFIG_DIR: none, CODEX_HOME: none, PI_CODING_AGENT_DIR: none }, () =>
      removeAllSessions(cwd, [{}, ...[...homes, homes[0]].map((home) => ({ CLAUDE_CONFIG_DIR: home }))]),
    );
    assert.deepEqual(
      transcripts.map((file) => fs.existsSync(file)),
      [false, false],
    );
  });

  it("give a sandbox no skills, which come from the machine's", () => {
    const home = tempDir("tet-home-");
    withEnv({ CLAUDE_CONFIG_DIR: home, CODEX_HOME: home, PI_CODING_AGENT_DIR: home }, () => {
      for (const agent of SANDBOXED_AGENTS) {
        assert.equal(agent.sandbox.skills().skills[0].host, path.join(home, "skills"), agent.id);
      }
    });
  });
});

describe("a background agent question", () => {
  it("arrives on stdin and returns trimmed stdout", async () => {
    const script = [
      "let input = '';",
      "process.stdin.setEncoding('utf8');",
      "process.stdin.on('data', chunk => input += chunk);",
      "process.stdin.on('end', () => process.stdout.write('  ' + input.toUpperCase() + '  '));",
    ].join(" ");
    assert.equal(await askAgent(os.tmpdir(), process.execPath, process.env, ["-e", script], "first\nsecond"), "FIRST\nSECOND");
  });

  it("is asked with the variables kept in TET, over the machine's", async () => {
    const asked = (variables: Record<string, string>): Promise<string> =>
      askAgent(os.tmpdir(), process.execPath, agentEnv(variables), ["-e", "process.stdout.write(process.env.TET_TEST_ASKED)"], "question");
    await withEnvAsync({ TET_TEST_ASKED: "machine" }, async () => {
      assert.equal(await asked({ TET_TEST_ASKED: "kept" }), "kept");
      assert.equal(await asked({}), "machine");
      const otherCase = await asked({ tet_test_asked: "kept" });
      assert.equal(otherCase, PLATFORM.envNamesIgnoreCase ? "kept" : "machine", "as the machine compares names");
    });
  });

  it("refuses what a failing CLI printed, as a usage limit says it on stdout", async () => {
    const script = 'process.stdout.write("You\'ve hit your limit"); process.exitCode = 1;';
    await assert.rejects(askAgent(os.tmpdir(), process.execPath, process.env, ["-e", script], "question"), /You've hit your limit/);
  });
});

describe("pi's model listing", () => {
  it("reads each row of its table as provider/model", () => {
    const output = [
      "provider    model                            context  max-out  thinking  images",
      "openrouter  ~anthropic/claude-sonnet-latest  1M       128K     yes       yes   ",
      "anthropic   claude-haiku                     200K     64K      yes       yes   ",
      "",
    ].join("\n");
    assert.deepEqual(piModelsFrom(output), [{ id: "openrouter/~anthropic/claude-sonnet-latest" }, { id: "anthropic/claude-haiku" }]);
  });

  it("lists nothing without its table", () => {
    assert.deepEqual(piModelsFrom("No models available. Set an API key.\n"), []);
  });
});

describe("a suggested commit message", () => {
  const commitMessageFrom = (reply: string): string => answerFrom(reply, "commit");

  it("keeps a message of several lines whole", () => {
    assert.equal(
      commitMessageFrom("<commit>\nfix terminal focus\n\nrefit after a drag\n</commit>"),
      "fix terminal focus\n\nrefit after a drag",
    );
  });

  it("ignores what the agent says around its answer", () => {
    const reply = "Let me look at the subjects first.\n<commit>\n add commit suggestions \n</commit>\nDone.";
    assert.equal(commitMessageFrom(reply), "add commit suggestions");
  });

  it("takes the last answer when the instruction was echoed before it", () => {
    assert.equal(commitMessageFrom("Between <commit> and </commit>:\n<commit>add commit suggestions</commit>"), "add commit suggestions");
  });

  it("rejects an answer without tags or with an empty one", () => {
    assert.equal(commitMessageFrom("fix terminal focus"), "");
    assert.equal(commitMessageFrom("<commit>\n</commit>"), "");
  });
});

describe("a suggested pull or merge request", () => {
  it("takes the title and description between their tags, which hold a hyphen", () => {
    assert.equal(
      answerFrom("<change-request>\nreload an issue's fields\n\nReads them on open.\n</change-request>", "change-request"),
      "reload an issue's fields\n\nReads them on open.",
    );
  });

  it("is no commit message, nor is a commit message one", () => {
    assert.equal(answerFrom("<commit>fix terminal focus</commit>", "change-request"), "");
    assert.equal(answerFrom("<change-request>fix terminal focus</change-request>", "commit"), "");
  });
});

describe("the models the commit prompt offers", () => {
  /** An agent asking through `executable`, whose model listing is `models`. */
  const asking = (executable: string, models?: () => Promise<AskModel[]>): AgentDefinition => ({
    ...claudeAgent,
    displayName: "Fake",
    executable: () => executable,
    ask: models ? { args: [], modelArgs: () => [], models } : undefined,
  });

  it("are the agent's own where it is installed", async () => {
    const models = [{ id: "m1" }];
    assert.deepEqual(
      await listAskModels(
        asking(process.execPath, async () => models),
        os.tmpdir(),
        process.env,
      ),
      { models },
    );
  });

  it("are none, with why, from an agent not installed", async () => {
    const missing = path.join(tempDir("tet-ask-models-"), "no-such-agent");
    const result = await listAskModels(
      asking(missing, async () => [{ id: "m1" }]),
      os.tmpdir(),
      process.env,
    );
    assert.deepEqual(result.models, []);
    assert.match(result.error ?? "", /Fake is not installed/);
  });

  it("are none, with the listing's own words, where it fails", async () => {
    const result = await listAskModels(
      asking(process.execPath, () => Promise.reject(new Error("catalog down"))),
      os.tmpdir(),
      process.env,
    );
    assert.deepEqual(result.models, []);
    assert.match(result.error ?? "", /Could not list Fake's models: catalog down/);
  });

  it("are none, without an error, from an agent that cannot ask", async () => {
    assert.deepEqual(await listAskModels(asking(process.execPath), os.tmpdir(), process.env), { models: [] });
  });
});
