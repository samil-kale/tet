import * as assert from "node:assert/strict";
import { describe, it } from "node:test";
import { initialsOf, previewText, withDays } from "../../src/renderer/editor/contact/contact-words";
import { contactRows, withProject } from "../../src/renderer/lanes/contacts/contact-rows";
import type { Contact, ContactAddress, ContactMessage } from "../../src/shared/types/contacts";

/** editor/contact/contact-words.ts and lanes/contacts/contact-rows.ts: how a contact's tab and the
 *  Contacts lane word a contact and its messages. */

const WHATSAPP: ContactAddress = { id: 10, channel: "whatsapp", phone: "4915112345678", label: "" };

function contact(id: number, fields: Partial<Contact> = {}): Contact {
  return {
    id,
    name: "",
    company: "",
    notes: "",
    fields: [],
    projects: [],
    addresses: [{ id: id * 10, channel: "whatsapp", label: `Contact ${id}` }],
    unread: false,
    ...fields,
  };
}

function message(id: string, at: Date): ContactMessage {
  return { channel: "whatsapp", id, addressId: 1, at: at.getTime(), fromMe: false, text: id };
}

describe("contact-words", () => {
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
    assert.equal(previewText({ channel: "whatsapp", at: 0, fromMe: true, text: "On it" }), "You: On it");
    assert.equal(previewText({ channel: "whatsapp", at: 0, fromMe: false, text: "", media: "voice" }), "[Voice message]");
    assert.equal(previewText({ channel: "whatsapp", at: 0, fromMe: false, text: "See this", media: "image" }), "See this");
    assert.equal(previewText({ channel: "mail", at: 0, fromMe: false, text: "Invoice 42" }), "Invoice 42");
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
    contact(1, {
      name: "Mira",
      company: "Acme",
      projects: ["p1", "p2"],
      fields: [{ key: "userId", value: "u-4711" }],
      addresses: [WHATSAPP, { id: 11, channel: "mail", email: "mira@acme.example", label: "Mira K." }],
      last: { channel: "mail", at: 0, fromMe: false, text: "Invoice" },
    }),
    contact(2, { projects: ["p2"] }),
    contact(3, { addresses: [{ id: 30, channel: "mail", email: "news@shop.example", label: "" }] }),
  ];

  it("lists the project's contacts, or every one with the projects it is in and its addresses", () => {
    assert.deepEqual(
      contactRows(contacts, "contacts", "p1", names, "", undefined, "name").map((row) => [row.name, row.channels]),
      [["Mira", ["mail"]]],
    );
    const all = contactRows(contacts, "all", "p1", names, "", undefined, "name");
    assert.deepEqual(
      all.map((row) => [row.name, row.inProject, row.projectNames, row.channels, row.detail]),
      [
        ["Mira", true, "shop, api", ["whatsapp", "mail"], "+4915112345678, mira@acme.example"],
        ["Contact 2", false, "api", ["whatsapp"], "Hidden number"],
        ["news@shop.example", false, "", ["mail"], "news@shop.example"],
      ],
    );
  });

  it("shows a contact by its company where asked and it has one, its tooltip naming both", () => {
    const rows = contactRows(contacts, "all", "p1", names, "", undefined, "company");
    assert.deepEqual(
      rows.map((row) => row.name),
      ["Acme", "Contact 2", "news@shop.example"],
    );
    assert.match(rows[0].tooltip, /^Mira\nAcme\n/);
  });

  it("narrows to the contacts writing on a channel", () => {
    assert.deepEqual(
      contactRows(contacts, "all", "p1", names, "", "mail", "name").map((row) => row.contact.id),
      [1, 3],
    );
    assert.deepEqual(
      contactRows(contacts, "all", "p1", names, "", "whatsapp", "name").map((row) => row.contact.id),
      [1, 2],
    );
  });

  it("filters by every word typed, over name, company, addresses, the names channels give and fields", () => {
    assert.deepEqual(
      contactRows(contacts, "all", "p1", names, "acme mi", undefined, "name").map((row) => row.contact.id),
      [1],
    );
    assert.deepEqual(
      contactRows(contacts, "all", "p1", names, "49151", undefined, "name").map((row) => row.contact.id),
      [1],
    );
    assert.deepEqual(
      contactRows(contacts, "all", "p1", names, "u-4711", undefined, "name").map((row) => row.contact.id),
      [1],
    );
    assert.deepEqual(
      contactRows(contacts, "all", "p1", names, "shop.example", undefined, "name").map((row) => row.contact.id),
      [3],
    );
  });

  it("adds the project to a contact or takes it off, leaving the others", () => {
    assert.deepEqual(withProject(contacts[1], "p1", true), ["p2", "p1"]);
    assert.deepEqual(withProject(contacts[0], "p1", false), ["p2"]);
    assert.deepEqual(withProject(contacts[0], "p1", true), ["p2", "p1"]);
  });
});
