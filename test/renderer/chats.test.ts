import * as assert from "node:assert/strict";
import { describe, it } from "node:test";
import { initialsOf, previewText, withDays } from "../../src/renderer/editor/chat/chat-words";
import { contactRows, withProject } from "../../src/renderer/lanes/chats/contact-rows";
import type { ChatContact, ChatMessage } from "../../src/shared/types/chats";

/** editor/chat/chat-words.ts and lanes/chats/contact-rows.ts: how a chat and the Chats lane word a
 *  contact and its messages. */

function contact(id: number, fields: Partial<ChatContact> = {}): ChatContact {
  return { id, name: "", whatsappName: `Contact ${id}`, company: "", notes: "", projects: [], unread: false, ...fields };
}

function message(id: string, at: Date): ChatMessage {
  return { id, at: at.getTime(), fromMe: false, text: id };
}

describe("chat-words", () => {
  it("names each day once, before its first message", () => {
    const items = withDays([
      message("a", new Date(2026, 0, 5, 9)),
      message("b", new Date(2026, 0, 5, 17)),
      message("c", new Date(2026, 0, 6, 8)),
    ]);
    assert.deepEqual(
      items.map((item) => ("day" in item ? "day" : item.message.id)),
      ["day", "a", "b", "day", "c"],
    );
  });

  it("marks the user's own newest message, and words media without a caption", () => {
    assert.equal(previewText({ at: 0, fromMe: true, text: "On it" }), "You: On it");
    assert.equal(previewText({ at: 0, fromMe: false, text: "", media: "voice" }), "[Voice message]");
    assert.equal(previewText({ at: 0, fromMe: false, text: "See this", media: "image" }), "See this");
  });

  it("takes the first letters of the first and last word, '#' for a number", () => {
    assert.equal(initialsOf("Mira Kovač"), "MK");
    assert.equal(initialsOf("anna maria lopez"), "AL");
    assert.equal(initialsOf("Bob"), "B");
    assert.equal(initialsOf("+49 151 2345678"), "#");
  });
});

describe("contact-rows", () => {
  const names = new Map([
    ["p1", "shop"],
    ["p2", "api"],
  ]);
  const contacts = [
    contact(1, { name: "Mira", company: "Acme", projects: ["p1", "p2"] }),
    contact(2, { projects: ["p2"] }),
    contact(3, { phone: "4915112345678" }),
  ];

  it("lists the project's contacts, or every one with the projects it is in", () => {
    assert.deepEqual(
      contactRows(contacts, "contacts", "p1", names, "").map((row) => row.name),
      ["Mira"],
    );
    const all = contactRows(contacts, "all", "p1", names, "");
    assert.deepEqual(
      all.map((row) => [row.name, row.inProject, row.projectNames]),
      [
        ["Mira", true, "shop, api"],
        ["Contact 2", false, "api"],
        ["Contact 3", false, ""],
      ],
    );
  });

  it("filters by every word typed, over name, company and number", () => {
    assert.deepEqual(
      contactRows(contacts, "all", "p1", names, "acme mi").map((row) => row.contact.id),
      [1],
    );
    assert.deepEqual(
      contactRows(contacts, "all", "p1", names, "49151").map((row) => row.contact.id),
      [3],
    );
  });

  it("adds the project to a contact or takes it off, leaving the others", () => {
    assert.deepEqual(withProject(contacts[1], "p1", true), ["p2", "p1"]);
    assert.deepEqual(withProject(contacts[0], "p1", false), ["p2"]);
    assert.deepEqual(withProject(contacts[0], "p1", true), ["p2", "p1"]);
  });
});
