import * as assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";
import { SANDBOXED_AGENTS } from "../../src/main/agents";
import type { AgentDefinition, AgentSessionInfo } from "../../src/main/agents/agent";
import { askAgent } from "../../src/main/agents/ask";
import { claudeAgent } from "../../src/main/agents/claude";
import { prepareSbxRun, readSandboxHosts, readSandboxPorts, sandboxName } from "../../src/main/sbx/sbx";
import { readSbxVersion, runSbx, SBX_VERIFIED_VERSION } from "../../src/main/sbx/sbx-cli";
import { ensureRunning, pathMountSpecs } from "../../src/main/sbx/sbx-mounts";
import { parseFilesystemRules } from "../../src/main/sbx/sbx-policy";
import { saveSbxSettings } from "../../src/main/sbx/sbx-save";
import { listSandboxes } from "../../src/main/sbx/sbx-status";
import { readSbxSettings, writeSbxSettings } from "../../src/main/store/tet-json";
import { toContainerPath } from "../../src/main/agents/hook-target";
import { resolveCommand } from "../../src/main/util/process";
import type { ControlEvent } from "../../src/shared/ctl";
import type { AgentId } from "../../src/shared/types/agents";
import type { Project } from "../../src/shared/types/project";
import { EMPTY_SBX_SETTINGS, EMPTY_SBX_SKILLS, type SbxPort, type SbxProjectSettings } from "../../src/shared/types/sbx";
import type { TabDescriptor } from "../../src/shared/types/terminals";
import { eventually, sleep, startApp, stopApp, tempDir, tetCtl, type TestApp } from "../helpers";

/**
 * The agents' CLIs and sbx as installed on this machine, driven the way TET drives them — what the
 * AgentDefinitions, sbx.ts and the sbx-*.ts beside it rely on. Run it before relying on an update.
 *
 * Only on a machine where they are installed and signed in, each part on its own switch:
 * - TET_AGENT_TEST=1: every agent in a tab of the real app, driven through tet-ctl. Spends model
 *   tokens, one short prompt and one background question per agent.
 * - TET_SBX_TEST=1: sbx's own commands on one throwaway sandbox, then a tab's start and a Save
 *   bringing a throwaway project's sandboxes in line with its tet.json; no agent run in any — the
 *   agents are the other switch's.
 *
 * A version other than `install.verifiedVersion` (SBX_VERIFIED_VERSION) is reported, not failed; once
 * a run passes on it, it goes there.
 *
 * Leaves behind what the CLIs record themselves: AGENT_REPO as a folder the user trusts (Claude
 * Code, Codex). Sessions go with their tabs, the sandboxes and their rules with `sbx rm`, the MCP
 * servers registered here with `sbx mcp rm`.
 */

const HOST = process.env.TET_AGENT_TEST === "1";
const SBX = process.env.TET_SBX_TEST === "1";

/** Run as TET runs a command: no shell, a win32 shim through cmd.exe. Blocks the event loop. */
function run(command: string, args: string[], input?: string): { status: number | null; stdout: string; stderr: string } {
  const resolved = resolveCommand(command, args);
  const result = spawnSync(resolved.command, resolved.args, {
    cwd: os.tmpdir(),
    encoding: "utf8",
    input,
    windowsHide: true,
    windowsVerbatimArguments: resolved.windowsVerbatimArguments,
  });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function versionIn(text: string): string | undefined {
  return /\d+\.\d+\.\d+/.exec(text)?.[0];
}

describe("the agents as installed", { skip: !HOST && "TET_AGENT_TEST=1 only" }, () => {
  const TOKEN = "agents-test-token";
  const STARTUP_MS = 60_000;
  const TURN_MS = 3 * 60_000;
  const ASK_MS = 5 * 60_000;
  /** The same path every run, so the trust a CLI records for it is recorded once. */
  const AGENT_REPO = path.join(os.tmpdir(), "tet-agents-test");

  /**
   * The question a CLI asks in a folder it has not been trusted with, as `tabs-output` shows
   * it, and the keys answering "trust" (`tabs-keys`). Claude Code preselects
   * "No, exit", Codex "1. Trust and continue"; pi asks nothing.
   */
  const TRUST_QUESTIONS: Partial<Record<AgentId, { asked: RegExp; keys: string[] }>> = {
    claude: { asked: /Yes,\s*I\s*trust\s*this\s*folder/, keys: ["down", "enter"] },
    codex: { asked: /Trust\s*this\s*folder\?/, keys: ["enter"] },
  };
  /** How long a CLI's first frame is watched for that question. */
  const TRUST_WAIT_MS = 15_000;

  /** Answerable only from TET's system prompt, which names the tool; the prompt itself does not. */
  const PROMPT = "Which command-line tool does your system prompt say controls TET? Reply with only its name.";
  const RENAMED = "tet agents test";

  /** `tabs-list` answers the manager's inspection, which adds this to a descriptor. */
  type ListedTab = TabDescriptor & { reportedSessionId?: string };

  let userData: string;
  let app: TestApp | undefined;
  let project: Project | undefined;

  /**
   * The name, in the output with everything but letters and digits taken out: a TUI draws a word in
   * pieces between its spinner's frames.
   */
  function answered(output: string): boolean {
    return output.replace(/[^a-z0-9]/gi, "").includes("tetctl");
  }

  function started(): TestApp {
    assert.ok(app, "TET started");
    return app;
  }

  function ctl(...args: string[]) {
    return started().ctl(...args);
  }

  function currentProject(): Project {
    assert.ok(project, "the repository added");
    return project;
  }

  async function tabOf(tabId: string): Promise<ListedTab | undefined> {
    const tabs = (await ctl("tabs-list", "--project", currentProject().id)).result as ListedTab[] | undefined;
    return tabs?.find((entry) => entry.tabId === tabId);
  }

  function outputOf(tabId: string): Promise<string> {
    return started().output(currentProject().id, tabId);
  }

  /** Pressed as that tab: `tabs-keys` answers only within its project. */
  async function press(tabId: string, key: string): Promise<void> {
    const pressed = await tetCtl(["tabs-keys", tabId, key], started().asTab(currentProject().id, tabId));
    assert.equal(pressed.status, 0, pressed.stderr);
  }

  async function hookEventsOf(tabId: string, since: number): Promise<ControlEvent[]> {
    const events = (await ctl("events-tail", "--tail", "200", "--project", currentProject().id)).result as ControlEvent[];
    return events.filter((event) => event.tabId === tabId && event.kind === "hook" && event.at >= since);
  }

  /** The sessions as TET lists them, read here straight from where the CLI keeps them. */
  function listSessions(agent: AgentDefinition): Promise<AgentSessionInfo[]> {
    assert.ok(agent.sessions, `${agent.displayName} has sessions`);
    const { sessions } = agent;
    return sessions.at(sessions.home({}), currentProject().path, agent.executable()).list();
  }

  before(async () => {
    userData = tempDir("tet-agents-");
    fs.rmSync(AGENT_REPO, { recursive: true, force: true, maxRetries: 5 });
    fs.mkdirSync(AGENT_REPO, { recursive: true });
    spawnSync("git", ["init", "-q"], { cwd: AGENT_REPO });
    app = await startApp(userData, TOKEN, STARTUP_MS);
    const added = await ctl("projects-add", AGENT_REPO);
    assert.equal(added.status, 0, added.stderr);
    project = added.result as Project;
  });

  after(async () => stopApp(app, await app?.alive(), [userData, AGENT_REPO]));

  for (const agent of SANDBOXED_AGENTS) {
    const agentId = agent.id;

    // One tab's life, in order: each step needs the one before.
    describe(agent.displayName, () => {
      /** `since`: when the tab was opened with its prompt, which its first turn is. */
      const state: { tabId?: string; sessionId?: string; since?: number } = {};
      const startedTab = (): string => {
        assert.ok(state.tabId, "the tab started");
        return state.tabId;
      };

      it("is the version last verified, or says which it is", (t) => {
        assert.ok(agent.install, "a version check");
        const result = run(agent.executable(), agent.install.versionArgs);
        const installed = versionIn(result.stdout);
        assert.ok(installed, `${agent.displayName} installed and printing its version: ${result.stdout}${result.stderr}`);
        if (installed !== agent.install.verifiedVersion) {
          t.diagnostic(
            `${agent.displayName} ${installed} is installed, ${agent.install.verifiedVersion} was verified: record it once this run passes`,
          );
        }
      });

      it(
        "starts on a prompt, draws its first frame and is trusted with the repository",
        { timeout: STARTUP_MS + TRUST_WAIT_MS + 30_000 },
        async (t) => {
          state.since = Date.now();
          // The prompt as the CLI's own argument, submitted once it is up, past the trust question.
          const created = await ctl("tabs-create", "--agent", agentId, "--prompt", PROMPT, "--project", currentProject().id);
          assert.equal(created.status, 0, created.stderr);
          const tabId = (created.result as TabDescriptor).tabId;
          state.tabId = tabId;
          let last: ListedTab | undefined;
          await eventually(
            () => `${agent.displayName}'s first frame, last seen as ${JSON.stringify(last)}`,
            async () => {
              last = await tabOf(tabId);
              if (last?.status === "error" || last?.status === "stopped") {
                const notices = (await ctl("notices-list")).result;
                assert.fail(
                  `${agent.displayName} ended: ${JSON.stringify(last)}\nnotices: ${JSON.stringify(notices)}\n${await outputOf(tabId)}`,
                );
              }
              return last?.status === "running" && last.starting !== true;
            },
            STARTUP_MS,
          );

          const trust = TRUST_QUESTIONS[agentId];
          if (trust) {
            const deadline = Date.now() + TRUST_WAIT_MS;
            while (Date.now() < deadline && !trust.asked.test(await outputOf(tabId))) {
              await sleep(500);
            }
            if (trust.asked.test(await outputOf(tabId))) {
              for (const key of trust.keys) {
                await press(tabId, key);
                await sleep(300);
              }
              t.diagnostic(`answered ${agent.displayName}'s trust question`);
              // The CLI draws its real frame after the answer.
              await sleep(3000);
            }
          }
        },
      );

      it("reports both ends of a turn, names its session and knows TET's system prompt", { timeout: TURN_MS + 30_000 }, async () => {
        const tabId = startedTab();
        const since = state.since ?? 0;
        let last: ListedTab | undefined;
        let events: ControlEvent[] = [];
        let output = "";
        await eventually(
          () => `the turn's end, events ${JSON.stringify(events)}, tab ${JSON.stringify(last)}, output ending in:\n${output.slice(-3000)}`,
          async () => {
            last = await tabOf(tabId);
            events = await hookEventsOf(tabId, since);
            output = await outputOf(tabId);
            if (last?.waitingAt !== undefined) {
              assert.fail(`${agent.displayName} stopped for the user instead of answering:\n${output}`);
            }
            return events.some((event) => event.event === "stop") && last?.inTurn === false;
          },
          TURN_MS,
        );
        assert.ok(
          events.some((event) => event.event === "prompt-submit"),
          `a prompt-submit among ${JSON.stringify(events)}`,
        );
        if (agentId === "codex") {
          // Codex fires SessionStart with the first prompt: TET's system prompt rides on its answer.
          assert.ok(
            events.some((event) => event.event === "session-start"),
            `a session-start among ${JSON.stringify(events)}`,
          );
        }
        const sessionId = last?.reportedSessionId;
        assert.ok(sessionId, "a hook named the session");
        for (const event of events) {
          assert.equal(event.sessionId, sessionId, `${event.event} names the same session`);
        }
        state.sessionId = sessionId;
        await eventually(
          () => `an answer naming tet-ctl in:\n${output}`,
          async () => answered((output = await outputOf(tabId))),
          10_000,
        );
      });

      it("lists its session with a title", { timeout: 90_000 }, async () => {
        const tabId = startedTab();
        let last: ListedTab | undefined;
        await eventually(
          () => `the tab claiming session ${state.sessionId} with a title, last seen as ${JSON.stringify(last)}`,
          async () => {
            last = await tabOf(tabId);
            return last?.sessionId !== undefined && last.sessionId === state.sessionId && last.title.trim() !== "";
          },
          60_000,
        );
      });

      it("renames its session where the CLI keeps the name", { timeout: 60_000 }, async () => {
        const tabId = startedTab();
        const renamed = await ctl("tabs-rename", tabId, RENAMED, "--project", currentProject().id);
        assert.equal(renamed.status, 0, renamed.stderr);
        let sessions: AgentSessionInfo[] = [];
        let notices: unknown;
        await eventually(
          () => `session ${state.sessionId} titled "${RENAMED}" in ${JSON.stringify(sessions)}; notices ${JSON.stringify(notices)}`,
          async () => {
            sessions = await listSessions(agent);
            notices = (await ctl("notices-list")).result;
            return sessions.some((session) => session.id === state.sessionId && session.title === RENAMED);
          },
          30_000,
        );
        assert.doesNotMatch(JSON.stringify(notices), /Could not rename/);
      });

      it("closes, and its session goes with the tab", { timeout: 90_000 }, async () => {
        const tabId = startedTab();
        const closed = await ctl("tabs-close", tabId, "--project", currentProject().id);
        assert.equal(closed.status, 0, closed.stderr);
        await eventually("the tab gone", async () => (await tabOf(tabId)) === undefined, 30_000);
        let sessions: AgentSessionInfo[] = [];
        await eventually(
          () => `session ${state.sessionId} gone from ${JSON.stringify(sessions)}`,
          async () => {
            sessions = await listSessions(agent);
            return !sessions.some((session) => session.id === state.sessionId);
          },
          60_000,
        );
      });

      it("answers a background question and leaves no session", { timeout: ASK_MS + 60_000 }, async () => {
        assert.ok(agent.ask, "ask arguments");
        const known = (await listSessions(agent)).map((session) => session.id);
        const reply = await askAgent(AGENT_REPO, agent.executable(), process.env, agent.ask.args, "Reply with only the word pong.");
        assert.match(reply, /pong/i);
        const left = (await listSessions(agent)).filter((session) => !known.includes(session.id));
        assert.deepEqual(left, [], "no session left for a tab");
      });
    });
  }
});

describe("sbx as installed", { skip: !SBX && "TET_SBX_TEST=1 only" }, () => {
  /** Only ever this test's: removed before and after. */
  const NAME = "tet-sbx-test";
  const WORKSPACE = path.join(os.tmpdir(), "tet-sbx-test");
  /** Outside the workspace, which is mounted whole and would show the files either way. */
  const MOUNTS = path.join(os.tmpdir(), "tet-sbx-test-mounts");
  const CREATE_MS = 10 * 60_000;

  function sbx(...args: string[]) {
    return run("sbx", args);
  }

  function inSandbox(script: string) {
    return sbx("exec", "-i", NAME, "sh", "-c", script);
  }

  /** `sbx ls --json`'s sandboxes. */
  function listedSandboxes(): { name?: string; workspaces?: string[] }[] {
    const listed = sbx("ls", "--json");
    assert.equal(listed.status, 0, `signed in: ${listed.stderr}`);
    const sandboxes = JSON.parse(listed.stdout) as { name?: string; workspaces?: string[] }[];
    assert.ok(Array.isArray(sandboxes), `sandboxes in ${listed.stdout}`);
    return sandboxes;
  }

  before(() => {
    sbx("rm", NAME, "--force");
    for (const dir of [WORKSPACE, MOUNTS]) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
    fs.mkdirSync(WORKSPACE, { recursive: true });
    fs.mkdirSync(path.join(MOUNTS, "rw"), { recursive: true });
    fs.mkdirSync(path.join(MOUNTS, "ro"), { recursive: true });
    fs.writeFileSync(path.join(MOUNTS, "ro", "file.txt"), "from the host");
  });

  after(() => {
    // Its network rules go with it.
    sbx("rm", NAME, "--force");
    for (const dir of [WORKSPACE, MOUNTS]) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("is the version last verified, or says which it is", async (t) => {
    const installed = await readSbxVersion();
    assert.ok(installed, "sbx installed and naming its version in `sbx version --json`");
    if (installed !== SBX_VERIFIED_VERSION) {
      t.diagnostic(`sbx ${installed} is installed, ${SBX_VERIFIED_VERSION} was verified: record it once this run passes`);
    }
  });

  it("answers the questions before a spawn in the shapes TET reads", () => {
    listedSandboxes();

    assert.equal(sbx("policy", "ls").status, 0, "a network policy set up");

    const filesystem = sbx("policy", "ls", "--type", "filesystem", "--json");
    assert.ok(parseFilesystemRules(filesystem.stdout).length > 0, `filesystem rules in ${filesystem.stdout}`);

    const checked = sbx("policy", "check", "network", "--json", "localhost:1");
    assert.equal(typeof (JSON.parse(checked.stdout) as { allowed?: unknown }).allowed, "boolean", `allowed in ${checked.stdout}`);
  });

  it("creates a sandbox for one workspace, once, without sbx's skills store", { timeout: CREATE_MS }, () => {
    // As ensureSandboxExists creates one.
    const created = sbx("create", "claude", WORKSPACE, "--name", NAME, "--skills=off");
    assert.equal(created.status, 0, created.stdout + created.stderr);
    assert.deepEqual(listedSandboxes().find((sandbox) => sandbox.name === NAME)?.workspaces, [WORKSPACE]);
    const again = sbx("create", "claude", WORKSPACE, "--name", NAME, "--skills=off");
    assert.notEqual(again.status, 0, "a second create fails");
    assert.match(again.stderr, /already exists/);
    // The store would sit read-only where TET mounts the agent's skills.
    assert.notEqual(inSandbox("test -e ~/.claude/skills").status, 0, "no skills directory bound by sbx");
  });

  it("runs a sandbox, and says when there is none", async () => {
    assert.equal(await ensureRunning(NAME), true);
    assert.equal(await ensureRunning(`${NAME}-missing`), false);
  });

  it("takes a launcher in ~/.local/bin, first on the PATH and run by node", () => {
    // As ensureSandboxLauncher writes tet-ctl.
    const written = run(
      "sbx",
      ["exec", "-i", NAME, "sh", "-c", "mkdir -p ~/.local/bin && cat > ~/.local/bin/tet-ctl && chmod +x ~/.local/bin/tet-ctl"],
      '#!/usr/bin/env node\nconsole.log("launcher ran");\n',
    );
    assert.equal(written.status, 0, written.stderr);
    const ran = sbx("exec", "-i", NAME, "tet-ctl");
    assert.equal(ran.stdout.trim(), "launcher ran", ran.stderr);
  });

  it("mounts read-write and read-only at the container path, and unmounts", () => {
    const readWrite = pathMountSpecs({ path: path.join(MOUNTS, "rw"), access: "rw" });
    const readOnly = pathMountSpecs({ path: path.join(MOUNTS, "ro"), access: "ro" });
    const rwTarget = toContainerPath(path.join(MOUNTS, "rw"));
    const roTarget = toContainerPath(path.join(MOUNTS, "ro"));
    for (const spec of [readWrite, readOnly]) {
      const mounted = sbx("mount", NAME, spec.mount);
      assert.equal(mounted.status, 0, mounted.stderr);
    }
    assert.equal(inSandbox(`echo from the sandbox > ${rwTarget}/file.txt`).status, 0);
    assert.equal(fs.readFileSync(path.join(MOUNTS, "rw", "file.txt"), "utf8").trim(), "from the sandbox");
    assert.equal(inSandbox(`cat ${roTarget}/file.txt`).stdout, "from the host");
    assert.notEqual(inSandbox(`echo x > ${roTarget}/other.txt`).status, 0, "read-only refuses a write");
    for (const spec of [readWrite, readOnly]) {
      const unmounted = sbx("umount", NAME, spec.unmount);
      assert.equal(unmounted.status, 0, unmounted.stderr);
    }
    assert.notEqual(inSandbox(`cat ${roTarget}/file.txt`).status, 0, "gone once unmounted");
  });

  it("lists its mounts, keeps them over a stop, and starts again once a gone host path is unmounted", () => {
    // What mountAll relies on: it mounts only what `inspect` lacks and unmounts the rest first.
    const file = pathMountSpecs({ path: path.join(MOUNTS, "ro", "file.txt"), access: "ro" });
    const gone = pathMountSpecs({ path: path.join(MOUNTS, "gone"), access: "rw" });
    fs.mkdirSync(path.join(MOUNTS, "gone"), { recursive: true });
    for (const spec of [file, gone]) {
      const mounted = sbx("mount", NAME, spec.mount);
      assert.equal(mounted.status, 0, mounted.stderr);
    }
    const again = sbx("mount", NAME, file.mount);
    assert.notEqual(again.status, 0, "a read-only file is not mounted twice");
    assert.match(again.stderr, /read-only file system/);
    // Listed as TET spells its mounts (readRuntimeMounts).
    const inspected = JSON.parse(sbx("inspect", NAME, "--json").stdout) as {
      runtime_mounts: { host_path: string; container_target: string; read_only?: boolean }[];
    };
    const listed = inspected.runtime_mounts.map((mount) => `${mount.host_path}:${mount.container_target}${mount.read_only ? ":ro" : ""}`);
    assert.ok(listed.includes(file.mount) && listed.includes(gone.mount), listed.join("\n"));

    assert.equal(sbx("stop", NAME).status, 0);
    fs.rmSync(path.join(MOUNTS, "gone"), { recursive: true });
    const blocked = inSandbox("true");
    assert.notEqual(blocked.status, 0, "a gone host path keeps it from starting");
    assert.match(blocked.stderr, /cannot restore mount/);
    const unmounted = sbx("umount", NAME, gone.unmount);
    assert.equal(unmounted.status, 0, `unmounted while stopped: ${unmounted.stderr}`);
    assert.equal(
      inSandbox(`cat ${toContainerPath(path.join(MOUNTS, "ro", "file.txt"))}`).stdout,
      "from the host",
      "bound again at the start",
    );
    assert.equal(sbx("umount", NAME, file.unmount).status, 0);
  });

  it("publishes and unpublishes a port", async () => {
    const port = "58123:8080";
    const published = sbx("ports", NAME, "--publish", port);
    assert.equal(published.status, 0, published.stderr);
    assert.match(sbx("ports", NAME).stdout, /58123\s+8080/);
    const unpublished = sbx("ports", NAME, "--unpublish", port);
    assert.equal(unpublished.status, 0, unpublished.stderr);
    await eventually("the port gone", () => !/58123\s+8080/.test(sbx("ports", NAME).stdout), 10_000);
  });

  it("scopes network rules to the sandbox, one removal per host", () => {
    const allowed = sbx("policy", "allow", "network", "--sandbox", NAME, "example.com,example.org");
    assert.equal(allowed.status, 0, allowed.stderr);
    const ownRules = (): { decision?: string; editable?: boolean; resources?: string[] }[] =>
      (
        JSON.parse(sbx("policy", "ls", "--type", "network", "--json").stdout) as {
          rules: { scope?: string; decision?: string; editable?: boolean; resources?: string[] }[];
        }
      ).rules.filter((rule) => rule.scope === `sandbox:${NAME}` && rule.editable === true && rule.decision === "allow");
    assert.deepEqual(
      ownRules()
        .flatMap((rule) => rule.resources ?? [])
        .sort(),
      ["example.com", "example.org"],
    );
    // As revokeStaleHosts removes one.
    assert.equal(sbx("policy", "rm", "network", "--sandbox", NAME, "--resource", "example.com", "--force").status, 0);
    assert.deepEqual(
      ownRules().flatMap((rule) => rule.resources ?? []),
      ["example.org"],
    );
    const again = sbx("policy", "rm", "network", "--sandbox", NAME, "--resource", "example.com", "--force");
    assert.notEqual(again.status, 0);
    assert.match(again.stderr, /rule not found/);
  });

  it("reaches the host's control channel over HTTP at host.docker.internal once allowed", { timeout: 60_000 }, async () => {
    const bodies: string[] = [];
    const server = http.createServer((request, response) => {
      let body = "";
      request.on("data", (chunk: Buffer) => (body += chunk.toString()));
      request.on("end", () => {
        bodies.push(body);
        response.end("{}");
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    try {
      // TET allows `localhost:<port>` for the machine (isControlChannelAllowed); scoped to this
      // sandbox here, so the rule goes with it. The proxy rewrites host.docker.internal to localhost.
      const allowed = sbx("policy", "allow", "network", "--sandbox", NAME, `localhost:${port}`);
      assert.equal(allowed.status, 0, allowed.stderr);
      // A tet-ctl's request, as pi's extension (pi/extension.ts) makes it; async, since the server answers on this loop.
      const script =
        `const r = require("http").request({ host: "host.docker.internal", port: ${port}, method: "POST", path: "/", headers: { Connection: "close" } },` +
        ` (s) => { console.log(s.statusCode); s.resume(); }); r.on("error", (e) => console.log(e.message)); r.end("hook report");`;
      const resolved = resolveCommand("sbx", ["exec", "-i", NAME, "node", "-e", script]);
      const child = spawn(resolved.command, resolved.args, {
        windowsHide: true,
        windowsVerbatimArguments: resolved.windowsVerbatimArguments,
      });
      let stdout = "";
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
      await new Promise((resolve) => child.on("close", resolve));
      assert.equal(stdout.trim(), "200");
      assert.deepEqual(bodies, ["hook report"]);
    } finally {
      server.close();
    }
  });

  it("removes the sandbox", { timeout: 120_000 }, () => {
    const removed = sbx("rm", NAME, "--force");
    assert.equal(removed.status, 0, removed.stderr);
    assert.ok(!listedSandboxes().some((sandbox) => sandbox.name === NAME));
  });

  describe("brought in line with tet.json", () => {
    /** Only ever this test's: its sandboxes and MCP servers are removed before and after. */
    const ref = { projectId: "tet-sbx-test-project" };
    const PROJECT = path.join(os.tmpdir(), "tet-sbx-test-project");
    const AGENT_DIR = path.join(os.tmpdir(), "tet-sbx-test-agent");
    /** The sandbox a Claude tab of the project runs in, and another agent's of the same project. */
    const tabs = sandboxName(ref, "claude");
    const other = sandboxName(ref, "codex");
    /** A server tet.json names, and one sbx has registered that it does not. */
    const [row, stray] = ["tet-sbx-test-row", "tet-sbx-test-stray"];
    const NO_SKILLS = { previous: EMPTY_SBX_SKILLS, current: EMPTY_SBX_SKILLS };
    const port = (host: number, container: number): SbxPort => ({ host: String(host), container: String(container) });
    const rows = (over: Partial<SbxProjectSettings>): SbxProjectSettings => ({ ...EMPTY_SBX_SETTINGS, enabled: true, ...over });
    /** What a Claude tab of the project starts with. */
    const first = (url: string): SbxProjectSettings =>
      rows({ hosts: ["example.com"], ports: [port(58124, 8080)], mcp: [{ name: row, url }] });
    let server: http.Server;
    let url = "";

    /** Never `sbx` above: that blocks this loop, and the MCP server on it answers sbx. */
    const ask = (...args: string[]) => runSbx(args);
    const publishedBy = async (name: string): Promise<string[]> =>
      ((await readSandboxPorts(name)) ?? []).map((entry) => `${entry.host}:${entry.container}`).sort();
    const allowedIn = async (name: string): Promise<string[]> => ((await readSandboxHosts())?.get(name) ?? []).sort();

    async function clear(): Promise<void> {
      for (const name of [tabs, other]) {
        await ask("rm", name, "--force");
      }
      for (const name of [row, stray]) {
        await ask("mcp", "rm", "--force", name);
      }
      for (const dir of [PROJECT, AGENT_DIR]) {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
      }
    }

    before(async () => {
      await clear();
      fs.mkdirSync(PROJECT, { recursive: true });
      fs.mkdirSync(AGENT_DIR, { recursive: true });
      // An MCP server over HTTP that asks for no sign-in: as much as sbx needs to register and load it.
      server = http.createServer((request, response) => {
        let body = "";
        request.on("data", (chunk: Buffer) => (body += chunk.toString()));
        request.on("end", () => {
          if (request.method !== "POST") {
            response.writeHead(request.url?.includes(".well-known") ? 404 : 405).end();
            return;
          }
          const message = JSON.parse(body) as { id?: number; method?: string; params?: { protocolVersion?: string } };
          if (message.id === undefined) {
            response.writeHead(202).end();
            return;
          }
          const result =
            message.method === "initialize"
              ? {
                  protocolVersion: message.params?.protocolVersion,
                  capabilities: { tools: {} },
                  serverInfo: { name: "tet-test", version: "1" },
                }
              : message.method === "tools/list"
                ? { tools: [] }
                : {};
          response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
        });
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
      const registered = await ask("mcp", "add", stray, "--url", url, "--skip-auth");
      assert.equal(registered.ok, true, registered.stderr);
    });

    after(async () => {
      await clear();
      server.close();
    });

    it(
      "at a tab's start: hosts, ports and MCP servers, a server never loaded unloaded without a word",
      { timeout: CREATE_MS },
      async () => {
        const settings = first(url);
        await writeSbxSettings(PROJECT, settings);
        const sandboxes = await listSandboxes();
        assert.ok(sandboxes, "sbx lists the sandboxes");
        let output = "";
        const started = await prepareSbxRun({
          agent: claudeAgent,
          name: tabs,
          ref,
          projectRefPath: PROJECT,
          settings,
          skills: EMPTY_SBX_SKILLS,
          sandboxes,
          paths: { agentDir: AGENT_DIR },
          agentArgs: [],
          environmentValues: new Map(),
          account: {},
          onData: (data) => (output += data),
        });
        assert.deepEqual([started.problems, started.savedOver], [{}, false], output);
        assert.doesNotMatch(output, /is not loaded/, "sbx's answer for the server that was never loaded stays out of the tab");
        assert.deepEqual([await publishedBy(tabs), await allowedIn(tabs)], [["58124:8080"], ["example.com"]]);
        // Loaded: sbx lists no sandbox's servers, but unloads only one it holds.
        const unloaded = await ask("mcp", "unload", row, "--sandbox", tabs);
        assert.equal(unloaded.ok, true, unloaded.stderr);
        assert.equal((await ask("mcp", "load", row, "--sandbox", tabs)).ok, true);
      },
    );

    it("at a Save: a running sandbox at once, a stopped one never started and its ports taken back", { timeout: CREATE_MS }, async () => {
      // Another agent's sandbox of the project, stopped while it holds a port of tet.json.
      assert.equal((await ask("create", "shell", PROJECT, "--name", other)).ok, true);
      assert.equal((await ask("ports", other, "--publish", "58125:8081")).ok, true);
      assert.equal((await ask("stop", other)).ok, true);
      const sandboxes = await listSandboxes();
      assert.ok(sandboxes, "sbx lists the sandboxes");
      const next = rows({ hosts: ["example.org"], ports: [port(58125, 8081), port(58126, 8082)], mcp: [{ name: stray, url: "" }] });
      const saved = await saveSbxSettings({ ref, path: PROJECT }, [], next, NO_SKILLS, undefined, sandboxes);
      assert.deepEqual([saved.refused, saved.failures], [{}, []]);
      assert.deepEqual(await readSbxSettings(PROJECT), next);
      assert.equal((await listSandboxes())?.get(other)?.running, false, "the stopped sandbox is left stopped");
      assert.deepEqual(await publishedBy(tabs), ["58125:8081", "58126:8082"], "the running one forwards them all");
      assert.deepEqual([await allowedIn(tabs), await allowedIn(other)], [["example.org"], ["example.org"]]);
      // What tet.json dropped is unloaded, what it names loaded.
      assert.match((await ask("mcp", "unload", row, "--sandbox", tabs)).stderr, /is not loaded/);
      assert.equal((await ask("mcp", "unload", stray, "--sandbox", tabs)).ok, true);
      // Its port went unseen, so it starts while the running one holds that port.
      assert.equal(await ensureRunning(other), true);
      assert.deepEqual(await publishedBy(other), []);
    });
  });

  describe("two tabs of one agent starting together", () => {
    /** Only ever this test's: its sandbox is removed before and after. */
    const ref = { projectId: "tet-sbx-test-together" };
    const PROJECT = path.join(os.tmpdir(), "tet-sbx-test-together");
    const AGENT_DIR = path.join(os.tmpdir(), "tet-sbx-test-together-agent");
    const name = sandboxName(ref, "claude");
    const settings: SbxProjectSettings = {
      ...EMPTY_SBX_SETTINGS,
      enabled: true,
      hosts: ["example.com"],
      ports: [{ host: "58127", container: "8080" }],
    };

    async function clear(): Promise<void> {
      await runSbx(["rm", name, "--force"]);
      for (const dir of [PROJECT, AGENT_DIR]) {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
      }
    }

    /** Two starts at once, each with its own warm-up, as two tabs' spawns run them. */
    async function startTogether(runAgent = false): Promise<void> {
      const sandboxes = await listSandboxes();
      assert.ok(sandboxes, "sbx lists the sandboxes");
      const outputs = ["", ""];
      const starts = outputs.map((_, index) =>
        prepareSbxRun({
          agent: claudeAgent,
          name,
          ref,
          projectRefPath: PROJECT,
          settings,
          skills: EMPTY_SBX_SKILLS,
          sandboxes,
          warm: ensureRunning(name),
          paths: { agentDir: AGENT_DIR },
          agentArgs: runAgent ? ["--version"] : [],
          environmentValues: new Map(),
          account: {},
          onData: (data) => (outputs[index] += data),
        }),
      );
      const results = await Promise.allSettled(starts);
      results.forEach((result, index) => {
        assert.equal(
          result.status,
          "fulfilled",
          `start ${index}: ${result.status === "rejected" ? String(result.reason) : ""}\n${outputs[index]}`,
        );
        if (result.status === "fulfilled") {
          assert.deepEqual([result.value.problems, result.value.savedOver], [{}, false], outputs[index]);
        }
      });
      assert.equal((await listSandboxes())?.get(name)?.running, true, "the sandbox runs");
      assert.deepEqual(
        ((await readSandboxPorts(name)) ?? []).map((entry) => `${entry.host}:${entry.container}`),
        ["58127:8080"],
      );
      assert.deepEqual((await readSandboxHosts())?.get(name), ["example.com"]);
      if (runAgent) {
        // `sbx run` of both at once, the agent asked only for its version, which
        // sbx prints to a terminal only: the exit code is what tells.
        const ran = await Promise.all(
          results.map((result) => (result.status === "fulfilled" ? runSbx(result.value.args) : Promise.reject(new Error("not prepared")))),
        );
        ran.forEach((result, index) => {
          assert.equal(
            result.ok,
            true,
            `run ${index}: ${result.code}
${result.stdout}${result.stderr}`,
          );
        });
      }
    }

    before(async () => {
      await clear();
      fs.mkdirSync(PROJECT, { recursive: true });
      fs.mkdirSync(AGENT_DIR, { recursive: true });
      await writeSbxSettings(PROJECT, settings);
    });

    after(clear);

    it("create one sandbox and both start", { timeout: CREATE_MS }, async () => {
      await startTogether();
    });

    it("start a stopped sandbox once and both start", { timeout: CREATE_MS }, async () => {
      assert.equal((await runSbx(["stop", name])).ok, true);
      await startTogether();
    });

    it("attach to a running sandbox and both start", { timeout: CREATE_MS }, async () => {
      await startTogether();
    });

    it("run the agent in both at once", { timeout: CREATE_MS }, async () => {
      await startTogether(true);
    });
  });
});
