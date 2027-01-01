import * as assert from "node:assert/strict";
import * as crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it, type TestContext } from "node:test";
import type { IPty } from "node-pty";
import { HOST_SIDE, SANDBOX_SIDE } from "../../src/shared/ctl-side";
import { PLATFORM } from "../../src/main/util/host-platform";
import { HOST_CALLER, SANDBOX_CALLER } from "../../src/main/ctl/caller-side";
import { tabControlToken } from "../../src/main/terminals/ctl-token";
import { SbxLocalStore } from "../../src/main/sbx/sbx-local";
import { SettingsStore } from "../../src/main/store/settings";
import { buildEnv, storedEnvOf, type TerminalEnv } from "../../src/main/terminals/pty";
import { TerminalSession } from "../../src/main/terminals/terminal-session";
import { accountEnv, sandboxAccountEnv } from "../../src/main/terminals/account-env";
import { PROVIDERS } from "../../src/main/providers";
import type { TabAccount } from "../../src/main/providers/tracker";
import { sessionLinks, linkSession } from "../../src/main/store/session-links";
import { TrackedLinks } from "../../src/main/terminals/tracked-links";
import { HostSetups } from "../../src/main/terminals/host-setup";
import { ReconcileScheduler } from "../../src/main/terminals/reconcile-scheduler";
import { type SessionManagerCallbacks, TabSessionManager } from "../../src/main/terminals/session-manager";
import { SessionManagerRegistry } from "../../src/main/terminals/session-registry";
import { CONTROL_ENV, CONTROL_START_SIZE, type HookEvent } from "../../src/shared/ctl";
import type { ProjectRef } from "../../src/shared/types/project";
import type { TabDescriptor } from "../../src/shared/types/terminals";
import { deferred, eventually, isolateGitConfig, tempDir, withEnv, withEnvAsync } from "../helpers";
import { FakeProcess, NO_CALLBACKS, NO_TERMINAL_ENV, noTrackedLinks, withEmptyPath } from "../helpers/session-manager";
import { reportApplies, REPORT_STALE_MS } from "../../src/main/terminals/turn-order";
import { createProgramResume, PROGRAM_RESUME_TOKEN } from "../../src/main/terminals/program-resume";
import { createProgramStatusReader, PROGRAM_STATUS_QUERY, type ProgramStatus } from "../../src/main/terminals/program-status";
import { applyHookReport, applyProgramStatus, notificationFor } from "../../src/main/terminals/turn-reports";
import { answersQuestion, type TabState } from "../../src/main/terminals/tab-state";

/** terminals/: a tab's turns and marks, its token and environment, when sessions are listed. */

isolateGitConfig("tet-terminals-noglobal");

describe("a turn's notification", () => {
  // A shell tab stands in for an agent: without a version check or sessions, the manager starts
  // nothing.
  it("is left out for a tab on screen, and only while it is", async () => {
    const root = tempDir("tet-notification-");
    const settings = new SettingsStore(root);
    settings.patch({
      notifications: { finished: true, waiting: true, changeRequestOpened: true, changeRequestFailed: true },
    });
    let pushed: TabDescriptor[] = [];
    let told: string[] = [];
    const manager = new TabSessionManager(
      { ref: { projectId: "p" }, path: root, name: () => "repo" },
      root,
      settings,
      new SbxLocalStore(root),
      new HostSetups(root, settings, () => undefined),
      noTrackedLinks(root),
      NO_TERMINAL_ENV,
      {
        ...NO_CALLBACKS,
        onTabs: (_projectId, tabs) => (pushed = tabs),
        onNotification: (_ref, _tabId, { title }) => told.push(title),
      },
    );
    const { tabId } = manager.createTab("shell");
    const hook = (event: HookEvent) => manager.hookEvent(tabId, event, "{}", Date.now(), HOST_CALLER);
    /** The titles a report notified with. */
    const status = (state: ProgramStatus["state"], kind?: string): string[] => {
      told = [];
      manager.programStatus(tabId, { state, kind });
      return told;
    };
    try {
      manager.setOnScreen([tabId]);
      status("working");
      assert.deepEqual(status("done"), [], "a turn finished with its tab on screen");
      assert.notEqual(
        pushed.find((tab) => tab.tabId === tabId)?.finishedAt,
        undefined,
        "the mark is still set: whether it shows is the renderer's call",
      );
      status("working");
      assert.deepEqual(status("blocked", "permission"), []);
      status("idle");
      assert.equal(hook("question").notification, undefined);

      // The renderer reports another tab on screen, or none (focus lost, a dialog up).
      for (const onScreen of [["new-other"], []]) {
        manager.setOnScreen(onScreen);
        hook("prompt-submit");
        status("working");
        assert.match(status("done").join(), /Finished/, `on screen: [${onScreen.join(",")}]`);
        status("working");
        for (const kind of ["permission", "question"]) {
          assert.equal(status("blocked", kind).length, 1, `${kind}, on screen: [${onScreen.join(",")}]`);
          status("working");
        }
        assert.match(hook("question").notification?.title ?? "", /Question/);
        assert.deepEqual(status("blocked", "permission"), [], "one standing already told");
        status("idle");
      }
    } finally {
      await manager.dispose();
    }
  });
});

describe("a tab's reported session", () => {
  it("is ordered by when the reports were made: a late hook of the session left behind does not take it back", async () => {
    await withEmptyPath({}, (manager) => {
      const { tabId } = manager.createTab("claude");
      const at = Date.now();
      manager.hookEvent(tabId, "prompt-submit", '{"session_id":"s1"}', at, HOST_CALLER);
      // `/clear`: the new session starts while the old one's stop hook is still on its way.
      manager.hookEvent(tabId, "session-start", '{"session_id":"s2"}', at + 2000, HOST_CALLER);
      manager.hookEvent(tabId, "question", '{"session_id":"s1"}', at + 1000, HOST_CALLER);
      assert.equal(manager.inspect().find((tab) => tab.tabId === tabId)?.reportedSessionId, "s2");
    });
  });
});

describe("a tab linked to an issue", () => {
  /** "" where it was done. */
  const refusal = (result: { ok: boolean; error?: string }): string => result.error ?? "";

  it("before it has a session links none yet, shows the issue, and is taken off again before it does", async () => {
    const changed: string[] = [];
    const pushed: (number | undefined)[] = [];
    await withEmptyPath(
      { onLinkedSessions: (projectId) => changed.push(projectId), onTabs: (_ref, tabs) => pushed.push(tabs[0]?.linked?.issue) },
      (manager, project) => {
        const { tabId } = manager.createTab("claude");
        assert.deepEqual(manager.link(tabId, { kind: "issue", number: 3 }), { ok: true });
        assert.equal(manager.snapshot()[0].linked?.issue, 3, "its descriptor shows the issue meanwhile");
        assert.deepEqual(manager.unlink(tabId, { kind: "issue", number: 3 }), { ok: true });
        assert.equal(manager.snapshot()[0].linked?.issue, undefined);
        assert.deepEqual(sessionLinks(path.dirname(project), "p", "issue"), {}, "nothing written without a session");
        assert.deepEqual(changed, ["p", "p"]);
        assert.deepEqual(pushed, [undefined, 3, undefined], "each change sent the tabs again");
      },
    );
  });

  it("before it has a session takes the issue from another tab waiting for it, and moves off its own", async () => {
    await withEmptyPath({}, (manager) => {
      const first = manager.createTab("claude").tabId;
      const second = manager.createTab("claude").tabId;
      manager.link(first, { kind: "issue", number: 3 });
      assert.deepEqual(manager.link(second, { kind: "issue", number: 3 }), { ok: true, replacedSession: true });
      assert.deepEqual(manager.link(second, { kind: "issue", number: 7 }), { ok: true, movedFrom: 3 });
      assert.deepEqual(
        manager.snapshot().map((tab) => tab.linked?.issue),
        [undefined, 7],
        "the first gave up the issue",
      );
    });
  });

  it("refuses a tab whose agent keeps no session, and one that is not there", async () => {
    await withEmptyPath({}, (manager) => {
      const { tabId } = manager.createTab("shell");
      assert.match(refusal(manager.link(tabId, { kind: "issue", number: 3 })), /keeps no session/);
      assert.match(refusal(manager.link("new-gone", { kind: "issue", number: 3 })), /closed/);
      assert.match(refusal(manager.unlink("new-gone", { kind: "issue", number: 3 })), /closed/);
    });
  });
});

describe("the links of a project's issues", () => {
  const repository = { projectId: "p" };
  const worktree = { projectId: "p", worktree: "k1" };
  const tab = (tabId: string, sessionId?: string): TabState => ({
    tabId,
    agentId: "claude",
    title: "",
    status: "ready",
    ...(sessionId !== undefined && { sessionId }),
  });

  /** As `TrackedLinks.linksOf` answers it. */
  const linksOfIssue = (links: TrackedLinks, ref: ProjectRef, tabs: TabState[]): [string, number | undefined][] =>
    [...links.linksOf(ref, tabs)].map(([tabId, linked]) => [tabId, linked.issue]);

  it("let one tab wait for an issue across the repository and its worktrees, until it claims its session", () => {
    const root = tempDir("tet-issue-links-");
    const open = new Set(["repository:a", "k1:b"]);
    const changed: string[] = [];
    const links = new TrackedLinks(
      root,
      ({ ref, tabId }) => open.has(`${ref.worktree ?? "repository"}:${tabId}`),
      (projectId) => changed.push(projectId),
    );
    links.link(repository, "a", undefined, { kind: "issue", number: 3 });
    assert.deepEqual(
      links.link(worktree, "b", undefined, { kind: "issue", number: 3 }),
      { replacedSession: true },
      "the repository's tab gives the issue up",
    );
    assert.deepEqual([...linksOfIssue(links, repository, [tab("a")])], []);
    assert.deepEqual([...linksOfIssue(links, worktree, [tab("b")])], [["b", 3]]);

    linkSession(root, repository, "issue", 5, "s1");
    assert.deepEqual(links.link(worktree, "b", undefined, { kind: "issue", number: 5 }), { movedFrom: 3, replacedSession: true });
    assert.deepEqual([...linksOfIssue(links, repository, [tab("c", "s1")])], [], "the waiting tab stands in for the issue's session");
    links.claimed(worktree, "b", "s2");
    assert.equal(sessionLinks(root, "p", "issue")[5]?.sessionId, "s2", "the claimed session takes the issue's place");
    assert.deepEqual([...linksOfIssue(links, worktree, [tab("b", "s2")])], [["b", 5]]);

    links.link(worktree, "b", undefined, { kind: "issue", number: 8 });
    open.delete("k1:b");
    assert.deepEqual([...linksOfIssue(links, worktree, [])], [], "a closed tab waits no more");
    assert.deepEqual(changed, ["p", "p", "p", "p", "p"]);
  });
});

describe("the window closing a tab", () => {
  it("closes one with no session for good, keeping nothing", async () => {
    await withEmptyPath({}, async (manager) => {
      const { tabId } = manager.createTab("claude");
      await manager.closeKeepingSessions([tabId]);
      assert.deepEqual(manager.snapshot(), []);
      assert.deepEqual(manager.archivedSnapshot(), []);
    });
  });

  it("refuses nothing for a tab that is not there", async () => {
    await withEmptyPath({}, async (manager) => {
      await manager.closeKeepingSessions(["new-gone"]);
      assert.deepEqual(await manager.reopenArchived("new-gone"), { ok: true });
      assert.deepEqual(await manager.deleteArchived("new-gone"), { ok: true });
    });
  });
});

describe("tet-ctl archiving a tab", () => {
  it("refuses one with no session and one that is not there, closing neither", async () => {
    await withEmptyPath({}, (manager) => {
      const { tabId } = manager.createTab("claude");
      const shell = manager.createTab("shell").tabId;
      assert.deepEqual(manager.archiveTab(tabId), { ok: false, error: "This claude tab has no session yet" });
      assert.deepEqual(manager.archiveTab(shell), { ok: false, error: "A shell tab keeps no session" });
      assert.deepEqual(manager.archiveTab("new-gone"), { ok: false, error: "The tab is closed" });
      assert.equal(manager.snapshot().length, 2);
    });
  });
});

describe("a restart asked for", () => {
  it("of a tab that is not there starts nothing", async () => {
    await withEmptyPath({}, (manager) => {
      assert.equal(manager.restart("new-gone"), false);
    });
  });
});

describe("a fit reported", () => {
  it("for a tab that is not there leaves nothing for one coming back under its id", async () => {
    const sizes: { cols: number; rows: number }[] = [];
    await withEmptyPath(
      {},
      async (manager) => {
        manager.handleResize("new-gone", 10, 5);
        manager.restore(["new-gone"]);
        assert.equal(manager.start("new-gone"), true);
        await eventually("its process", () => sizes.length === 1);
        assert.deepEqual(sizes, [CONTROL_START_SIZE]);
      },
      (_executable, _args, { cols, rows }) => {
        sizes.push({ cols, rows });
        return new FakeProcess(false) as unknown as IPty;
      },
    );
  });
});

describe("the window's restore", () => {
  it("brings the shells back under their ids, once, a taken id under a new one", async () => {
    await withEmptyPath({}, async (manager) => {
      const { tabId: taken } = manager.createTab("shell");
      manager.restore(["new-earlier-1", taken]);
      const shells = manager.snapshot().map((tab) => [tab.tabId === taken ? "taken" : tab.tabId, tab.agentId]);
      assert.equal(shells.length, 3);
      assert.deepEqual(shells.slice(0, 2), [
        ["taken", "shell"],
        ["new-earlier-1", "shell"],
      ]);
      assert.notEqual(manager.snapshot()[2].tabId, taken);
      manager.restore(["new-earlier-2"]);
      assert.equal(manager.snapshot().length, 3, "a reloaded window brings nothing back twice");
    });
  });

  it("is what the start waits for", async () => {
    await withEmptyPath({}, async (manager) => {
      const booted = manager.bootstrap();
      const early = await Promise.race([booted.then(() => "done"), new Promise((resolve) => setTimeout(() => resolve("waiting"), 100))]);
      assert.equal(early, "waiting");
      assert.equal(manager.isStarting(), true);
      manager.restore([]);
      await booted;
      assert.equal(manager.isStarting(), false);
    });
  });

  it("lists nothing before what goes first has settled", async () => {
    await withEmptyPath({}, async (manager) => {
      const first = deferred();
      const booted = manager.bootstrap(first.promise);
      manager.restore([]);
      let listed = false;
      void manager.listed().then(() => (listed = true));
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(listed, false);
      assert.equal(manager.isStarting(), true);
      first.resolve();
      await booted;
      assert.equal(listed, true);
    });
  });

  it("never meets an id this run hands out", async () => {
    await withEmptyPath({}, async (manager) => {
      const { tabId } = manager.createTab("shell");
      assert.match(tabId, /^new-[0-9a-z]+-\d+$/);
    });
  });
});

describe("a turn's notification", () => {
  const tab = (title: string): TabState => ({ tabId: "t", agentId: "claude", title, status: "running" });
  const all = { finished: true, waiting: true, changeRequestOpened: true, changeRequestFailed: true };

  it("names the project and the session alone, and the mark it stands for", () => {
    assert.deepEqual(notificationFor(tab("Fix the bug"), "finished", "tet", all), {
      title: "Finished [claude]",
      message: "tet - Fix the bug",
      mark: "finished",
      agentId: "claude",
    });
    assert.equal(notificationFor(tab(""), "finished", "tet", all)?.message, "tet", "no title yet");
    assert.deepEqual(notificationFor(tab("x"), "failed", "tet", all), {
      title: "Failed [claude]",
      message: "tet - x",
      mark: "finished",
      agentId: "claude",
    });
    for (const kind of ["permission", "question"] as const) {
      assert.equal(notificationFor(tab("x"), kind, "tet", all)?.mark, "waiting", kind);
    }
  });

  it("is none for a kind the settings switch off", () => {
    assert.equal(notificationFor(tab("x"), "finished", "tet", { ...all, finished: false }), undefined);
    assert.equal(notificationFor(tab("x"), "failed", "tet", { ...all, finished: false }), undefined, "a failed turn ended too");
    assert.equal(notificationFor(tab("x"), "question", "tet", { ...all, waiting: false }), undefined);
  });
});

describe("what in a tab answers a question a hook told", () => {
  it("is Enter, a typed character or Codex's skip key, not the mouse, an arrow or a bare Escape", () => {
    for (const data of ["\r", "\n", "1", "y", "text\r", "\x1d"]) {
      assert.equal(answersQuestion(data), true, JSON.stringify(data));
    }
    for (const data of ["\x1b", "\x1b[A", "\x1b[<0;10;5M", "\t", " "]) {
      assert.equal(answersQuestion(data), false, JSON.stringify(data));
    }
  });
});

describe("the resume command in a tab's output", () => {
  const COMMAND = ["pi", "--session", "s1", "--append-system-prompt", "C:\\a b\\ü.md"];
  const argv = `argv=${COMMAND.map((argument) => Buffer.from(argument).toString("base64")).join(",")}`;
  const report = (token: string, pairs: string): string => {
    const body = `pid=1:time=1800000000:${pairs}`;
    return `\x1b]7577;${body}:mac=${crypto.createHash("sha256").update(`${body}:${token}`).digest("hex")}\x1b\\`;
  };

  it("is read wherever a chunk cuts it", () => {
    const { token, read } = createProgramResume();
    const output = `text${report(token, argv)}more`;
    for (let cut = 0; cut < output.length; cut += 1) {
      assert.deepEqual([...read(output.slice(0, cut)), ...read(output.slice(cut))], [COMMAND], `cut at ${cut}`);
    }
  });

  it("counts only signed with the process's own token, and not where it is taken back", () => {
    const { token, read } = createProgramResume();
    assert.notEqual(token, createProgramResume().token);
    assert.deepEqual(read(report(createProgramResume().token, argv)), []);
    assert.deepEqual(read(report(token, argv).replace("pid=1", "pid=2")), [], "changed after it was signed");
    assert.deepEqual(read(`\x1b]7577;pid=1:time=1:${argv}\x1b\\`), [], "unsigned");
    assert.deepEqual(read(report(token, "clear=1")), []);
  });
});

describe("the program status in a tab's output", () => {
  const osc = (body: string, end = "\x1b\\"): string => `\x1b]7501;${body}${end}`;

  it("is read wherever a chunk cuts it", () => {
    const output = `text${osc("state=working:app=a")}\x1b]0;title\x07${osc("state=blocked:kind=question:msg=V2hpY2ggY29sb3I/", "\x07")}more`;
    const expected = [
      { state: "working", kind: undefined, part: undefined },
      { state: "blocked", kind: "question", part: undefined },
    ];
    assert.deepEqual(createProgramStatusReader()(output), { reports: expected, asked: false });
    for (let cut = 1; cut < output.length; cut += 1) {
      const read = createProgramStatusReader();
      assert.deepEqual([...read(output.slice(0, cut)).reports, ...read(output.slice(cut)).reports], expected, `cut at ${cut}`);
    }
    const read = createProgramStatusReader();
    assert.deepEqual(
      [...output].flatMap((character) => read(character).reports),
      expected,
      "character by character",
    );
  });

  it("leaves out an unknown state, a broken-off one and one too long", () => {
    const read = createProgramStatusReader();
    const refused = [osc("state=napping"), osc("state=done", "\x18"), osc(`state=done:msg=${"A".repeat(5000)}`)];
    assert.deepEqual(read(refused.join("")), { reports: [], asked: false });
    assert.deepEqual(read(`\x1b]7501;state=done:msg=${"A".repeat(5000)}`).reports, [], "never ended");
    assert.deepEqual(read(osc("state=idle")).reports, [{ state: "idle", kind: undefined, part: undefined }], "the next one is read");
  });

  it("says when the program asks for a terminal that reads it", () => {
    const read = createProgramStatusReader();
    assert.equal(read(PROGRAM_STATUS_QUERY.slice(0, 5)).asked, false);
    assert.equal(read(PROGRAM_STATUS_QUERY.slice(5)).asked, true);
    assert.equal(read("more").asked, false, "once");
    assert.equal(read(osc("?", "\x07")).asked, true);
  });

  function reported(): { tab: TabState; report: (state: ProgramStatus["state"], kind?: string, part?: string) => string | undefined } {
    const tab: TabState = { tabId: "t", agentId: "antigravity", title: "", status: "running" };
    let at = Date.now();
    return { tab, report: (state, kind, part) => applyProgramStatus(tab, { state, kind, part }, (at += 10)).notify };
  }

  it("marks a turn, its question and its end once", () => {
    const { tab, report } = reported();
    report("idle");
    report("working");
    assert.equal(tab.inTurn, true);
    assert.equal(report("blocked", "permission"), "permission");
    assert.equal(report("blocked", "permission"), undefined);
    assert.notEqual(tab.waitingAt, undefined);
    report("working");
    assert.equal(tab.waitingAt, undefined);
    assert.equal(tab.inTurn, true);
    assert.equal(report("done"), "finished");
    const { finishedAt } = tab;
    assert.equal(report("done"), undefined, "reported again with a title");
    report("idle");
    assert.equal(tab.inTurn, false);
    assert.equal(tab.finishedAt, finishedAt, "the mark stays");
    report("working");
    assert.equal(report("error"), "failed");
  });

  it("ends one cut short without a mark, and waits for no login", () => {
    const { tab, report } = reported();
    assert.equal(report("blocked", "auth"), undefined);
    assert.equal(tab.waitingAt, undefined);
    report("working");
    report("blocked", "question");
    assert.equal(report("idle"), undefined);
    assert.deepEqual([tab.inTurn, tab.waitingAt, tab.finishedAt], [false, undefined, undefined]);
  });

  it("ends a question asked outside a turn with whatever follows it", () => {
    for (const next of ["idle", "clear", "done", "working"] as const) {
      const { tab, report } = reported();
      report("idle");
      assert.equal(report("blocked", "permission"), "permission");
      assert.ok(!tab.inTurn);
      assert.equal(report(next), undefined);
      assert.equal(tab.waitingAt, undefined, next);
      assert.equal(tab.finishedAt, undefined, next);
      assert.equal(Boolean(tab.inTurn), next === "working", next);
    }
  });

  it("waits while a part does, whose other states say nothing of the turn", () => {
    const { tab, report } = reported();
    // Codex's trust question, before its first own report.
    assert.equal(report("blocked", "permission", "startup/trust"), "permission");
    report("idle");
    assert.notEqual(tab.waitingAt, undefined, "the program is idle beside it");
    report("clear", undefined, "startup/trust");
    assert.equal(tab.waitingAt, undefined);
    report("working");
    report("done", undefined, "agent");
    assert.deepEqual([tab.inTurn, tab.finishedAt], [true, undefined], "a part's end is not the turn's");
    report("blocked", "auth", "agent");
    assert.equal(tab.waitingAt, undefined);
    report("blocked", "question", "a");
    assert.equal(report("blocked", "question", "b"), undefined, "told once");
    report("working", undefined, "a");
    assert.notEqual(tab.waitingAt, undefined, "the other still waits");
    report("working", undefined, "b");
    assert.equal(tab.waitingAt, undefined);
    report("blocked", "permission");
    report("working", undefined, "a");
    assert.notEqual(tab.waitingAt, undefined, "a part working on answers nothing of the program's own");
    report("clear");
    assert.deepEqual([tab.inTurn, tab.waitingAt], [false, undefined], "the program's own clear takes its parts along");
  });

  it("works on while a part does, and ends as the program did with the last of them", () => {
    const { tab, report } = reported();
    const marks = (): unknown[] => [tab.inTurn, tab.finishedAt !== undefined];
    // Claude Code's background command, a second prompt answered while it runs.
    report("working");
    report("working", undefined, "shell");
    report("working");
    assert.equal(report("done"), undefined, "the command still runs");
    assert.deepEqual(marks(), [true, false]);
    // Its end starts a turn of its own.
    report("working");
    report("clear", undefined, "shell");
    assert.deepEqual(marks(), [true, false]);
    assert.equal(report("done"), "finished");
    assert.deepEqual(marks(), [false, true]);

    tab.finishedAt = undefined;
    report("working");
    report("working", undefined, "a");
    report("working", undefined, "b");
    report("error");
    report("blocked", "question", "a");
    report("clear", undefined, "b");
    report("working", undefined, "a");
    assert.deepEqual(marks(), [true, false], "one that asked works on");
    assert.equal(report("done", undefined, "a"), "failed", "no turn follows it");
    assert.deepEqual(marks(), [false, true]);
  });

  it("works on past a turn cut short while a part does, and ends without a mark", () => {
    const { tab, report } = reported();
    report("working");
    report("working", undefined, "shell");
    report("idle");
    assert.equal(tab.inTurn, true);
    assert.equal(report("clear", undefined, "shell"), undefined);
    assert.deepEqual([tab.inTurn, tab.finishedAt], [false, undefined]);

    // Started by the user outside a turn.
    report("working", undefined, "shell");
    assert.equal(tab.inTurn, true);
    assert.equal(report("clear", undefined, "shell"), undefined);
    assert.deepEqual([tab.inTurn, tab.finishedAt], [false, undefined]);
  });

  it("clears the parts beneath one with it, and all with the program", () => {
    const { tab, report } = reported();
    report("working");
    report("working", undefined, "agent/shell");
    report("blocked", "question", "agent/ask");
    report("working", undefined, "agents");
    report("done");
    report("clear", undefined, "agent");
    assert.deepEqual([tab.inTurn, tab.waitingAt, tab.workingParts], [true, undefined, ["agents"]]);
    assert.equal(report("clear"), undefined);
    assert.deepEqual([tab.inTurn, tab.finishedAt, tab.workingParts], [false, undefined, undefined]);
  });

  it("leaves a question a hook told standing, until the next prompt or a turn cut short", () => {
    const { tab, report } = reported();
    report("working");
    assert.equal(applyHookReport(tab, "question", Date.now()).notify, "question");
    report("blocked", "permission");
    report("working");
    assert.notEqual(tab.waitingAt, undefined, "the turn works on");
    assert.equal(report("done"), undefined, "the question told of it");
    report("idle");
    assert.notEqual(tab.waitingAt, undefined, "a key pressed after the turn");
    assert.deepEqual([tab.inTurn, tab.finishedAt], [false, undefined]);
    applyHookReport(tab, "prompt-submit", Date.now());
    assert.equal(tab.waitingAt, undefined);
    report("working");
    applyHookReport(tab, "question", Date.now());
    report("idle");
    assert.equal(tab.waitingAt, undefined, "an Escape takes it along");
  });

  it("keeps a hook's question that came while the program asked one of its own", () => {
    const { tab, report } = reported();
    report("working");
    assert.equal(report("blocked", "permission"), "permission");
    assert.equal(applyHookReport(tab, "question", Date.now()).notify, undefined, "told once");
    applyHookReport(tab, "question", Date.now());
    report("working");
    assert.notEqual(tab.waitingAt, undefined, "the program's own answered");
    assert.equal(applyHookReport(tab, "prompt-submit", Date.now()).changed, true);
    assert.equal(tab.waitingAt, undefined);
  });

  it("keeps the program's own question where the prompt answers a hook's", () => {
    const { tab, report } = reported();
    report("working");
    applyHookReport(tab, "question", Date.now());
    report("blocked", "permission");
    assert.equal(applyHookReport(tab, "prompt-submit", Date.now()).changed, false);
    assert.notEqual(tab.waitingAt, undefined);
    report("working");
    assert.equal(tab.waitingAt, undefined);
  });

  it("is alone in marking an agent's turn, its hooks only naming the session", async () => {
    await withEmptyPath({}, (manager) => {
      const { tabId } = manager.createTab("antigravity");
      manager.hookEvent(tabId, "prompt-submit", '{"conversationId":"c1"}', Date.now(), HOST_CALLER);
      const tab = manager.inspect().find((entry) => entry.tabId === tabId);
      assert.equal(tab?.reportedSessionId, "c1");
      assert.ok(!tab.inTurn);
    });
  });
});

describe("a question reported after its tab's process exited", () => {
  it("marks nothing: the report was sent before the exit and arrived after it", async () => {
    const statuses: string[] = [];
    // A tab in `error` without a process: sbx is missing, so its sandboxed start fails. A pty
    // spawned here would keep node's test runner from exiting (node-pty's pipes outlive the exit).
    await withEmptyPath({ onStatus: (_projectId, _tabId, status) => statuses.push(status) }, async (manager, project) => {
      fs.writeFileSync(path.join(project, "tet.json"), JSON.stringify({ sbx: { enabled: true } }));
      const { tabId } = manager.createTab("pi");
      manager.handleResize(tabId, 80, 24);
      await eventually(
        () => `an error after [${statuses.join(", ")}]`,
        () => statuses.at(-1) === "error",
        10_000,
      );
      assert.deepEqual(manager.hookEvent(tabId, "question", "{}", Date.now(), HOST_CALLER), { stdout: "" });
      const inspected = manager.inspect().find((candidate) => candidate.tabId === tabId);
      assert.equal(inspected?.waitingAt, undefined);
    });
  });
});

describe("a tab of a missing agent", () => {
  it("starts once enabling SBX makes its agent startable", async () => {
    const statuses: string[] = [];
    const notices: string[] = [];
    const callbacks: Partial<SessionManagerCallbacks> = {
      onStatus: (_projectId, _tabId, status) => statuses.push(status),
      onNotice: (_severity, message) => notices.push(message),
    };
    // Ends in sbx's notice, sbx being missing too.
    await withEmptyPath(callbacks, async (manager, project) => {
      const { tabId } = manager.createTab("pi");
      manager.handleResize(tabId, 80, 24);
      await eventually("the tab shows missing", () => statuses.at(-1) === "missing", 10_000);
      fs.writeFileSync(path.join(project, "tet.json"), JSON.stringify({ sbx: { enabled: true } }));
      await manager.sbxSettingsChanged(true);
      await eventually(
        () => `a start after [${statuses.join(", ")}]`,
        () => statuses.at(-1) === "error",
        10_000,
      );
      assert.ok(
        notices.some((notice) => notice.includes("only runs in repo's SBX sandbox")),
        notices.join("\n"),
      );
    });
  });
});

describe("a sandboxed tab's control token", () => {
  it("differs from the same tab's on the host, so its limits outlive the tab", () => {
    const host = tabControlToken("run-token", { projectId: "p" }, "tab-1", HOST_SIDE);
    const sandboxed = tabControlToken("run-token", { projectId: "p" }, "tab-1", SANDBOX_SIDE);
    assert.notEqual(host, sandboxed);
    // Nothing is kept per tab: the control server reads the side off whichever of the two matches,
    // so a process left in the sandbox is answered by the rules its tab started under even once the
    // tab and its project are closed.
  });
});

function terminalWith(env: Record<string, string>, binDir?: string): TerminalEnv {
  return { ...NO_TERMINAL_ENV, control: () => ({ token: "", port: 0, cliPath: "", binDir, env }) };
}

describe("a terminal's environment", () => {
  it("puts TET's own above the machine's, and a saved command's above all", () => {
    const terminal = terminalWith({ TET_TEST_OUTER: "inner", TET_TEST_CONTROL: "control" });
    const env = withEnv({ TET_TEST_MACHINE: "machine", TET_TEST_OUTER: "outer" }, () =>
      buildEnv(terminal, {
        env: { TET_TEST_MACHINE: "default", TET_TEST_AGENT: "agent" },
        own: { TET_TEST_OWN: "own", TET_TEST_CONTROL: "own" },
        envOverride: { TET_TEST_OWN: "command" },
      }),
    );
    assert.equal(env.TET_TEST_MACHINE, "machine", "the machine's beats the agent's default");
    assert.equal(env.TET_TEST_AGENT, "agent", "the agent's default stands where the machine has none");
    // A TET started from its own shell tab has the outer app's value in process.env.
    assert.equal(env.TET_TEST_OUTER, "inner", "TET's own beats what an outer TET left");
    assert.equal(env.TET_TEST_CONTROL, "own", "the tab's own beats the app-wide");
    assert.equal(env.TET_TEST_OWN, "command", "a saved command's beats everything");
  });

  it("sets the variables kept in TET over the machine's own, and none in a sandbox", () => {
    const stored = { TET_TEST_STORED: "first", TET_TEST_MACHINE: "stored" };
    const terminal = NO_TERMINAL_ENV;
    // TET_KEPT_ENV is set and unset below, and an outer TET leaves its own in process.env.
    withEnv({ TET_TEST_MACHINE: "machine", TET_KEPT_ENV: process.env.TET_KEPT_ENV }, () => {
      const env = buildEnv(terminal, { env: { TET_TEST_STORED: "agent" }, stored });
      assert.equal(env.TET_TEST_STORED, "first", "above an agent's default");
      assert.equal(env.TET_TEST_MACHINE, "stored", "above the machine's own");
      assert.equal(buildEnv(terminal, { side: SANDBOX_CALLER, stored }).TET_TEST_MACHINE, "machine", "a sandbox keeps the machine's");
      assert.equal(env.TET_KEPT_ENV, "TET_TEST_STORED,TET_TEST_MACHINE", "what it got from TET, named");
      assert.deepEqual(storedEnvOf(HOST_CALLER, stored), {
        TET_TEST_STORED: "first",
        TET_TEST_MACHINE: "stored",
        TET_KEPT_ENV: "TET_TEST_STORED,TET_TEST_MACHINE",
      });
      assert.deepEqual(storedEnvOf(SANDBOX_CALLER, stored), {}, "a sandbox gets none");
      // A TET started from a tab of another inherits that one's list; its own tabs get their own.
      process.env.TET_KEPT_ENV = "OUTER";
      assert.equal(buildEnv(terminal, {}).TET_KEPT_ENV, undefined, "none kept, none named");
      const nested = withEnv({ [PROGRAM_RESUME_TOKEN]: "outer" }, () => buildEnv(terminal, {}));
      assert.equal(nested[PROGRAM_RESUME_TOKEN], undefined, "nor a token of the terminal TET was started from");
      delete process.env.TET_KEPT_ENV;
      assert.equal(buildEnv(terminal, { side: SANDBOX_CALLER, stored }).TET_TEST_STORED, undefined, "a sandbox gets none");
    });
  });

  it("sets a tab's account like the variables kept in TET, named with them, and none in a sandbox", () => {
    const stored = { TET_TEST_STORED: "stored" };
    const account = { TET_TEST_ACCOUNT: "token" };
    assert.deepEqual(storedEnvOf(HOST_CALLER, stored, account), {
      TET_TEST_ACCOUNT: "token",
      TET_TEST_STORED: "stored",
      TET_KEPT_ENV: "TET_TEST_ACCOUNT,TET_TEST_STORED",
    });
    assert.equal(buildEnv(NO_TERMINAL_ENV, { stored, account }).TET_TEST_ACCOUNT, "token");
    assert.deepEqual(storedEnvOf(SANDBOX_CALLER, stored, account), {}, "a sandbox gets none");
  });

  /** Its processes leave on Ctrl+C. */
  function restartable(): { session: TerminalSession; spawned: (Record<string, string> | undefined)[]; writes: string[] } {
    const spawned: (Record<string, string> | undefined)[] = [];
    const writes: string[] = [];
    const session = new TerminalSession(
      "command",
      { cwd: ".", stored: { TET_TEST_STORED: "first" }, terminalEnv: NO_TERMINAL_ENV },
      { onOutput: () => undefined, onStatusChange: () => undefined },
      1,
      [],
      (_executable, _args, options) => {
        spawned.push(options.stored);
        const proc = new FakeProcess(false);
        const write = proc.write.bind(proc);
        proc.write = (data: string) => {
          writes.push(data);
          write(data);
        };
        return proc as unknown as IPty;
      },
    );
    session.markInstalled(true);
    session.ensureStarted(80, 24);
    return { session, spawned, writes };
  }

  it("respawns in place with the variables kept in TET as they are at the restart, the old one asked to quit", async () => {
    const { session, spawned, writes } = restartable();
    void session.restart({ stored: { TET_TEST_STORED: "second" } });
    // The fake leaves a moment after its Ctrl+C.
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(writes, ["\x03"], "asked to quit before any kill");
    assert.deepEqual(spawned, [{ TET_TEST_STORED: "first" }, { TET_TEST_STORED: "second" }]);
  });

  it("respawns nothing when stopped while a restart stops it", async () => {
    const { session, spawned } = restartable();
    void session.restart({ stored: { TET_TEST_STORED: "second" } });
    await session.stop();
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(spawned, [{ TET_TEST_STORED: "first" }]);
  });

  it("replaces the machine's variable spelled in another case, where names ignore case", { skip: !PLATFORM.envNamesIgnoreCase }, () => {
    const env = withEnv({ TET_TEST_CASE: "machine" }, () => buildEnv(NO_TERMINAL_ENV, { stored: { tet_test_case: "stored" } }));
    const names = Object.keys(env).filter((name) => name.toUpperCase() === "TET_TEST_CASE");
    assert.deepEqual(
      names.map((name) => env[name]),
      ["stored"],
      "one variable, TET's",
    );
  });

  it("gives a terminal its own tab's control token, never the run's", () => {
    const terminal = terminalWith({ [CONTROL_ENV.token]: "run-token" });
    const env = buildEnv(terminal, { own: { [CONTROL_ENV.projectId]: "p1", [CONTROL_ENV.tabId]: "tab-1" } });
    assert.equal(env[CONTROL_ENV.token], tabControlToken("run-token", { projectId: "p1" }, "tab-1", HOST_SIDE));
    assert.notEqual(env[CONTROL_ENV.token], tabControlToken("run-token", { projectId: "p1" }, "tab-2", HOST_SIDE), "another tab's differs");
    const inSandbox = buildEnv(terminal, {
      own: { [CONTROL_ENV.projectId]: "p1", [CONTROL_ENV.tabId]: "tab-1" },
      side: SANDBOX_CALLER,
    });
    assert.equal(
      inSandbox[CONTROL_ENV.token],
      tabControlToken("run-token", { projectId: "p1" }, "tab-1", SANDBOX_SIDE),
      "the sandbox is in it",
    );
  });

  it("gives a worktree's terminal a token of that worktree, and no outer TET's ids", () => {
    const terminal = terminalWith({ [CONTROL_ENV.token]: "run-token" });
    const inherited = { worktree: process.env[CONTROL_ENV.worktree], tab: process.env[CONTROL_ENV.tabId] };
    // A TET started from a worktree tab of another TET inherits that tab's ids.
    process.env[CONTROL_ENV.worktree] = "outer";
    process.env[CONTROL_ENV.tabId] = "outer-tab";
    try {
      const main = buildEnv(terminal, { own: { [CONTROL_ENV.projectId]: "p1", [CONTROL_ENV.tabId]: "tab-1" } });
      assert.equal(main[CONTROL_ENV.worktree], undefined, "the repository's tab names no worktree");
      const env = buildEnv(terminal, {
        own: { [CONTROL_ENV.projectId]: "p1", [CONTROL_ENV.worktree]: "k3f9a2c1", [CONTROL_ENV.tabId]: "tab-1" },
      });
      assert.equal(env[CONTROL_ENV.worktree], "k3f9a2c1");
      assert.equal(env[CONTROL_ENV.token], tabControlToken("run-token", { projectId: "p1", worktree: "k3f9a2c1" }, "tab-1", HOST_SIDE));
      assert.notEqual(env[CONTROL_ENV.token], main[CONTROL_ENV.token], "the repository's tab of that id has another");
    } finally {
      for (const [name, value] of [
        [CONTROL_ENV.worktree, inherited.worktree],
        [CONTROL_ENV.tabId, inherited.tab],
      ] as const) {
        if (value === undefined) {
          delete process.env[name];
        } else {
          process.env[name] = value;
        }
      }
    }
  });

  it("prepends the launcher directory to PATH under whatever name PATH has", () => {
    const key = Object.keys(process.env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
    const before = process.env[key] ?? "";
    const terminal = terminalWith({}, "/tet/bin");
    const env = buildEnv(terminal, {});
    assert.equal(env[key], `/tet/bin${path.delimiter}${before}`);
    assert.equal(Object.keys(env).filter((name) => name.toUpperCase() === "PATH").length, 1, "one PATH, not two");
  });

  it("lets a saved command's PATH replace one spelled Path, where names ignore case", { skip: !PLATFORM.envNamesIgnoreCase }, () => {
    const terminal = NO_TERMINAL_ENV;
    // A TET started from the desktop inherits `Path`, whatever spelling a tet.json uses.
    const env = buildEnv(terminal, { own: { Path: "inherited" }, envOverride: { PATH: "command" } });
    const names = Object.keys(env).filter((name) => name.toUpperCase() === "PATH");
    assert.deepEqual(
      names.map((name) => env[name]),
      ["command"],
    );
  });
});

describe("what a host tab gets of its project's account", () => {
  const ACCOUNT: TabAccount = { provider: PROVIDERS.gitlab, host: "gitlab.example.com", user: "mira", token: "glpat" };
  const FULL = {
    GITLAB_TOKEN: "glpat",
    GITLAB_HOST: "https://gitlab.example.com",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "credential.https://gitlab.example.com.interactive",
    GIT_CONFIG_VALUE_0: "false",
    GIT_ASKPASS: "askpass.sh",
    TET_ASKPASS_ORIGIN: "https://gitlab.example.com",
    TET_ASKPASS_USER: "mira",
    TET_ASKPASS_TOKEN: "glpat",
  };
  // The tests may run in a TET tab, which has some of these from its TET, named in TET_KEPT_ENV,
  // which machineSets reads.
  const NONE = { ...Object.fromEntries(Object.keys(FULL).map((name) => [name, undefined])), TET_KEPT_ENV: undefined };

  it("names the token for the host's CLI and hands it to git for that host alone, after the user's helper", () => {
    assert.deepEqual(
      withEnv(NONE, () => accountEnv(ACCOUNT, "askpass.sh", {})),
      FULL,
    );
  });

  it("leaves out a set whole where the machine or a stored variable has one of its names", () => {
    const machine = withEnv({ ...NONE, GITLAB_TOKEN: "own" }, () => accountEnv(ACCOUNT, "askpass.sh", {}));
    assert.equal(machine.GITLAB_TOKEN, undefined, "the machine's own token wins");
    assert.equal(machine.GITLAB_HOST, undefined, "and no host beside it");
    assert.equal(machine.TET_ASKPASS_TOKEN, "glpat", "git's login is a set of its own");
    const stored = withEnv(NONE, () => accountEnv(ACCOUNT, "askpass.sh", { GIT_ASKPASS: "mine" }));
    assert.equal(stored.GIT_CONFIG_COUNT, undefined, "nothing of git's beside an askpass of the user's");
    assert.equal(stored.GITLAB_TOKEN, "glpat");
  });
});

describe("what a sandboxed tab gets of the account passed on", () => {
  const ACCOUNT: TabAccount = { provider: PROVIDERS.gitlab, host: "gitlab.example.com", user: "mira", token: "gl%pat$x" };

  it("names the token for the host's CLI, over the placeholder sbx sets for gh", () => {
    const gitlab = sandboxAccountEnv(ACCOUNT);
    assert.equal(gitlab.GITLAB_TOKEN, "gl%pat$x");
    assert.equal(gitlab.GITLAB_HOST, "https://gitlab.example.com");
    assert.equal(gitlab.GH_TOKEN, undefined);
    const github = sandboxAccountEnv({ ...ACCOUNT, provider: PROVIDERS.github, host: "github.com" });
    assert.deepEqual([github.GITHUB_TOKEN, github.GH_TOKEN], ["gl%pat$x", "gl%pat$x"]);
    const enterprise = sandboxAccountEnv({ ...ACCOUNT, provider: PROVIDERS.github, host: "github.example.com" });
    assert.deepEqual(
      [enterprise.GITHUB_ENTERPRISE_TOKEN, enterprise.GH_HOST, enterprise.GH_TOKEN],
      ["gl%pat$x", "github.example.com", undefined],
    );
  });

  it("answers git with the login for that host alone", () => {
    const filled = (protocol: string, host: string): string =>
      spawnSync("git", ["credential", "fill"], {
        cwd: tempDir("tet-account-"),
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "", SSH_ASKPASS: "", ...sandboxAccountEnv(ACCOUNT) },
        input: `protocol=${protocol}\nhost=${host}\n\n`,
        encoding: "utf8",
      }).stdout;
    assert.match(filled("https", "gitlab.example.com"), /username=mira\r?\npassword=gl%pat\$x\r?\n/);
    assert.equal(filled("https", "evil.example.com"), "");
    assert.equal(filled("https", "gitlab.example.com:8443"), "");
    assert.equal(filled("http", "gitlab.example.com"), "");
  });
});

describe("when an agent's sessions are listed again", () => {
  /** Its listings are counted, on the test's mocked clock. */
  const scheduler = (
    t: TestContext,
    unsettled = false,
    working = false,
  ): { schedule: (delayMs?: number) => void; watched: () => void; runs: () => number } => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    let runs = 0;
    const reconciler = new ReconcileScheduler({
      reconcile: async () => {
        runs++;
      },
      titlesUnsettled: () => unsettled,
      working: () => working,
      disposed: () => false,
    });
    return { schedule: (delayMs) => reconciler.schedule(delayMs), watched: () => reconciler.watched(), runs: () => runs };
  };

  it("keeps a watcher's early listing when output arrives before it is due", (t) => {
    const { schedule, runs } = scheduler(t);
    schedule(300);
    schedule();
    t.mock.timers.tick(300);
    assert.equal(runs(), 1, "output did not push the watcher's listing back to its own debounce");
  });

  it("lists soon after a watcher's event outside a turn", (t) => {
    const { watched, runs } = scheduler(t);
    watched();
    t.mock.timers.tick(300);
    assert.equal(runs(), 1);
  });

  // A turn's watcher events are debounced and capped as output is.
  for (const { trigger, working, last, debounces, caps } of [
    {
      trigger: "watched",
      working: true,
      last: "write",
      debounces: "debounces a turn's watcher events as output, into one listing once it goes quiet",
      caps: "lists a turn's watcher events by the cap while a title is unknown",
    },
    {
      trigger: "schedule",
      working: false,
      last: "chunk",
      debounces: "debounces a burst of output into one listing once it goes quiet",
      caps: "lists by the cap however long the output keeps coming while a title is unknown",
    },
  ] as const) {
    it(debounces, (t) => {
      const { [trigger]: arrive, runs } = scheduler(t, false, working);
      arrive();
      t.mock.timers.tick(4000);
      arrive();
      t.mock.timers.tick(4000);
      assert.equal(runs(), 0, `still within the debounce of the last ${last}`);
      t.mock.timers.tick(1000);
      assert.equal(runs(), 1);
    });

    it(caps, (t) => {
      const { [trigger]: arrive, runs } = scheduler(t, true, working);
      for (let elapsed = 0; elapsed < 10_000; elapsed += 1000) {
        arrive();
        t.mock.timers.tick(1000);
      }
      assert.equal(runs(), 1);
    });
  }
});

describe("whether a tab works a turn", () => {
  // Shell tabs stand in for agents; an empty PATH keeps the managers' install checks from starting
  // anything.
  it("is told on each change across the open repository and worktrees, and ends with one closed", async () => {
    const root = tempDir("tet-working-");
    const worktreeDir = path.join(root, "worktree");
    fs.mkdirSync(worktreeDir);
    const told: boolean[] = [];
    await withEnvAsync({ PATH: path.join(root, "empty") }, async () => {
      const registry = new SessionManagerRegistry(root, new SettingsStore(root), new SbxLocalStore(root), NO_TERMINAL_ENV, {
        ...NO_CALLBACKS,
        onLinkedSessions: () => undefined,
        onWorking: (working) => told.push(working),
      });
      const repository = registry.open({ ref: { projectId: "p" }, path: root, name: () => "repo" });
      const worktree = registry.open({ ref: { projectId: "p", worktree: "w" }, path: worktreeDir, name: () => "w" });
      const first = repository.createTab("shell").tabId;
      const second = worktree.createTab("shell").tabId;
      try {
        repository.programStatus(first, { state: "working" });
        worktree.programStatus(second, { state: "working" });
        assert.deepEqual(told, [true], "once, for the first");
        repository.programStatus(first, { state: "done" });
        assert.deepEqual(told, [true], "the worktree's tab still works");
        worktree.programStatus(second, { state: "blocked", kind: "question" });
        assert.deepEqual(told, [true, false], "a question waits on the user, it does not work");
        repository.programStatus(first, { state: "working" });
        assert.deepEqual(told, [true, false, true]);
        await registry.close({ projectId: "p" });
        assert.deepEqual(told, [true, false, true, false], "a closed repository's turn ends with it");
      } finally {
        await registry.disposeAll();
      }
    });
  });
});

describe("which of two hook reports counts", () => {
  // The wrong way round, a tab would go back to the session it left.
  it("drops the one that lost the race, and takes one whose clock jumped backwards", () => {
    const now = Date.now();
    assert.equal(reportApplies(undefined, now), true, "nothing has been applied here yet");
    assert.equal(reportApplies(now, now), true, "the same moment still counts");
    assert.equal(reportApplies(now, now + 5), true, "newer than the last one");
    assert.equal(reportApplies(now, now - 200), false, "still in flight when the newer one landed");
    assert.equal(reportApplies(now, now - REPORT_STALE_MS - 1), true, "a clock that moved, not a race");
  });
});
