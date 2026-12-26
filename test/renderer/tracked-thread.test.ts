import * as assert from "node:assert/strict";
import { describe, it } from "node:test";
import { trackedThread } from "../../src/renderer/editor/tracked/tracked-thread";
import type { TrackedEvent, TrackedComment, ReviewThread } from "../../src/shared/types/providers";

const at = (minute: number): string => new Date(Date.UTC(2026, 9, 1, 10, minute)).toISOString();
const comment = (id: string, minute: number): TrackedComment => ({ id, author: "mira", createdAt: at(minute), body: "Text" });
const labeled = (minute: number, name: string, actor = "mira"): TrackedEvent => ({
  actor,
  createdAt: at(minute),
  kind: "labeled",
  label: name,
});

describe("an issue's thread", () => {
  it("lists comments and events as they happened, a comment before what it was made with", () => {
    const closed: TrackedEvent = { actor: "mira", createdAt: at(5), kind: "closed" };
    const thread = trackedThread([comment("1", 5), comment("2", 1)], [closed]);
    assert.deepEqual(thread, [{ comment: comment("2", 1) }, { comment: comment("1", 5) }, { event: closed }]);
  });

  it("puts a change request's review thread at its first comment", () => {
    const review: ReviewThread = { id: "t1", path: "src/a.ts", line: 4, resolved: false, comments: [comment("3", 3), comment("4", 9)] };
    const thread = trackedThread([comment("1", 1), comment("2", 5)], [], [review]);
    assert.deepEqual(thread, [{ comment: comment("1", 1) }, { review }, { comment: comment("2", 5) }]);
  });

  it("gathers one actor's changes of labels and of assignees into a line each", () => {
    const thread = trackedThread(
      [],
      [
        labeled(0, "bug"),
        labeled(1, "ui"),
        labeled(2, "bug"),
        { actor: "mira", createdAt: at(3), kind: "unlabeled", label: "old" },
        { actor: "mira", createdAt: at(4), kind: "assigned", login: "jonas" },
        { actor: "mira", createdAt: at(5), kind: "unassigned", login: "lena" },
      ],
    );
    assert.deepEqual(thread, [
      { event: { actor: "mira", createdAt: at(0), kind: "labels", added: ["bug", "ui"], removed: ["old"] } },
      { event: { actor: "mira", createdAt: at(4), kind: "assignees", assigned: ["jonas"], unassigned: ["lena"] } },
    ]);
  });

  it("gathers nothing past the window, across actors or across a comment", () => {
    const lines = (notes: TrackedComment[], events: TrackedEvent[]): number => trackedThread(notes, events).length;
    assert.equal(lines([], [labeled(0, "a"), labeled(10, "b")]), 2);
    assert.equal(lines([], [labeled(0, "a"), labeled(1, "b", "jonas")]), 2);
    assert.equal(lines([comment("1", 1)], [labeled(0, "a"), labeled(2, "b")]), 3);
  });
});
