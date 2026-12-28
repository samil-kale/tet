import * as assert from "node:assert/strict";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import { describe, it, mock } from "node:test";
import type { IPty } from "node-pty";
import type { SessionProvider } from "../../src/main/agents/agent";
import { PROGRAM_RESUME_TOKEN } from "../../src/main/terminals/program-resume";
import { claudeAgent } from "../../src/main/agents/claude";
import { setAgentHomes, type AgentHomes } from "../../src/main/agents/homes";
import { HOST_CALLER } from "../../src/main/ctl/caller-side";
import { PROGRAM_STATUS_QUERY } from "../../src/main/terminals/program-status";
import { PlaceResolver, type AgentPlaces } from "../../src/main/terminals/place-resolver";
import type { TabSessionManager } from "../../src/main/terminals/session-manager";
import { HostPlace, type LaunchInput } from "../../src/main/terminals/tab-place";
import type { TabState } from "../../src/main/terminals/tab-state";
import { PLATFORM } from "../../src/main/util/host-platform";
import type { TabDescriptor } from "../../src/shared/types/terminals";
import { deferred, eventually, sleep } from "../helpers";
import { FakeProcess, withEmptyPath } from "../helpers/session-manager";

/** terminals/tab-runs.ts, through its session manager: a tab's process from its start to its end,
 *  and what happens when the window acts meanwhile. The pty and the session store are stand-ins, so
 *  any race is held open on purpose. */

/** The tab of the one session listed: a restored tab goes by its session's id. */
const TAB = "s1";
/** Listed in another home (`WORK`). */
const WORK_TAB = "w1";
const WORK = { CLAUDE_CONFIG_DIR: "work" };
/** A home without sessions. */
const EMPTY = { CLAUDE_CONFIG_DIR: "empty" };
/** Long enough for a start still underway to have spawned. */
const SETTLE_MS = 100;
/** Past TerminalSession's whole stop, which waits for a process that outlives it. */
const OUTLIVED_STOP_MS = 5000;

interface Lifecycle {
  manager: TabSessionManager;
  /** Oldest first. */
  processes: FakeProcess[];
  /** What happened to sessions and terminals, in order. */
  log: string[];
  notices: string[];
  /** The next process ignores being asked to quit and killed. */
  hangNext: () => void;
  /** Lists the session `id` too. */
  listAlso: (id: string) => void;
  /** Session deletes throw until set back. */
  failRemoves: (fails: boolean) => void;
  /** `TAB`, its process running. */
  runningTab: () => Promise<string>;
  /** `TAB`, fitted, its start held until `open`. */
  heldTab: () => Promise<{ tabId: string; open: () => void }>;
  /** Holds every listing of sessions until `open`. */
  holdLists: () => { open: () => void };
  ids: () => { open: string[]; archived: string[] };
  /** Waits for the `count`th process. */
  spawned: (count: number, ms?: number) => Promise<void>;
  tab: (tabId: string) => TabDescriptor | undefined;
  /** Not exited. */
  live: () => number;
  /** The agent's arguments, oldest first. */
  starts: string[][];
  /** The token for resume reports each process got, in order. */
  tokens: (string | undefined)[];
}

/**
 * Runs `use` over a manager that brought up `TAB`, a Claude Code tab restored from its session:
 * its real definition for its hooks and quitting, its sessions stand-ins, nothing of it running
 * (PATH is empty) and no version check or sandbox in the way.
 */
async function withLifecycle(use: (lifecycle: Lifecycle) => Promise<void>): Promise<void> {
  const processes: FakeProcess[] = [];
  const log: string[] = [];
  const notices: string[] = [];
  const starts: string[][] = [];
  const tokens: (string | undefined)[] = [];
  let hanging = false;
  let launchGate: Promise<void> | undefined;
  let listGate: Promise<void> | undefined;
  let removesFail = false;
  const alsoListed: string[] = [];
  const sessions: SessionProvider = {
    homeEnv: "CLAUDE_CONFIG_DIR",
    home: (homes) => homes.CLAUDE_CONFIG_DIR ?? "default",
    resumeArgs: (id) => ["--resume", id],
    at: (home) => ({
      list: async () => {
        await listGate;
        const id = home === WORK.CLAUDE_CONFIG_DIR ? WORK_TAB : TAB;
        const listed = home === EMPTY.CLAUDE_CONFIG_DIR ? [] : [id, ...alsoListed];
        return listed.map((sessionId) => ({ id: sessionId, title: "session", updatedAt: 1, createdAt: 1 }));
      },
      remove: async (id) => {
        log.push(`removed ${id}`);
        if (removesFail) {
          throw new Error("locked");
        }
      },
      rename: async (id, title) => {
        log.push(`renamed ${id}: ${title}`);
      },
      files: () => Promise.resolve(["session.jsonl"]),
    }),
  };

  const { install, sandbox, sessions: ownSessions } = claudeAgent;
  Object.assign(claudeAgent, { install: undefined, sandbox: undefined, sessions });
  const launches = mock.method(HostPlace.prototype, "launch", async (input: LaunchInput) => {
    starts.push(input.agentArgs([]));
    await launchGate;
    return { executable: "agent", args: [] };
  });
  const terminals = mock.method(PLATFORM, "externalTerminals", () => {
    log.push("terminal opened");
    return [{ command: process.execPath, args: ["-e", ""] }];
  });
  try {
    await withEmptyPath(
      { onNotice: (_severity, message) => notices.push(message) },
      async (manager) => {
        manager.restore([]);
        await manager.bootstrap();
        const tab = (tabId: string): TabDescriptor | undefined => manager.snapshot().find((candidate) => candidate.tabId === tabId);
        try {
          await use({
            manager,
            processes,
            log,
            notices,
            hangNext: () => {
              hanging = true;
            },
            listAlso: (id) => alsoListed.push(id),
            failRemoves: (fails) => {
              removesFail = fails;
            },
            runningTab: async () => {
              manager.handleResize(TAB, 80, 24);
              await eventually("the tab runs", () => tab(TAB)?.status === "running");
              return TAB;
            },
            heldTab: async () => {
              const gate = deferred();
              launchGate = gate.promise;
              manager.handleResize(TAB, 80, 24);
              await sleep(SETTLE_MS);
              return { tabId: TAB, open: gate.resolve };
            },
            holdLists: () => {
              const gate = deferred();
              listGate = gate.promise;
              return { open: gate.resolve };
            },
            ids: () => ({
              open: manager.snapshot().map(({ tabId }) => tabId),
              archived: manager.archivedSnapshot().map(({ tabId }) => tabId),
            }),
            spawned: (count, ms) => eventually(`process ${count}`, () => processes.length === count, ms),
            tab,
            live: () => processes.filter((candidate) => !candidate.exited).length,
            starts,
            tokens,
          });
        } finally {
          for (const process of processes) {
            process.exit();
          }
        }
      },
      (_executable, _args, options) => {
        tokens.push(options.own?.[PROGRAM_RESUME_TOKEN]);
        const process = new FakeProcess(hanging);
        hanging = false;
        processes.push(process);
        return process as unknown as IPty;
      },
    );
  } finally {
    setAgentHomes("p", {});
    terminals.mock.restore();
    launches.mock.restore();
    Object.assign(claudeAgent, { install, sandbox, sessions: ownSessions });
  }
}

describe("a restart clicked twice", () => {
  it("of a running tab starts one process", async () => {
    await withLifecycle(async ({ manager, processes, runningTab, spawned, tab, live }) => {
      const tabId = await runningTab();
      assert.ok(manager.restartTab(tabId, true));
      assert.equal(manager.restartTab(tabId, true), undefined);
      await spawned(2);
      await sleep(SETTLE_MS);
      assert.equal(processes.length, 2);
      assert.equal(live(), 1);
      assert.equal(tab(tabId)?.status, "running");
    });
  });

  it("of a stopped tab starts one process", async () => {
    await withLifecycle(async ({ manager, processes, runningTab, spawned, tab, live }) => {
      const tabId = await runningTab();
      processes[0]?.exit();
      assert.equal(tab(tabId)?.status, "stopped");
      void manager.restartTab(tabId);
      void manager.restartTab(tabId);
      await spawned(2);
      await sleep(SETTLE_MS);
      assert.equal(processes.length, 2);
      assert.equal(live(), 1);
    });
  });
});

describe("a tab acted on while its start is underway", () => {
  it("closed, spawns nothing", async () => {
    await withLifecycle(async ({ manager, processes, heldTab }) => {
      const { tabId, open } = await heldTab();
      await manager.closeTabs([tabId]);
      open();
      await sleep(SETTLE_MS);
      assert.equal(processes.length, 0);
    });
  });

  it("archived, reopened and fitted again, spawns one process", async () => {
    await withLifecycle(async ({ manager, processes, heldTab, spawned, tab, live }) => {
      const { tabId, open } = await heldTab();
      await manager.closeKeepingSessions([tabId]);
      await manager.reopenArchived(tabId);
      manager.handleResize(tabId, 80, 24);
      open();
      await spawned(1);
      await sleep(SETTLE_MS);
      assert.equal(processes.length, 1);
      assert.equal(live(), 1);
      assert.equal(tab(tabId)?.status, "running");
    });
  });

  it("disposed with its repository or worktree, spawns nothing", async () => {
    await withLifecycle(async ({ manager, processes, heldTab }) => {
      const { open } = await heldTab();
      await manager.dispose();
      open();
      await sleep(SETTLE_MS);
      assert.equal(processes.length, 0);
    });
  });

  it("opened in a terminal, spawns nothing beside it", async () => {
    await withLifecycle(async ({ manager, processes, heldTab, tab }) => {
      const { tabId, open } = await heldTab();
      await manager.openInTerminal(tabId);
      open();
      await sleep(SETTLE_MS);
      assert.equal(processes.length, 0);
      assert.equal(tab(tabId)?.status, "stopped");
    });
  });
});

describe("a tab acted on while a restart's process quits", () => {
  it("closed, starts nothing more", async () => {
    await withLifecycle(async ({ manager, processes, runningTab, live }) => {
      const tabId = await runningTab();
      void manager.restartTab(tabId, true);
      await manager.closeTabs([tabId]);
      await sleep(SETTLE_MS);
      assert.equal(processes.length, 1);
      assert.equal(live(), 0);
      assert.deepEqual(manager.snapshot(), []);
    });
  });

  it("archived, starts nothing more", async () => {
    await withLifecycle(async ({ manager, processes, runningTab, live }) => {
      const tabId = await runningTab();
      void manager.restartTab(tabId, true);
      await manager.closeKeepingSessions([tabId]);
      await eventually("the process quits", () => live() === 0);
      await sleep(SETTLE_MS);
      assert.equal(processes.length, 1);
      assert.equal(manager.archivedSnapshot().length, 1);
    });
  });
});

describe("a running tab archived", () => {
  it("by tet-ctl leaves the open tabs with its session kept, as the window's close does", async () => {
    await withLifecycle(async ({ manager, runningTab, ids, live }) => {
      const tabId = await runningTab();
      assert.equal(manager.archiveRefusal(tabId), undefined);
      assert.deepEqual(manager.archiveTab(tabId), { ok: true });
      assert.deepEqual(ids(), { open: [], archived: [TAB] });
      await eventually("the process quits", () => live() === 0);
    });
  });

  it("comes back waiting for its first start, as a tab never started does", async () => {
    await withLifecycle(async ({ manager, runningTab, spawned, tab, live }) => {
      const tabId = await runningTab();
      await manager.closeKeepingSessions([tabId]);
      await eventually("the process quits", () => live() === 0);
      assert.equal(manager.archivedSnapshot()[0]?.status, "ready");
      assert.deepEqual(await manager.reopenArchived(tabId), { ok: true });
      assert.equal(tab(tabId)?.status, "ready");
      assert.equal(manager.start(tabId), true, "tabs-start takes it");
      await spawned(2);
    });
  });
});

describe("a tab opened on a file", () => {
  it("writes it where the tab runs at its first start, names it in its first prompt, and gives that once", async () => {
    await withLifecycle(async ({ manager, spawned, starts, tab }) => {
      const { tabId } = manager.createTabOnFile("claude", {
        name: "issue-7.md",
        content: "The text",
        prompt: "Read it:",
        title: "Issue: #7",
      });
      assert.equal(starts.length, 0, "nothing runs before its first fit");
      manager.handleResize(tabId, 80, 24);
      await spawned(1);
      await eventually("the tab runs", () => tab(tabId)?.status === "running");
      const prompt = starts[0].at(-1) ?? "";
      const file = /^Read it: (.+issue-7.md)$/.exec(prompt)?.[1];
      assert.ok(file !== undefined, prompt);
      assert.equal(fs.readFileSync(file, "utf8"), "The text");

      assert.ok(manager.restartTab(tabId, true));
      await spawned(2);
      assert.ok(!starts[1].some((arg) => arg.includes("Read it:")), "a restart resumes, the prompt is not given again");
    });
  });
});

describe("a tab given a title", () => {
  const FILE = { name: "issue-7.md", content: "The text", prompt: "Read it:", title: "Issue: #7 | Login" };
  /** A tab on `FILE`, `TAB`'s session free for it to claim. */
  const opened = async ({ manager, spawned, tab }: Lifecycle): Promise<string> => {
    await manager.closeTabs([TAB]);
    const { tabId, title } = manager.createTabOnFile("claude", FILE);
    assert.equal(title, FILE.title, "shown before there is a session");
    manager.handleResize(tabId, 80, 24);
    await spawned(1);
    await eventually("the tab runs", () => tab(tabId)?.status === "running");
    return tabId;
  };
  const claim = async ({ manager, tab }: Lifecycle, tabId: string): Promise<void> => {
    manager.hookEvent(tabId, "prompt-submit", JSON.stringify({ session_id: "fresh" }), Date.now(), HOST_CALLER);
    await eventually("the session is claimed", () => tab(tabId)?.sessionId === "fresh", 15_000);
  };

  it("names its session so once it is claimed", async () => {
    await withLifecycle(async (lifecycle) => {
      const { log, tab, listAlso } = lifecycle;
      const tabId = await opened(lifecycle);
      listAlso("fresh");
      await claim(lifecycle, tabId);
      await eventually("the session is named", () => log.includes(`renamed fresh: ${FILE.title}`));
      assert.equal(tab(tabId)?.title, FILE.title);
    });
  });

  it("takes a rename made before its session is claimed", async () => {
    await withLifecycle(async (lifecycle) => {
      const { manager, log, tab, listAlso } = lifecycle;
      const tabId = await opened(lifecycle);
      assert.deepEqual(await manager.renameTab(tabId, " Mine "), { ok: true });
      assert.equal(tab(tabId)?.title, "Mine");
      listAlso("fresh");
      await claim(lifecycle, tabId);
      await eventually("the session is named", () => log.includes("renamed fresh: Mine"));
    });
  });
});

describe("a file typed into a tab", () => {
  /** Above Claude Code's readiness threshold (createIsCliReady). */
  const FIRST_FRAME = "x".repeat(600);
  const FILE = { name: "contact-7.md", content: "The message", prompt: "Read it:\n\nThe file:", title: "" };
  /** `FILE`'s prompt as typed: its line breaks as Claude Code's Shift+Enter. */
  const HEAD = "Read it:\x1b\r\x1b\rThe file: ";
  /** The path typed after `HEAD`, unquoted. */
  const typed = (written: string[]): string | undefined =>
    written
      .find((data) => data.startsWith(HEAD))
      ?.slice(HEAD.length)
      .trim()
      .replace(/^"(.*)"$/, "$1");

  it("waits for the CLI to look ready, writes the file where the tab runs and types its prompt without Enter", async () => {
    await withLifecycle(async ({ manager, runningTab, processes }) => {
      const tabId = await runningTab();
      assert.deepEqual(manager.typeFile(tabId, FILE), { ok: true });
      await sleep(SETTLE_MS);
      assert.equal(typed(processes[0].written), undefined, "nothing is typed before the CLI looks ready");

      processes[0].print(FIRST_FRAME);
      await eventually("the prompt is typed", () => typed(processes[0].written) !== undefined);
      const file = typed(processes[0].written) ?? "";
      assert.equal(fs.readFileSync(file, "utf8"), "The message");

      assert.deepEqual(manager.typeFile(tabId, FILE), { ok: true });
      await eventually("a second is typed at once", () => processes[0].written.filter((data) => data.startsWith("Read it:")).length === 2);
    });
  });

  it("keeps it for the start of a tab running none", async () => {
    await withLifecycle(async ({ manager, runningTab, processes }) => {
      assert.deepEqual(manager.typeFile(TAB, FILE), { ok: true });
      await runningTab();
      processes[0].print(FIRST_FRAME);
      await eventually("the prompt is typed", () => typed(processes[0].written) !== undefined);
    });
  });

  it("shows progress while its content is fetched, and types nothing into a question asked meanwhile", async () => {
    await withLifecycle(async ({ manager, runningTab, processes, tab, notices }) => {
      const tabId = await runningTab();
      processes[0].print(FIRST_FRAME);
      await eventually("the start's progress ends", () => tab(tabId)?.starting !== true);
      let fetched = (): void => undefined;
      const content = () =>
        new Promise<{ text: string; attachments: string[] }>((resolve) => {
          fetched = () => resolve({ text: "The message", attachments: [] });
        });
      assert.deepEqual(manager.typeFile(tabId, { ...FILE, content }), { ok: true });
      assert.equal(tab(tabId)?.starting, true);
      manager.programStatus(tabId, { state: "blocked", kind: "permission" });
      assert.notEqual(tab(tabId)?.waitingAt, undefined);
      fetched();
      await eventually("the progress ends", () => tab(tabId)?.starting !== true);
      assert.equal(typed(processes[0].written), undefined);
      assert.ok(notices.some((notice) => notice.includes("waiting for an answer")));
    });
  });

  it("is refused for a closed tab", async () => {
    await withLifecycle(async ({ manager }) => {
      assert.deepEqual(manager.typeFile("gone", FILE), { ok: false, error: "The tab is closed" });
    });
  });
});

describe("a fresh tab closed", () => {
  it("in its first turn quits once its session is named", async () => {
    await withLifecycle(async ({ manager, processes, spawned, tab }) => {
      const { tabId } = manager.createTab("claude");
      manager.handleResize(tabId, 80, 24);
      await spawned(1);
      await eventually("the tab runs", () => tab(tabId)?.status === "running");
      manager.programStatus(tabId, { state: "working" });
      const closed = manager.closeTabs([tabId]);
      await sleep(SETTLE_MS);
      assert.ok(!processes[0].written.includes("\x03"), "nothing asks it to quit before");
      manager.hookEvent(tabId, "prompt-submit", '{"session_id":"fresh"}', Date.now(), HOST_CALLER);
      await eventually("it is asked to quit", () => processes[0].written.includes("\x03"));
      await closed;
    });
  });

  it("in its first turn quits once its output names the session", async () => {
    await withLifecycle(async ({ manager, processes, spawned, tab, tokens }) => {
      const { turns } = claudeAgent;
      Object.assign(claudeAgent, { turns: { resumedSession: (command: string[]) => command[1] } });
      try {
        const { tabId } = manager.createTab("claude");
        manager.handleResize(tabId, 80, 24);
        await spawned(1);
        await eventually("the tab runs", () => tab(tabId)?.status === "running");
        manager.programStatus(tabId, { state: "working" });
        const closed = manager.closeTabs([tabId]);
        await sleep(SETTLE_MS);
        assert.ok(!processes[0].written.includes("\x03"), "nothing asks it to quit before");
        const body = `pid=1:time=1:argv=${["agent", "fresh"].map((argument) => Buffer.from(argument).toString("base64")).join(",")}`;
        processes[0].print(`\x1b]7577;${body}:mac=${crypto.createHash("sha256").update(`${body}:${tokens[0]}`).digest("hex")}\x07`);
        await eventually("it is asked to quit", () => processes[0].written.includes("\x03"));
        await closed;
        const named = manager.events().find((event) => event.kind === "resume");
        assert.equal(named?.sessionId, "fresh");
      } finally {
        Object.assign(claudeAgent, { turns });
      }
    });
  });

  it("in no turn quits at once, whatever was typed", async () => {
    await withLifecycle(async ({ manager, processes, spawned, tab }) => {
      const { tabId } = manager.createTab("claude");
      manager.handleResize(tabId, 80, 24);
      await spawned(1);
      await eventually("the tab runs", () => tab(tabId)?.status === "running");
      manager.write(tabId, "\r");
      const closed = manager.closeTabs([tabId]);
      await sleep(SETTLE_MS);
      assert.ok(processes[0].written.includes("\x03"));
      await closed;
    });
  });
});

describe("a tab whose session could not be deleted", () => {
  it("comes back in no turn and starts at its next fit", async () => {
    await withLifecycle(async ({ manager, runningTab, spawned, tab, failRemoves, notices }) => {
      const tabId = await runningTab();
      manager.programStatus(tabId, { state: "working" });
      failRemoves(true);
      await manager.closeTabs([tabId]);
      assert.equal(tab(tabId)?.status, "ready");
      assert.equal(tab(tabId)?.inTurn, false);
      assert.equal(notices.length, 1);
      failRemoves(false);
      manager.handleResize(tabId, 80, 24);
      await spawned(2);
    });
  });

  it("while open in a terminal stays stopped, so no fit runs a second process on it, and Restart takes it back", async () => {
    await withLifecycle(async ({ manager, processes, runningTab, spawned, tab, failRemoves }) => {
      const tabId = await runningTab();
      await manager.openInTerminal(tabId);
      failRemoves(true);
      await manager.closeTabs([tabId]);
      failRemoves(false);

      assert.equal(tab(tabId)?.status, "stopped");
      assert.equal(tab(tabId)?.openedInTerminal, true, "the window still asks before closing it");
      assert.equal(manager.start(tabId), false, "tabs-start starts nothing, and says so");
      manager.handleResize(tabId, 80, 24);
      await sleep(SETTLE_MS);
      assert.equal(processes.length, 1);

      assert.ok(manager.restartTab(tabId, true));
      await spawned(2);
      assert.equal(tab(tabId)?.openedInTerminal, undefined);
    });
  });

  it("closes for good once it can be deleted", async () => {
    await withLifecycle(async ({ manager, runningTab, failRemoves }) => {
      const tabId = await runningTab();
      await manager.openInTerminal(tabId);
      failRemoves(true);
      await manager.closeTabs([tabId]);
      failRemoves(false);
      await manager.closeTabs([tabId]);
      assert.deepEqual(manager.snapshot(), []);
    });
  });
});

describe("a tab opened in a terminal", () => {
  it("opens one and stops its tab", async () => {
    await withLifecycle(async ({ manager, runningTab, tab, log }) => {
      const tabId = await runningTab();
      await manager.openInTerminal(tabId);
      assert.deepEqual(log, ["terminal opened"]);
      assert.equal(tab(tabId)?.status, "stopped");
      assert.equal(tab(tabId)?.openedInTerminal, true);
    });
  });

  it("closed while its process stops, opens none on the session being deleted, and comes back as any tab where that fails", async () => {
    await withLifecycle(async ({ manager, runningTab, spawned, tab, failRemoves, log }) => {
      const tabId = await runningTab();
      failRemoves(true);
      await Promise.all([manager.openInTerminal(tabId), manager.closeTabs([tabId])]);
      failRemoves(false);
      assert.deepEqual(log, ["removed s1"]);
      assert.equal(tab(tabId)?.status, "ready");
      assert.equal(tab(tabId)?.openedInTerminal, undefined);
      manager.handleResize(tabId, 80, 24);
      await spawned(2);
    });
  });

  it("archived while its process stops, opens none", async () => {
    await withLifecycle(async ({ manager, runningTab, log }) => {
      const tabId = await runningTab();
      const opening = manager.openInTerminal(tabId);
      await manager.closeKeepingSessions([tabId]);
      await opening;
      assert.deepEqual(log, []);
      assert.equal(manager.archivedSnapshot()[0]?.openedInTerminal, undefined);
    });
  });

  it("whose process outlives the stop, opens none beside it, says so, and can be restarted once it left", async () => {
    await withLifecycle(async ({ manager, processes, runningTab, hangNext, spawned, tab, log, notices }) => {
      hangNext();
      const tabId = await runningTab();
      await manager.openInTerminal(tabId);
      assert.deepEqual(log, [], "two processes must not write one session");
      assert.equal(tab(tabId)?.openedInTerminal, undefined);
      assert.equal(notices.length, 1);
      assert.equal(tab(tabId)?.status, "running");

      processes[0]?.exit();
      assert.equal(tab(tabId)?.status, "stopped");
      assert.ok(manager.restartTab(tabId));
      await spawned(2);
    });
  });
});

describe("a CLI asking for a terminal that reads its program status", () => {
  it("is answered, and its reports mark the tab", async () => {
    await withLifecycle(async ({ manager, runningTab, processes, tab }) => {
      const tabId = await runningTab();
      processes[0].print(PROGRAM_STATUS_QUERY);
      assert.equal(processes[0].written.join("").split(PROGRAM_STATUS_QUERY).length, 2, "once");
      processes[0].print("\x1b]7501;state=working\x1b\\");
      assert.equal(tab(tabId)?.inTurn, true);
      processes[0].print("\x1b]7501;state=working\x1b\\");
      processes[0].print("\x1b]7501;state=blocked:kind=permission:id=a\x1b\\");
      processes[0].print("\x1b]7501;state=done\x1b\\");
      assert.equal(tab(tabId)?.inTurn, false);
      assert.deepEqual(
        manager.events().map(({ kind, state, waitsFor, part }) => [kind, state, waitsFor, part]),
        [
          ["status", "working", undefined, undefined],
          ["status", "blocked", "permission", "a"],
          ["status", "done", undefined, undefined],
        ],
        "recorded once each, the repeated one left out",
      );
    });
  });
});

describe("typing into a tab waiting for an answer", () => {
  it("answers a question its hook told, and leaves one the CLI reports to its report", async () => {
    await withLifecycle(async ({ manager, runningTab, tab }) => {
      const tabId = await runningTab();
      const waits = (): boolean => tab(tabId)?.waitingAt !== undefined;
      manager.programStatus(tabId, { state: "working" });
      manager.programStatus(tabId, { state: "blocked", kind: "permission", part: "a" });
      manager.programStatus(tabId, { state: "blocked", kind: "permission", part: "b" });
      manager.write(tabId, "1");
      manager.programStatus(tabId, { state: "working", part: "a" });
      assert.equal(waits(), true, "the other part still asks");
      manager.programStatus(tabId, { state: "working", part: "b" });
      assert.equal(waits(), false);
      manager.hookEvent(tabId, "question", "{}", Date.now(), HOST_CALLER);
      manager.write(tabId, "\x1b");
      assert.equal(waits(), true, "Escape only closes its dialog");
      manager.write(tabId, "\x1d");
      assert.equal(waits(), false);
    });
  });
});

describe("a turn across a restart", () => {
  it("ends with a process that left in time, and starts anew with what the new one reports", async () => {
    await withLifecycle(async ({ manager, runningTab, spawned, tab }) => {
      const tabId = await runningTab();
      manager.programStatus(tabId, { state: "working" });
      void manager.restartTab(tabId, true);
      await spawned(2);
      assert.equal(tab(tabId)?.inTurn, false);
      manager.programStatus(tabId, { state: "working" });
      assert.equal(tab(tabId)?.inTurn, true);
    });
  });

  it("stands with a process that outlived the stop: nothing starts beside it, and Restart works once it left", async () => {
    await withLifecycle(async ({ manager, processes, runningTab, hangNext, spawned, tab, notices }) => {
      hangNext();
      const tabId = await runningTab();
      manager.programStatus(tabId, { state: "working" });
      assert.ok(manager.restartTab(tabId, true));
      await eventually("the notice", () => notices.length === 1, OUTLIVED_STOP_MS);
      assert.equal(processes.length, 1, "two processes must not write one session");
      assert.equal(tab(tabId)?.status, "running");
      assert.equal(tab(tabId)?.inTurn, true);

      processes[0]?.exit();
      assert.equal(tab(tabId)?.status, "stopped");
      assert.equal(tab(tabId)?.inTurn, false);
      assert.ok(manager.restartTab(tabId));
      await spawned(2);
    });
  });

  it("marked by a late report on a tab waiting to start, ends with that start", async () => {
    await withLifecycle(async ({ manager, runningTab, spawned, tab, live }) => {
      const tabId = await runningTab();
      await manager.closeKeepingSessions([tabId]);
      await eventually("the process quits", () => live() === 0);
      await manager.reopenArchived(tabId);
      manager.programStatus(tabId, { state: "working" });
      assert.equal(tab(tabId)?.inTurn, true);
      manager.handleResize(tabId, 80, 24);
      await spawned(2);
      assert.equal(tab(tabId)?.inTurn, false);
    });
  });
});

describe("the project's environment profile changed", () => {
  /** Applies a profile that sets the home to that of `homes`. */
  const moveTo = (manager: TabSessionManager, homes: AgentHomes): Promise<void> => {
    setAgentHomes("p", homes);
    return manager.profileChanged(["claude"]);
  };

  it("restarts what runs, its session resumed, and leaves what does not", async () => {
    await withLifecycle(async ({ manager, processes, log, runningTab, spawned, tab, starts }) => {
      const tabId = await runningTab();
      const shell = manager.createTab("shell").tabId;
      manager.handleResize(shell, 80, 24);
      await spawned(2);
      const fresh = manager.createTab("claude").tabId;
      await manager.profileChanged([]);
      assert.deepEqual(
        processes.slice(0, 2).map((process) => process.exited),
        [true, true],
        "the old processes are gone by then",
      );
      await spawned(4);
      await sleep(SETTLE_MS);
      assert.equal(processes.length, 4);
      assert.equal(starts.filter((args) => args.join(" ") === `--resume ${tabId}`).length, 2);
      assert.deepEqual([tab(tabId)?.status, tab(shell)?.status, tab(fresh)?.status], ["running", "running", "ready"]);
      assert.deepEqual(log, []);
    });
  });

  it("shows the sessions of the agent's new home, deletes none, and has the others back with the old one", async () => {
    await withLifecycle(async ({ manager, processes, log, runningTab, ids, spawned, tab }) => {
      await runningTab();
      const shell = manager.createTab("shell").tabId;
      manager.handleResize(shell, 80, 24);
      await spawned(2);
      await moveTo(manager, WORK);
      assert.deepEqual(ids().open.sort(), [shell, WORK_TAB].sort());
      assert.equal(processes[0]?.exited, true);
      await spawned(3);
      assert.equal(tab(shell)?.status, "running", "restarted for the variables");
      await moveTo(manager, {});
      assert.deepEqual(ids().open.sort(), [shell, TAB].sort());
      assert.deepEqual(log, []);
    });
  });

  it("keeps the old home's sessions archived, out of the list until it is the project's again", async () => {
    await withLifecycle(async ({ manager, runningTab, ids }) => {
      await manager.closeKeepingSessions([await runningTab()]);
      assert.deepEqual(ids(), { open: [], archived: [TAB] });
      await moveTo(manager, WORK);
      assert.deepEqual(ids(), { open: [WORK_TAB], archived: [] });
      await moveTo(manager, {});
      assert.deepEqual(ids().archived, [TAB]);
      assert.ok(!ids().open.includes(WORK_TAB));
    });
  });

  it("keeps the old home's session linked, shown again with it", async () => {
    await withLifecycle(async ({ manager, runningTab, tab }) => {
      const tabId = await runningTab();
      manager.link(tabId, { kind: "issue", number: 7 });
      await moveTo(manager, WORK);
      assert.equal(tab(WORK_TAB)?.linked, undefined);
      await moveTo(manager, {});
      assert.deepEqual(tab(TAB)?.linked, { issue: 7 });
    });
  });

  it("leaves a tab in the sandbox, which takes no variable and whose session is in no home", async () => {
    const resolves = mock.method(PlaceResolver.prototype, "resolvePlace", (_tab: TabState, { host }: AgentPlaces) =>
      Promise.resolve(Object.create(host, { sandbox: { value: "claude-p" } }) as HostPlace),
    );
    try {
      await withLifecycle(async ({ manager, processes, spawned, ids, tab }) => {
        const { tabId } = manager.createTab("claude");
        manager.handleResize(tabId, 80, 24);
        await spawned(1);
        await manager.profileChanged([]);
        await moveTo(manager, WORK);
        await sleep(SETTLE_MS);
        assert.deepEqual(
          processes.map((process) => process.exited),
          [false],
        );
        assert.deepEqual(ids().open.sort(), [tabId, WORK_TAB].sort());
        assert.equal(tab(tabId)?.status, "running");
      });
    } finally {
      resolves.mock.restore();
    }
  });

  it("leaves the tabs of an agent whose home did not move", async () => {
    await withLifecycle(async ({ manager, runningTab, ids, spawned }) => {
      await runningTab();
      setAgentHomes("p", { CODEX_HOME: "work" });
      await manager.profileChanged(["codex"]);
      await spawned(2);
      assert.deepEqual(ids().open, [TAB]);
    });
  });

  it("opens a first tab where the new home has no session of its own", async () => {
    await withLifecycle(async ({ manager, runningTab, ids }) => {
      await runningTab();
      await moveTo(manager, EMPTY);
      assert.equal(ids().open.length, 1);
      assert.notEqual(ids().open[0], TAB);
    });
  });

  it("begins a start underway again", async () => {
    await withLifecycle(async ({ manager, processes, heldTab, spawned, starts, tab }) => {
      const { tabId, open } = await heldTab();
      await manager.profileChanged([]);
      open();
      await spawned(1);
      await sleep(SETTLE_MS);
      assert.equal(starts.length, 2);
      assert.equal(processes.length, 1);
      assert.equal(tab(tabId)?.status, "running");
    });
  });

  it("spawns nothing for a start underway whose agent's home moved", async () => {
    await withLifecycle(async ({ manager, processes, heldTab, ids }) => {
      const { open } = await heldTab();
      await moveTo(manager, WORK);
      open();
      await sleep(SETTLE_MS);
      assert.equal(processes.length, 0);
      assert.deepEqual(ids().open, [WORK_TAB]);
    });
  });

  it("starts a tab made meanwhile once the new home's sessions are listed", async () => {
    await withLifecycle(async ({ manager, processes, runningTab, holdLists, spawned, ids }) => {
      await runningTab();
      const { open } = holdLists();
      const moved = moveTo(manager, WORK);
      const { tabId } = manager.createTab("claude");
      manager.handleResize(tabId, 80, 24);
      await eventually("the old process quits", () => processes[0]?.exited);
      await sleep(SETTLE_MS);
      assert.equal(processes.length, 1, "not before");
      open();
      await moved;
      await spawned(2);
      assert.deepEqual(ids().open.sort(), [tabId, WORK_TAB].sort());
    });
  });

  it("leaves a session opened in a terminal there, its tab gone with the home alone", async () => {
    await withLifecycle(async ({ manager, processes, log, ids, tab }) => {
      await manager.openInTerminal(TAB);
      assert.deepEqual(log, ["terminal opened"]);
      await manager.profileChanged([]);
      await sleep(SETTLE_MS);
      assert.equal(tab(TAB)?.openedInTerminal, true);
      assert.equal(processes.length, 0);
      await moveTo(manager, WORK);
      assert.deepEqual(ids().open, [WORK_TAB]);
    });
  });

  it("says a process outlived its tab, and keeps the tab where the home stayed", async () => {
    await withLifecycle(async ({ manager, processes, notices, runningTab, hangNext, ids }) => {
      hangNext();
      await runningTab();
      await manager.profileChanged([]);
      assert.match(notices.join(), /still running/);
      assert.deepEqual(ids().open, [TAB]);
      assert.equal(processes.length, 1);
      await moveTo(manager, WORK);
      assert.deepEqual(ids().open, [WORK_TAB]);
      assert.equal(notices.length, 2);
    });
  });
});
