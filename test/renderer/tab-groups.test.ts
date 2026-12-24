import * as assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { EditorTab } from "../../src/renderer/editor/editor-tab";
import { groupTabs } from "../../src/renderer/tabs/tab-groups";
import type { TabDescriptor } from "../../src/shared/types/terminals";

/** tabs/tab-groups.ts: which tabs the Tabs section frames together, and in what order. */

function session(tabId: string, linked?: TabDescriptor["linked"]): TabDescriptor {
  return { tabId, agentId: "claude", title: "", status: "running", linked };
}

function editor(name: string, fields: Partial<EditorTab> = {}): EditorTab {
  return { tabId: `tet:editor:${name}`, ref: { projectId: "p" }, path: name, ...fields };
}

const issue = (number: number): EditorTab => editor(`issue${number}`, { tracked: { kind: "issue", number } });
const request = (number: number): EditorTab => editor(`request${number}`, { tracked: { kind: "change-request", number } });
const contact = (number: number): EditorTab => editor(`contact${number}`, { contact: number });

const ids = (...args: Parameters<typeof groupTabs>): string[][] =>
  groupTabs(...args).map((group) => group.map((tab) => tab.tabId.replace("tet:", "")));

describe("the Tabs section's groups", () => {
  it("puts what a session is linked to behind it, at the session's place, by kind", () => {
    const tabs = [contact(3), editor("a.ts"), request(2), session("s", { issue: 1, "change-request": 2, contact: 3 }), issue(1)];
    assert.deepEqual(ids(tabs), [["editor:a.ts"], ["s", "editor:issue1", "editor:request2", "editor:contact3"]]);
  });

  it("tells the kinds apart by more than their number", () => {
    assert.deepEqual(ids([session("s", { issue: 1 }), request(1), contact(1)]), [["s"], ["editor:request1"], ["editor:contact1"]]);
  });

  it("leaves a linked tab alone without its session's, and a session's without the linked one", () => {
    assert.deepEqual(ids([issue(1), session("s", { issue: 2 }), session("t")]), [["editor:issue1"], ["s"], ["t"]]);
  });

  it("lists every tab once where two sessions name the same issue", () => {
    assert.deepEqual(ids([session("s", { issue: 1 }), session("t", { issue: 1 }), issue(1)]), [["s", "editor:issue1"], ["t"]]);
  });
});
