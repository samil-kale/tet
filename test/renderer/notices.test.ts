import * as assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, it, mock } from "node:test";
import { fakeWindow, keepGlobals } from "../helpers";
import {
  centerOrder,
  clearNotices,
  listNotices,
  noticeOpen,
  notify,
  notifying,
  removable,
  removeStaleNotices,
  setCenterShown,
  showProgress,
} from "../../src/renderer/ui/Notices";
import { projectRef, refKeyOf } from "../../src/shared/types/project";
import type { NoticeMark } from "../../src/shared/types/app";
import type { TabDescriptor } from "../../src/shared/types/terminals";

/** ui/Notices.tsx: a turn's notice follows its tab's mark on the project row. */

const ref = projectRef("p1");
const refKey = refKeyOf(ref);
/** Longer than the notification center's leaving transition. */
const LEFT_MS = 400;

function tab(tabId: string, fields: Partial<TabDescriptor> = {}): TabDescriptor {
  return { tabId, agentId: "claude", title: "", status: "running", ...fields };
}

const later = (): void => mock.timers.tick(LEFT_MS);
const messages = (): string[] => listNotices().map((notice) => notice.message);
const turnNotice = (message: string, tabId: string, mark: NoticeMark): void =>
  notify("info", message, { toast: false, target: { ref, tabId }, mark });

/** As the window was told. */
let seen: string[];

// For the whole file: a toast's slot holds a time across the tests.
before(() => mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() }));
after(() => mock.timers.reset());

beforeEach(() => {
  seen = [];
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { tet: { app: { reportNotice: () => undefined }, tabs: { seen: (_ref: unknown, tabId: string) => seen.push(tabId) } } },
  });
});
afterEach(() => {
  // What has a mark goes with its tabs; the rest is cleared.
  removeStaleNotices({});
  clearNotices();
  later();
});
keepGlobals("window");

describe("a turn's notice", () => {
  it("goes once its tab's mark is gone, and stays while it stands", () => {
    turnNotice("done", "a", "finished");
    turnNotice("question", "b", "waiting");
    notify("info", "plain", { toast: false });
    removeStaleNotices({ [refKey]: [tab("a", { finishedAt: 1 }), tab("b", { waitingAt: 2 })] });
    later();
    assert.deepEqual(messages(), ["done", "question", "plain"]);

    removeStaleNotices({ [refKey]: [tab("a"), tab("b", { waitingAt: 2 })] });
    later();
    assert.deepEqual(messages(), ["question", "plain"], "the finished mark was seen");

    removeStaleNotices({ [refKey]: [tab("a"), tab("b")] });
    later();
    assert.deepEqual(messages(), ["plain"], "the question was answered; a notice without a mark stays");
  });

  it("goes when its tab is closed", () => {
    turnNotice("question", "a", "waiting");
    removeStaleNotices({ [refKey]: [] });
    later();
    assert.deepEqual(messages(), []);
  });

  it("leaves on its own, the others staying", () => {
    turnNotice("first", "a", "finished");
    turnNotice("second", "b", "finished");
    removeStaleNotices({ [refKey]: [tab("a"), tab("b", { finishedAt: 1 })] });
    assert.equal(listNotices()[0].leaving, true);
    assert.equal(listNotices()[1].leaving, undefined);
    removeStaleNotices({ [refKey]: [tab("a"), tab("b")] });
    assert.equal(listNotices()[1].leaving, true);
  });
});

describe("a notice with a mark", () => {
  it("cannot be removed, and clearing the notices leaves it with its tab's mark", () => {
    turnNotice("done", "a", "finished");
    turnNotice("question", "b", "waiting");
    notify("info", "plain", { toast: false });
    assert.deepEqual(listNotices().map(removable), [false, false, true]);
    clearNotices();
    later();
    assert.deepEqual(messages(), ["done", "question"]);
    assert.deepEqual(seen, []);
  });

  it("is listed above the others, a question before a finished turn", () => {
    turnNotice("done", "a", "finished");
    notify("info", "plain", { toast: false });
    turnNotice("question", "c", "waiting");
    assert.deepEqual(
      centerOrder(listNotices()).map((notice) => notice.message),
      ["question", "done", "plain"],
    );
  });
});

describe("a toast and the notification center", () => {
  const toasts = (): string[] => listNotices().flatMap((notice) => (notice.toast ? [notice.message] : []));

  it("ends when the center opens, and does not come back with its closing", () => {
    notify("info", "standing");
    assert.deepEqual(toasts(), ["standing"]);

    setCenterShown(true);
    assert.deepEqual(toasts(), []);
    assert.deepEqual(messages(), ["standing"], "the center lists it");

    setCenterShown(false);
    later();
    assert.deepEqual(toasts(), []);
  });

  it("is not raised by a notice arriving while the center is open", () => {
    setCenterShown(true);
    notify("info", "while open");
    later();
    assert.deepEqual(messages(), ["while open"]);
    assert.deepEqual(toasts(), []);
    assert.equal(listNotices()[0].read, true);

    setCenterShown(false);
    later();
    assert.deepEqual(toasts(), []);
  });

  it("is raised by a notice arriving once the center is closed", () => {
    setCenterShown(true);
    setCenterShown(false);
    notify("info", "after closing");
    later();
    assert.deepEqual(toasts(), ["after closing"]);
    assert.equal(listNotices()[0].read, false);
  });
});

describe("the notice of TET's update", () => {
  const openers = { onShowTab: () => undefined, onOpenTracked: () => undefined };

  it("restarts TET on a click once its download is done, not before", () => {
    let restarts = 0;
    fakeWindow({ tet: { app: { reportNotice: () => undefined, restart: () => restarts++ } } });
    showProgress({ key: "update", message: "Downloading", fraction: 0.5 });
    assert.equal(noticeOpen(listNotices()[0], openers), undefined);

    showProgress({ key: "update", message: "Ready", fraction: undefined, done: true, installsUpdate: true });
    assert.deepEqual(messages(), ["Ready"]);
    noticeOpen(listNotices()[0], openers)?.();
    assert.equal(restarts, 1);
  });
});

describe("a runner whose failure is notified", () => {
  const reported: { severity: string; message: string }[] = [];
  const settled = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
  keepGlobals("window");

  beforeEach(() => {
    reported.length = 0;
    fakeWindow({
      tet: { app: { reportNotice: (notice: (typeof reported)[number]) => reported.push(notice) } },
    });
  });

  it("tells a refusal as an error notice, once", async () => {
    notifying(async () => "Could not push")();
    await settled();
    assert.deepEqual(
      reported.map(({ severity, message }) => ({ severity, message })),
      [{ severity: "error", message: "Could not push" }],
    );
  });

  it("tells nothing when the action went through, and hands the arguments on", async () => {
    const seen: unknown[][] = [];
    notifying(async (...args: unknown[]) => void seen.push(args))("a", 1);
    await settled();
    assert.deepEqual(seen, [["a", 1]]);
    assert.deepEqual(reported, []);
  });
});
