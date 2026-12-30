import * as assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ipcMain } from "electron";
import { AppWindow } from "../../src/main/window";
import type { ProjectRef } from "../../src/shared/types/project";

/** window.ts: what a tab's output costs the terminal before its process is read again. */

const REF: ProjectRef = { projectId: "p" };

function windowOf() {
  const tabs = { open: true };
  let input!: (event: unknown, ref: ProjectRef, tabId: string, data: string) => void;
  Object.assign(ipcMain, {
    on(channel: string, listener: typeof input) {
      if (channel === "tabs:input") {
        input = listener;
      }
    },
  });
  const paused: boolean[] = [];
  const window = new AppWindow({
    hidden: true,
    hasTab: () => tabs.open,
    setOutputPaused: (_ref, _tabId, value) => paused.push(value),
    onPageLoad: () => undefined,
  });
  return { window, paused, tabs, type: () => input({}, REF, "t", "a") };
}

describe("a tab's output flow control", () => {
  it("delivers a prompt reply immediately without flushing other tabs or passing earlier output", (context) => {
    context.mock.timers.enable({ apis: ["setTimeout"] });
    const { window, type } = windowOf();
    const sent: string[] = [];
    window.send = ((channel: string, batch: { data: string }[]) => {
      if (channel === "tabs:output") {
        sent.push(...batch.map(({ data }) => data));
      }
    }) as typeof window.send;
    type();
    window.queueOutput(REF, "other", "background");
    window.queueOutput(REF, "t", "\x1b[?2026h");
    window.queueOutput(REF, "t", "\x1b[?2026l");
    window.queueOutput(REF, "t", "a");
    assert.deepEqual(sent.splice(0), ["\x1b[?2026h", "\x1b[?2026l", "a"]);
    const bulk = "b".repeat(2048);
    window.queueOutput(REF, "t", bulk);
    window.ackOutput(REF, "t", 17);
    type();
    window.queueOutput(REF, "t", "c");
    assert.deepEqual(sent, []);
    context.mock.timers.tick(10);
    assert.deepEqual(sent.splice(0), ["background", bulk + "c"]);
    window.ackOutput(REF, "t", bulk.length + 1);
    type();
    window.queueOutput(REF, "t", "d");
    assert.deepEqual(sent, ["d"]);
  });

  it("pauses the process above the high-water mark and resumes it once the terminal caught up", () => {
    const { window, paused } = windowOf();
    window.queueOutput(REF, "t", "x".repeat(300 * 1024));
    window.flushOutput();
    assert.deepEqual(paused, [true]);
    window.ackOutput(REF, "t", 100 * 1024);
    assert.deepEqual(paused, [true], "still above the low-water mark");
    window.ackOutput(REF, "t", 200 * 1024);
    assert.deepEqual(paused, [true, false]);
  });

  it("never pauses a tab that keeps up", () => {
    const { window, paused } = windowOf();
    for (let round = 0; round < 20; round += 1) {
      window.queueOutput(REF, "t", "x".repeat(100 * 1024));
      window.flushOutput();
      window.ackOutput(REF, "t", 100 * 1024);
    }
    assert.deepEqual(paused, []);
  });

  it("resumes a process whose tab is gone", () => {
    const gone = windowOf();
    gone.window.queueOutput(REF, "t", "x".repeat(300 * 1024));
    gone.window.flushOutput();
    gone.tabs.open = false;
    gone.window.queueOutput(REF, "t", "more");
    gone.window.flushOutput();
    assert.deepEqual(gone.paused, [true, false]);
  });

  it("resumes a process whose acks never come, takes late ones as paying off what was owed, and pauses again once paid", (context) => {
    context.mock.timers.enable({ apis: ["setTimeout"] });
    const { window, paused } = windowOf();
    window.queueOutput(REF, "t", "x".repeat(300 * 1024));
    window.flushOutput();
    context.mock.timers.tick(3500);
    assert.deepEqual(paused, [true, false]);
    window.queueOutput(REF, "t", "x".repeat(100 * 1024));
    window.flushOutput();
    assert.deepEqual(paused, [true, false], "given up: not paused again while acks are owed");
    window.ackOutput(REF, "t", 400 * 1024);
    window.queueOutput(REF, "t", "x".repeat(300 * 1024));
    assert.deepEqual(paused, [true, false, true], "what is still held here counts too, before any flush");
  });

  it("hands over at most 64 KB of a tab per timed flush, the rest on the next", (context) => {
    context.mock.timers.enable({ apis: ["setTimeout"] });
    const sent: number[] = [];
    const { window } = windowOf();
    window.send = ((channel: string, payload: { data: string }[]) => {
      if (channel === "tabs:output") {
        sent.push(payload.reduce((sum, entry) => sum + entry.data.length, 0));
      }
    }) as typeof window.send;
    window.queueOutput(REF, "t", "x".repeat(150 * 1024));
    context.mock.timers.tick(10);
    assert.deepEqual(sent, [64 * 1024]);
    context.mock.timers.tick(70);
    context.mock.timers.tick(70);
    assert.deepEqual(sent, [64 * 1024, 64 * 1024, 22 * 1024]);
  });
});
