import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { describe, it } from "node:test";
import { PLATFORM } from "../../src/main/util/host-platform";
import { antigravitySessionProvider } from "../../src/main/agents/antigravity/sessions";
import { claudeSandboxSessions, claudeSessionProvider } from "../../src/main/agents/claude/sessions";
import { codexSandboxSessions, codexSessionProvider } from "../../src/main/agents/codex/sessions";
import type { HostSessionStore, SessionProvider } from "../../src/main/agents/agent";
import type { AgentHomes } from "../../src/main/agents/homes";
import { encodeCwd, piSandboxSessions, piSessionProvider } from "../../src/main/agents/pi/sessions";
import { watchTranscriptDir } from "../../src/main/agents/transcript";
import { eventually, keepEnv, tempDir } from "../helpers";

/**
 * The session providers against transcripts as the CLIs write them. A regression in the title rules
 * or in reading a turn's end shows a wrong title or a spinner that never stops, caught only here.
 */

const AT = "2026-03-04T10:00:00.000Z";
const LATER = "2026-03-04T10:05:00.000Z";
const ms = (iso: string): number => Date.parse(iso);
const line = (entry: unknown): string => (typeof entry === "string" ? entry : JSON.stringify(entry)) + "\n";

/** In the agent's home of `homes`, else the machine's. */
function at(provider: SessionProvider, cwd: string, homes: AgentHomes = {}): HostSessionStore {
  return provider.at(provider.home(homes), cwd, "not-run");
}

async function idsOf(store: HostSessionStore): Promise<string[]> {
  return (await store.list()).map((session) => session.id);
}

describe("Claude Code's transcripts", () => {
  keepEnv("CLAUDE_CONFIG_DIR");
  const cwd = PLATFORM.driveLetters ? "C:\\work\\Repo One" : "/work/repo one";
  const encoded = cwd.replace(/[^a-zA-Z0-9]/g, "-");

  /** A fresh config dir per case: the provider caches by path. */
  function transcripts(files: Record<string, unknown[]>): string {
    const configDir = tempDir("tet-claude-");
    process.env.CLAUDE_CONFIG_DIR = configDir;
    const projectDir = path.join(configDir, "projects", encoded);
    fs.mkdirSync(projectDir, { recursive: true });
    for (const [id, entries] of Object.entries(files)) {
      fs.writeFileSync(path.join(projectDir, `${id}.jsonl`), entries.map(line).join(""));
    }
    return projectDir;
  }

  const prompt = (text: string, timestamp = AT): unknown => ({
    type: "user",
    timestamp,
    origin: { kind: "human" },
    message: { content: text },
  });
  const toolResult = { type: "user", message: { content: "tool output, not a prompt" } };

  it("are those of the project's home, else the machine's", async () => {
    transcripts({ kept: [prompt("p")] });
    const homes = { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR! };
    transcripts({ machine: [prompt("p")] });
    assert.deepEqual(await idsOf(at(claudeSessionProvider, cwd, homes)), ["kept"]);
    assert.deepEqual(await idsOf(at(claudeSessionProvider, cwd)), ["machine"]);
  });

  it("labels a session by its first typed prompt until Claude names it", async () => {
    transcripts({ s1: [toolResult, prompt("Fix the build"), prompt("and the tests")] });
    const [session] = await at(claudeSessionProvider, cwd).list();
    assert.equal(session.id, "s1");
    assert.equal(session.title, "Fix the build");
    assert.equal(session.provisionalTitle, true);
    assert.equal(session.createdAt, ms(AT), "the first timestamp, not the mtime");
  });

  it("ranks custom-title over agent-name over ai-title over summary over the prompt", async () => {
    transcripts({
      named: [
        prompt("p"),
        { type: "summary", summary: "Sum" },
        { type: "ai-title", aiTitle: "Title" },
        { type: "agent-name", agentName: "Agent" },
      ],
      titled: [
        prompt("p"),
        { type: "summary", summary: "Sum" },
        { type: "ai-title", aiTitle: "First" },
        { type: "ai-title", aiTitle: "Second" },
      ],
      summarized: [prompt("p"), { type: "summary", summary: "Sum" }],
      renamed: [
        { type: "custom-title", customTitle: "Mine", sessionId: "renamed" },
        prompt("p"),
        { type: "agent-name", agentName: "Agent" },
      ],
      other: [{ type: "custom-title", customTitle: "Not mine", sessionId: "someone-else" }, prompt("p")],
    });
    const titles = Object.fromEntries((await at(claudeSessionProvider, cwd).list()).map((s) => [s.id, s]));
    assert.equal(titles.named.title, "Agent");
    assert.equal(titles.named.provisionalTitle, false);
    assert.equal(titles.titled.title, "Second", "the later ai-title supersedes");
    assert.equal(titles.summarized.title, "Sum");
    assert.equal(titles.renamed.title, "Mine", "a rename anywhere in the file wins");
    assert.equal(titles.other.title, "p", "another session's rename is not this one's");
  });

  it("collapses whitespace and cuts a long title at sixty characters", async () => {
    transcripts({ s: [prompt("  a\n\n   long   " + "x".repeat(80))] });
    const [session] = await at(claudeSessionProvider, cwd).list();
    assert.equal(session.title.length, 60);
    assert.ok(session.title.startsWith("a long xxx") && session.title.endsWith("…"));
  });

  it("appends a rename the way Claude's own /rename does, and deletes a session with its sidecar", async () => {
    const dir = transcripts({ s: [prompt("p")] });
    await at(claudeSessionProvider, cwd).rename("s", "  Renamed  ");
    assert.equal((await at(claudeSessionProvider, cwd).list())[0].title, "Renamed");
    fs.mkdirSync(path.join(dir, "s", "subagents"), { recursive: true });
    await at(claudeSessionProvider, cwd).remove("s");
    assert.deepEqual(fs.readdirSync(dir), []);
    // A session already gone resolves (SessionStore.remove).
    await at(claudeSessionProvider, cwd).remove("s");
    await assert.rejects(at(claudeSessionProvider, cwd).rename("s", "  "), /non-empty/);
    // It is not written back as a session of one title line.
    await assert.rejects(at(claudeSessionProvider, cwd).rename("s", "Renamed"), /Claude Code session not found/);
    assert.deepEqual(fs.readdirSync(dir), []);
  });

  it("hands over a session's transcript alone, not its sidecar", async () => {
    const dir = transcripts({ s: [prompt("p")] });
    fs.mkdirSync(path.join(dir, "s", "subagents"), { recursive: true });
    assert.deepEqual(await at(claudeSessionProvider, cwd).files("s"), [path.join(dir, "s.jsonl")]);
    assert.deepEqual(await at(claudeSessionProvider, cwd).files("gone"), []);
  });

  it("reports when a turn ended without its Stop hooks, and only then", async () => {
    const turn = (parentUuid: string, extra: Record<string, unknown> = {}): unknown => ({
      type: "system",
      subtype: "turn_duration",
      timestamp: LATER,
      parentUuid,
      uuid: "t",
      ...extra,
    });
    const interrupt = (text: string, timestamp = LATER, extra: Record<string, unknown> = {}): unknown => ({
      type: "user",
      timestamp,
      message: { role: "user", content: [{ type: "text", text }] },
      ...extra,
    });
    transcripts({
      hooked: [prompt("p"), { type: "system", subtype: "stop_hook_summary", uuid: "h1" }, turn("h1")],
      cut: [prompt("p"), turn("nothing-below")],
      cutAfterEarlier: [prompt("p"), { type: "system", subtype: "stop_hook_summary", uuid: "h0" }, turn("h0"), turn("h9")],
      renamedBetween: [
        prompt("p"),
        { type: "system", subtype: "stop_hook_summary", uuid: "h1" },
        { type: "custom-title", customTitle: "x", sessionId: "renamedBetween" },
        turn("h1"),
      ],
      sidechain: [prompt("p"), turn("none", { isSidechain: true })],
      escaped: [
        prompt("p"),
        { type: "system", subtype: "stop_hook_summary", uuid: "h0" },
        turn("h0", { timestamp: AT }),
        prompt("q"),
        interrupt("[Request interrupted by user]"),
      ],
      escapedInTool: [
        prompt("p"),
        { type: "system", subtype: "stop_hook_summary", uuid: "h0" },
        turn("h0", { timestamp: AT }),
        interrupt("[Request interrupted by user for tool use]", AT),
        turn("i1"),
      ],
      escapedInSidechain: [prompt("p"), interrupt("[Request interrupted by user]", LATER, { isSidechain: true })],
    });
    const ends = Object.fromEntries((await at(claudeSessionProvider, cwd).list()).map((s) => [s.id, s.turnEndedAt]));
    assert.equal(ends.hooked, undefined, "the hooks ran — the marker is authoritative");
    assert.equal(ends.cut, ms(LATER), "no summary beneath it: interrupted");
    assert.equal(ends.cutAfterEarlier, ms(LATER), "an earlier turn's own summary is not this one's");
    assert.equal(ends.renamedBetween, undefined, "a rename between the two says nothing");
    assert.equal(ends.sidechain, undefined, "a subagent's turn is not the session's");
    assert.equal(ends.escaped, ms(LATER), "Escape outside a tool writes no turn_duration, only the interrupt");
    assert.equal(ends.escapedInTool, ms(LATER), "Escape during a tool writes both; the turn_duration dates it");
    assert.equal(ends.escapedInSidechain, undefined, "a subagent's interrupt is not the session's");
  });

  it("orders by creation and survives a line that is not JSON", async () => {
    transcripts({
      newer: [prompt("second", LATER)],
      older: [prompt("first", AT)],
      broken: ["{ not json", prompt("still listed", AT)],
    });
    const sessions = await at(claudeSessionProvider, cwd).list();
    assert.equal(sessions.at(-1)?.id, "newer");
    assert.equal(sessions.find((s) => s.id === "broken")?.title, "still listed");
  });

  it("lists nothing where Claude has never run", async () => {
    process.env.CLAUDE_CONFIG_DIR = path.join(os.tmpdir(), "tet-claude-never");
    assert.deepEqual(await at(claudeSessionProvider, cwd).list(), []);
  });
});

describe("Codex's rollouts", () => {
  keepEnv("CODEX_HOME");
  const cwd = PLATFORM.driveLetters ? "C:\\work\\Repo" : "/work/repo";

  function rollouts(files: Record<string, unknown[]>, index: unknown[] = []): void {
    const home = tempDir("tet-codex-");
    process.env.CODEX_HOME = home;
    const day = path.join(home, "sessions", "2026", "03", "04");
    fs.mkdirSync(day, { recursive: true });
    for (const [name, entries] of Object.entries(files)) {
      fs.writeFileSync(path.join(day, `rollout-${name}.jsonl`), entries.map(line).join(""));
    }
    if (index.length > 0) {
      fs.writeFileSync(path.join(home, "session_index.jsonl"), index.map(line).join(""));
    }
  }

  const meta = (session_id: string, source = "cli", at = AT, dir = cwd): unknown => ({
    type: "session_meta",
    timestamp: at,
    payload: { session_id, cwd: dir, source },
  });
  const injected = {
    type: "response_item",
    payload: { role: "user", content: [{ type: "input_text", text: "<environment_context>…" }] },
  };
  const typed = (text: string): unknown => ({ type: "event_msg", payload: { type: "user_message", message: text } });
  const end = (type: string, at = LATER): unknown => ({ type: "event_msg", timestamp: at, payload: { type } });

  it("are those of the project's home, else the machine's", async () => {
    rollouts({ one: [meta("kept"), typed("p")] });
    const homes = { CODEX_HOME: process.env.CODEX_HOME! };
    rollouts({ one: [meta("machine"), typed("p")] });
    assert.deepEqual(await idsOf(at(codexSessionProvider, cwd, homes)), ["kept"]);
    assert.deepEqual(await idsOf(at(codexSessionProvider, cwd)), ["machine"]);
  });

  it("lists this repository's interactive sessions only, titled by the index or the first prompt", async () => {
    rollouts(
      {
        one: [meta("s1"), injected, typed("Add tests"), end("task_complete")],
        two: [
          meta("s2", "cli", LATER),
          injected,
          { type: "response_item", payload: { role: "user", content: [{ type: "input_text", text: "Typed the other way" }] } },
        ],
        exec: [meta("s3", "exec"), typed("not interactive")],
        elsewhere: [meta("s4", "cli", AT, "/somewhere/else"), typed("other repo")],
        empty: [],
      },
      [
        { id: "s1", thread_name: "Named" },
        { id: "s2", thread_name: "Cleared" },
        { id: "s2", thread_name: "" },
      ],
    );
    const sessions = await at(codexSessionProvider, cwd).list();
    assert.deepEqual(
      sessions.map((s) => [s.id, s.title, s.turnEndedAt, s.createdAt]),
      [
        ["s1", "Named", ms(LATER), ms(AT)],
        ["s2", "Typed the other way", undefined, ms(LATER)],
      ],
    );
  });

  it("takes an aborted turn as an end too, and the last one", async () => {
    rollouts({ one: [meta("s1"), typed("p"), end("task_complete", AT), end("turn_aborted", LATER)] });
    assert.equal((await at(codexSessionProvider, cwd).list())[0].turnEndedAt, ms(LATER));
  });

  it("hands over every rollout of a session", async () => {
    rollouts({ one: [meta("s1"), typed("p")], resumed: [meta("s1", "cli", LATER), typed("more")], other: [meta("s2"), typed("q")] });
    const files = await at(codexSessionProvider, cwd).files("s1");
    assert.deepEqual(files.map((file) => path.basename(file)).sort(), ["rollout-one.jsonl", "rollout-resumed.jsonl"]);
    assert.deepEqual(await at(codexSessionProvider, cwd).files("gone"), []);
  });

  it("lists nothing where Codex has never run", async () => {
    process.env.CODEX_HOME = path.join(os.tmpdir(), "tet-codex-never");
    assert.deepEqual(await at(codexSessionProvider, cwd).list(), []);
  });
});

describe("pi's transcripts", () => {
  keepEnv("PI_CODING_AGENT_DIR");
  const cwd = PLATFORM.driveLetters ? "C:\\work\\Repo One" : "/work/repo one";
  const fileName = (id: string, at = AT): string => `${at.replace(/[:.]/g, "-")}_${id}.jsonl`;

  /** A fresh config dir per case: the provider caches by path. */
  function transcripts(files: Record<string, unknown[]>, dirName = encodeCwd(cwd)): string {
    const agentDir = tempDir("tet-pi-");
    process.env.PI_CODING_AGENT_DIR = agentDir;
    const sessionDir = path.join(agentDir, "sessions", dirName);
    fs.mkdirSync(sessionDir, { recursive: true });
    for (const [id, entries] of Object.entries(files)) {
      fs.writeFileSync(path.join(sessionDir, fileName(id)), entries.map(line).join(""));
    }
    return sessionDir;
  }

  const header = (id: string, at = AT): unknown => ({ type: "session", version: 3, id, timestamp: at, cwd });
  const modelChange = { type: "model_change", id: "m1", parentId: null, timestamp: AT, provider: "x", modelId: "y" };
  const user = (content: unknown, id = "u1", at = AT): unknown => ({
    type: "message",
    id,
    parentId: "m1",
    timestamp: at,
    message: { role: "user", content, timestamp: ms(at) },
  });
  const assistant = (stopReason: string, at = AT, id = "a1"): unknown => ({
    type: "message",
    id,
    parentId: "u1",
    timestamp: at,
    message: { role: "assistant", content: [{ type: "text", text: "ok" }], stopReason, timestamp: ms(at) },
  });
  const toolResult = {
    type: "message",
    id: "t1",
    parentId: "a1",
    timestamp: AT,
    message: { role: "toolResult", content: [{ type: "text", text: "user output" }] },
  };
  const info = (name: string, id: string): unknown => ({ type: "session_info", id, parentId: "a1", timestamp: LATER, name });

  it("are those of the project's home, else the machine's", async () => {
    transcripts({ kept: [header("kept"), modelChange, user("p"), assistant("stop")] });
    const homes = { PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR! };
    transcripts({ machine: [header("machine"), modelChange, user("p"), assistant("stop")] });
    assert.deepEqual(await idsOf(at(piSessionProvider, cwd, homes)), ["kept"]);
    assert.deepEqual(await idsOf(at(piSessionProvider, cwd)), ["machine"]);
  });

  it("titles a session by the last session_info in file order, else by the first prompt", async () => {
    transcripts({
      s1: [header("s1"), modelChange, user("Fix the build"), assistant("stop"), info("First", "n1"), info("Second", "n2")],
      s2: [
        header("s2", LATER),
        modelChange,
        toolResult,
        user([
          { type: "image", data: "…" },
          { type: "text", text: "From blocks" },
        ]),
        assistant("stop"),
      ],
      s3: [header("s3", LATER), modelChange, user("Fix the tests"), assistant("stop"), info("Mine", "n1"), info("  ", "n2")],
    });
    const sessions = await at(piSessionProvider, cwd).list();
    assert.deepEqual(
      sessions.map((s) => [s.id, s.title, s.createdAt, s.provisionalTitle]),
      [
        ["s1", "Second", ms(AT), undefined],
        ["s2", "From blocks", ms(LATER), undefined],
        ["s3", "Fix the tests", ms(LATER), undefined],
      ],
      "the header's timestamp is the created time, a blank last session_info is pi's own clear",
    );
  });

  it("takes the last assistant message as the turn's end, an aborted one included", async () => {
    transcripts({
      s1: [header("s1"), modelChange, user("p"), assistant("stop", AT), user("q", "u2"), assistant("aborted", LATER, "a2")],
      s2: [header("s2", LATER), modelChange, user("p")],
    });
    const sessions = await at(piSessionProvider, cwd).list();
    assert.deepEqual(
      sessions.map((s) => [s.id, s.turnEndedAt]),
      [
        ["s1", ms(LATER)],
        ["s2", undefined],
      ],
    );
  });

  it("does not take an assistant message calling a tool as the turn's end", async () => {
    transcripts({
      s1: [header("s1"), modelChange, user("p"), assistant("stop", AT), user("q", "u2"), assistant("toolUse", LATER, "a2"), toolResult],
    });
    const sessions = await at(piSessionProvider, cwd).list();
    assert.deepEqual(
      sessions.map((s) => [s.id, s.turnEndedAt]),
      [["s1", ms(AT)]],
    );
  });

  it("renames by appending a session_info parented to the last entry, and removes by deleting the file", async () => {
    const dir = transcripts({ s1: [header("s1"), modelChange, user("p"), assistant("stop")] });
    await at(piSessionProvider, cwd).rename("s1", "  Renamed  ");
    assert.equal((await at(piSessionProvider, cwd).list())[0].title, "Renamed");
    const lines = fs
      .readFileSync(path.join(dir, fileName("s1")), "utf8")
      .trim()
      .split("\n");
    const appended = JSON.parse(lines[lines.length - 1]) as Record<string, unknown>;
    assert.equal(appended.type, "session_info");
    assert.equal(appended.name, "Renamed");
    assert.equal(appended.parentId, "a1");
    assert.match(String(appended.id), /^[0-9a-f]{8}$/);
    assert.ok(!["m1", "u1", "a1"].includes(String(appended.id)));
    await assert.rejects(at(piSessionProvider, cwd).rename("s1", "  "), /non-empty/);
    await at(piSessionProvider, cwd).remove("s1");
    assert.deepEqual(fs.readdirSync(dir), []);
    // A session already gone resolves (SessionStore.remove).
    await at(piSessionProvider, cwd).remove("s1");
  });

  it("hands over a session's transcript, found by its header where pi renamed the file", async () => {
    const dir = transcripts({ s1: [header("s1"), user("p")], forked: [header("s2"), user("q")] });
    assert.deepEqual(await at(piSessionProvider, cwd).files("s1"), [path.join(dir, fileName("s1"))]);
    assert.deepEqual(await at(piSessionProvider, cwd).files("s2"), [path.join(dir, fileName("forked"))]);
    assert.deepEqual(await at(piSessionProvider, cwd).files("gone"), []);
  });

  it("skips a .jsonl that is no pi transcript, and reads past a broken line", async () => {
    transcripts({
      other: [{ type: "message", id: "x" }],
      s1: [header("s1"), "{ not json", user("Still listed"), assistant("stop")],
    });
    const sessions = await at(piSessionProvider, cwd).list();
    assert.deepEqual(
      sessions.map((s) => [s.id, s.title]),
      [["s1", "Still listed"]],
    );
  });

  it(
    "finds the directory whatever case pi was spawned with",
    { skip: !PLATFORM.pathsIgnoreCase && "where paths ignore case" },
    async () => {
      transcripts({ s1: [header("s1"), modelChange, user("p"), assistant("stop")] }, encodeCwd(cwd).toLowerCase());
      assert.equal((await at(piSessionProvider, cwd).list())[0]?.id, "s1");
    },
  );

  it("lists nothing where pi has never run", async () => {
    process.env.PI_CODING_AGENT_DIR = path.join(os.tmpdir(), "tet-pi-never");
    assert.deepEqual(await at(piSessionProvider, cwd).list(), []);
  });
});

/**
 * Read through the directory TET mounts into an sbx sandbox: paths are the container's
 * (`/c/work/...`, as `toContainerPath` makes them) and the root is the mounted host directory.
 * Only these two inputs differ from the host's.
 */
describe("Antigravity's conversations", () => {
  const cwd = PLATFORM.driveLetters ? "C:\\work\\Repo One" : "/work/repo one";

  interface Conversation {
    title?: string;
    preview?: string;
    folders?: string[];
    parent?: string;
    /** Its annotations file. */
    annotations?: string;
    /** Its transcript's first step. */
    startedAt?: string;
    /** No prompt yet: its folder is there, its times are not set. */
    unprompted?: boolean;
  }

  function conversations(entries: Record<string, Conversation>): { home: string; store: HostSessionStore } {
    const home = tempDir("tet-antigravity-");
    const db = new DatabaseSync(path.join(home, "conversation_summaries.db"));
    db.exec(`CREATE TABLE conversation_summaries (conversation_id text PRIMARY KEY, title text, preview text, workspace_uris text,
      last_modified_time datetime, last_user_input_time datetime, parent_conversation_id text, non_top_level numeric)`);
    for (const [id, { title = "", preview = "", folders = [cwd], parent = "", annotations, startedAt, unprompted }] of Object.entries(
      entries,
    )) {
      const uris = JSON.stringify(folders.map((folder) => pathToFileURL(folder).href));
      db.prepare("INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, 0)").run(
        id,
        title,
        preview,
        uris,
        unprompted ? "0001-01-01 00:00:00+00:00" : "2026-03-04 10:05:00.1234567+00:00",
        unprompted ? "0001-01-01 00:00:00+00:00" : "2026-03-04 10:01:00+00:00",
        parent,
      );
      if (unprompted) {
        fs.mkdirSync(path.join(home, "brain", id), { recursive: true });
      }
      if (annotations !== undefined) {
        fs.mkdirSync(path.join(home, "annotations"), { recursive: true });
        fs.writeFileSync(path.join(home, "annotations", `${id}.pbtxt`), annotations);
      }
      if (startedAt !== undefined) {
        const logs = path.join(home, "brain", id, ".system_generated", "logs");
        fs.mkdirSync(logs, { recursive: true });
        fs.writeFileSync(path.join(logs, "transcript_full.jsonl"), line({ step_index: 0, created_at: startedAt }));
      }
    }
    db.close();
    return { home, store: antigravitySessionProvider.at(home, cwd, "not-run") };
  }

  const REST = "last_user_view_time:{seconds:1798325884  nanos:643728400}  marked_as_unread:false";

  it("are those started in the folder, subagents' left out, oldest first", async () => {
    const { store } = conversations({
      later: { startedAt: LATER },
      first: { startedAt: AT, folders: [cwd, path.join(cwd, "added")] },
      elsewhere: { folders: [path.join(cwd, "sub"), cwd] },
      subagent: { parent: "first" },
    });
    const sessions = await store.list();
    assert.deepEqual(
      sessions.map((session) => [session.id, session.createdAt]),
      [
        ["first", ms(AT)],
        ["later", ms(LATER)],
      ],
    );
    assert.equal(sessions[0].updatedAt, ms("2026-03-04T10:05:00.123Z"));
  });

  it("are as old as their folder before the first prompt", async () => {
    const { home, store } = conversations({ empty: { unprompted: true }, first: { startedAt: AT } });
    const sessions = await store.list();
    assert.deepEqual(
      sessions.map((session) => [session.id, session.createdAt]),
      [
        ["first", ms(AT)],
        ["empty", fs.statSync(path.join(home, "brain", "empty")).birthtimeMs],
      ],
    );
  });

  it("are titled by their annotations, else the index, else the first prompt", async () => {
    const { store } = conversations({
      renamed: { title: "Old", annotations: `tags:"title: \\"x\\""  title:"A \\"new\\" name"  ${REST}` },
      indexed: { title: "Indexed", annotations: REST },
      unnamed: { preview: "Fix the build" },
    });
    const titles = (await store.list()).map(({ id, title, provisionalTitle }) => [id, title, provisionalTitle]);
    assert.deepEqual(titles.sort(), [
      ["indexed", "Indexed", false],
      ["renamed", 'A "new" name', false],
      ["unnamed", "Fix the build", true],
    ]);
  });

  it("are renamed in their annotations, the others kept", async () => {
    const { home, store } = conversations({ named: { title: "Old", annotations: `title:"Old"  ${REST}` }, bare: { title: "Old" } });
    const annotationsOf = (id: string): string => fs.readFileSync(path.join(home, "annotations", `${id}.pbtxt`), "utf8");
    const wanted = 'Büro $& "x" \\ y';
    await store.rename("named", ` ${wanted} `);
    await store.rename("bare", wanted);
    assert.equal(annotationsOf("named"), `title:"Büro $& \\"x\\" \\\\ y"  ${REST}`);
    assert.deepEqual(
      (await store.list()).map(({ title }) => title),
      [wanted, wanted],
    );
    await assert.rejects(store.rename("unknown", "x"), /not found/);
    await assert.rejects(store.rename("named", " "), /non-empty/);
  });

  it("leave nothing behind once the CLI dropped them", async () => {
    const { home, store } = conversations({ kept: { startedAt: AT, annotations: REST } });
    const logs = path.join(home, "brain", "gone", ".system_generated", "logs");
    fs.mkdirSync(logs, { recursive: true });
    fs.writeFileSync(path.join(home, "annotations", "gone.pbtxt"), REST);
    await store.remove("gone");
    assert.equal(fs.existsSync(path.join(home, "brain", "gone")), false);
    assert.deepEqual(fs.readdirSync(path.join(home, "annotations")), ["kept.pbtxt"]);
    assert.equal((await store.files("kept")).length, 1);
    await assert.rejects(store.remove("kept"), "one still listed, whose CLI could not run");
  });

  it("are none where Antigravity has never run", async () => {
    const store = antigravitySessionProvider.at(path.join(tempDir("tet-antigravity-"), "absent"), cwd, "not-run");
    assert.deepEqual(await store.list(), []);
    await store.remove("any");
  });
});

describe("sessions written inside a sandbox", () => {
  const cwd = "/c/work/Repo One";

  it("lists, renames and deletes Claude's sandboxed transcripts", async () => {
    const dir = tempDir("tet-sbx-claude-");
    const projectDir = path.join(dir, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
    fs.mkdirSync(projectDir, { recursive: true });
    fs.writeFileSync(
      path.join(projectDir, "s1.jsonl"),
      [{ type: "user", timestamp: AT, origin: { kind: "human" }, message: { content: "In the sandbox" } }].map(line).join(""),
    );
    const sandbox = claudeSandboxSessions.at(dir, cwd, dir);
    const [session] = await sandbox.list();
    assert.equal(session.id, "s1");
    assert.equal(session.title, "In the sandbox");
    assert.deepEqual(await sandbox.files("s1"), [path.join(projectDir, "s1.jsonl")], "on the host side");
    await sandbox.rename("s1", "Renamed");
    assert.equal((await sandbox.list())[0].title, "Renamed");
    await sandbox.remove("s1");
    assert.deepEqual(await sandbox.list(), []);
  });

  it("lists, renames and deletes Codex's sandboxed rollouts on the mounted files", async () => {
    const dir = tempDir("tet-sbx-codex-");
    const day = path.join(dir, "sessions", "2026", "03", "04");
    fs.mkdirSync(day, { recursive: true });
    for (const [id, at] of [
      ["s1", AT],
      ["s2", LATER],
    ]) {
      fs.writeFileSync(
        path.join(day, `rollout-${id}.jsonl`),
        [
          { type: "session_meta", timestamp: at, payload: { session_id: id, cwd, source: "cli" } },
          { type: "event_msg", payload: { type: "user_message", message: "In the sandbox" } },
        ]
          .map(line)
          .join(""),
      );
    }
    const index = path.join(dir, "session_index.jsonl");
    fs.writeFileSync(index, line({ id: "s1", thread_name: "Named" }));
    const sandbox = codexSandboxSessions.at(dir, cwd, dir);
    const titles = async (): Promise<string[][]> => (await sandbox.list()).map((s) => [s.id, s.title]);
    assert.deepEqual(
      await titles(),
      [
        ["s1", "Named"],
        ["s2", "In the sandbox"],
      ],
      "the name index beside the rollouts is mounted too",
    );

    await sandbox.rename("s2", "  Renamed  ");
    assert.deepEqual(await titles(), [
      ["s1", "Named"],
      ["s2", "Renamed"],
    ]);
    const appended = JSON.parse(fs.readFileSync(index, "utf8").trim().split("\n").at(-1) ?? "") as Record<string, unknown>;
    assert.deepEqual(Object.keys(appended), ["id", "thread_name", "updated_at"]);
    assert.match(String(appended.updated_at), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{7}Z$/, "Codex's seven fractional digits");
    await assert.rejects(sandbox.rename("s2", "  "), /non-empty/);

    assert.deepEqual(await sandbox.files("s1"), [path.join(day, "rollout-s1.jsonl")], "on the host side");
    const indexBefore = fs.readFileSync(index, "utf8");
    await sandbox.remove("s1");
    assert.deepEqual(fs.readdirSync(day), ["rollout-s2.jsonl"]);
    assert.equal(fs.readFileSync(index, "utf8"), indexBefore, "the index is left as it is");
    assert.deepEqual(await titles(), [["s2", "Renamed"]], "a name without its rollout lists nothing");
    // A session already gone resolves (SessionStore.remove).
    await sandbox.remove("s1");
  });

  it("lists, renames and deletes pi's sandboxed transcripts", async () => {
    const dir = tempDir("tet-sbx-pi-");
    // Spelled out, not encodeCwd: pi on the sandbox's Linux encodes the container path, which a
    // win32 host would resolve as `C:\c\work\...`.
    const sessionDir = path.join(dir, "sessions", "--c-work-Repo One--");
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(
      path.join(sessionDir, `${AT.replace(/[:.]/g, "-")}_s1.jsonl`),
      [
        { type: "session", version: 3, id: "s1", timestamp: AT, cwd },
        { type: "model_change", id: "m1", parentId: null, timestamp: AT, provider: "x", modelId: "y" },
        {
          type: "message",
          id: "u1",
          parentId: "m1",
          timestamp: AT,
          message: { role: "user", content: "In the sandbox", timestamp: ms(AT) },
        },
      ]
        .map(line)
        .join(""),
    );
    const sandbox = piSandboxSessions.at(dir, cwd, dir);
    const [session] = await sandbox.list();
    assert.equal(session.id, "s1");
    assert.equal(session.title, "In the sandbox");
    assert.deepEqual(await sandbox.files("s1"), [path.join(sessionDir, `${AT.replace(/[:.]/g, "-")}_s1.jsonl`)], "on the host side");
    await sandbox.rename("s1", "Renamed");
    assert.equal((await sandbox.list())[0].title, "Renamed");
    await sandbox.remove("s1");
    assert.deepEqual(await sandbox.list(), []);
  });

  it("follows no link the sandbox put in its agent folder out to this machine's files", async () => {
    const agentDir = tempDir("tet-sbx-link-");
    const outside = tempDir("tet-sbx-outside-");
    const transcript = [{ type: "user", timestamp: AT, origin: { kind: "human" }, message: { content: "Host" } }].map(line).join("");
    const projectDir = path.join(outside, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
    fs.mkdirSync(projectDir, { recursive: true });
    fs.writeFileSync(path.join(projectDir, "s1.jsonl"), transcript);
    // The sessions folder itself replaced; a junction on win32, where a file symlink needs developer mode.
    fs.symlinkSync(outside, path.join(agentDir, "sessions"), "junction");
    const sandbox = claudeSandboxSessions.at(path.join(agentDir, "sessions"), cwd, agentDir);
    await assert.rejects(sandbox.rename("s1", "$(touch pwned)"), /leads outside/);
    await assert.rejects(sandbox.remove("s1"), /leads outside/);
    assert.equal(fs.readFileSync(path.join(projectDir, "s1.jsonl"), "utf8"), transcript, "left as it was");
  });

  it("has nothing to list where the sandbox never wrote anything", async () => {
    const dir = path.join(os.tmpdir(), "tet-sbx-never");
    for (const sessions of [claudeSandboxSessions, codexSandboxSessions, piSandboxSessions]) {
      const sandbox = sessions.at(dir, cwd, dir);
      assert.deepEqual(await sandbox.list(), []);
      assert.deepEqual(await sandbox.files("s1"), []);
    }
  });
});

describe("the watch on an agent's transcripts", () => {
  it("reports the directory made while only its root was watched, a transcript already in it", async () => {
    const root = tempDir("tet-watch-");
    const dir = path.join(root, "project");
    let changes = 0;
    const watch = watchTranscriptDir(
      root,
      async () => (fs.existsSync(dir) ? dir : undefined),
      () => false,
      () => changes++,
    );
    try {
      await eventually("the root watched", () => watch.watching());
      // As the agent does it: the directory with its first transcript, at once.
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, "s1.jsonl"), line({ type: "user" }));
      await eventually("a change reported once the directory is watched", () => changes > 0);
    } finally {
      watch.stop();
    }
  });

  it("says it watches nothing where the agent never ran, and once stopped", async () => {
    const root = tempDir("tet-watch-");
    const missing = watchTranscriptDir(
      path.join(root, "absent"),
      async () => undefined,
      () => true,
      () => undefined,
    );
    // The lookup and the root's watch are tried a tick after the call.
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(missing.watching(), false, "output lists the sessions instead");
    missing.stop();

    const present = watchTranscriptDir(
      root,
      async () => undefined,
      () => true,
      () => undefined,
    );
    await eventually("the root watched", () => present.watching());
    present.stop();
    assert.equal(present.watching(), false);
  });
});
