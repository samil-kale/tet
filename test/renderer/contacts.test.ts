import * as assert from "node:assert/strict";
import { describe, it } from "node:test";
import { keepOrder } from "../../src/renderer/editor/contact/contact-order";
import {
  addressEdits,
  channelRefusals,
  initialsOf,
  replySubject,
  startAddress,
  startChannel,
  startReply,
  withDays,
} from "../../src/renderer/editor/contact/contact-words";
import { contactRows, withProject } from "../../src/renderer/lanes/contacts/contact-rows";
import type { Contact, ContactAddress, ContactMessage, MailStatus, WhatsAppStatus } from "../../src/shared/types/contacts";

/** editor/contact/contact-words.ts, contact-order.ts and lanes/contacts/contact-rows.ts: how a contact's tab and the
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

const MAIL: ContactAddress = { id: 11, channel: "mail", email: "mira@acme.example", label: "" };

describe("writing to a contact", () => {
  const linked: WhatsAppStatus = { state: "linked", connected: false };
  const account = { email: "me@example.com", host: "imap", port: 993, smtpHost: "smtp", smtpPort: 465 };
  const signedIn: MailStatus = { state: "signedIn", account, connected: false, folders: [] };

  it("is refused on a channel without an address or an account, not for a connection lost", () => {
    const both = contact(1, { addresses: [WHATSAPP, MAIL] });
    assert.deepEqual(channelRefusals(both, linked, signedIn), { whatsapp: undefined, mail: undefined });
    assert.deepEqual(channelRefusals(both, undefined, undefined), { whatsapp: undefined, mail: undefined });
    assert.deepEqual(channelRefusals(both, { state: "unlinked" }, { state: "signedOut" }), {
      whatsapp: "Link WhatsApp in Settings to send messages.",
      mail: "Sign in to Email in Settings to send emails.",
    });
    assert.equal(
      channelRefusals(both, linked, { ...signedIn, refused: true }).mail,
      "The mail server refused the password; sign in again in Settings.",
    );
    assert.equal(channelRefusals(contact(1, { addresses: [WHATSAPP] }), linked, signedIn).mail, "The contact has no email address.");
    assert.equal(channelRefusals(contact(1, { addresses: [MAIL] }), linked, signedIn).whatsapp, "The contact has no WhatsApp number.");
  });

  it("starts on the newest message's channel, or the other where that one is refused", () => {
    const last = { channel: "mail", at: 1, fromMe: false, text: "" } as const;
    const both = contact(1, { addresses: [WHATSAPP, MAIL], last });
    const free = { whatsapp: undefined, mail: undefined };
    assert.equal(startChannel(both, free), "mail");
    assert.equal(startChannel({ addresses: [WHATSAPP, MAIL] }, free), "whatsapp");
    assert.equal(startChannel(both, { ...free, mail: "no" }), "whatsapp");
    assert.equal(startChannel(both, { whatsapp: "no", mail: "no" }), "mail");
  });

  it("goes to the address the channel's newest message came by, else the first", () => {
    const second: ContactAddress = { ...MAIL, id: 12, email: "mira@home.example" };
    const both = contact(1, { addresses: [WHATSAPP, MAIL, second] });
    const mail: ContactMessage = {
      channel: "mail",
      id: "12:a",
      addressId: 12,
      at: 1,
      fromMe: false,
      text: "",
      subject: "",
      from: { name: "", email: "" },
      to: [],
      cc: [],
      attachments: [],
    };
    assert.equal(startAddress(both, "mail", [mail, message("b", new Date())])?.id, 12);
    assert.equal(startAddress(both, "mail", [])?.id, 11);
    assert.equal(startAddress(contact(1, { addresses: [WHATSAPP] }), "mail", []), undefined);
  });

  it("answers the contact's newest mail, never the user's own", () => {
    const mail = (id: string, fromMe: boolean): ContactMessage => ({
      channel: "mail",
      id,
      addressId: 11,
      at: 1,
      fromMe,
      text: "",
      subject: id,
      from: { name: "", email: "" },
      to: [],
      cc: [],
      attachments: [],
    });
    assert.equal(startReply([mail("a", false), mail("b", false), mail("c", true), message("d", new Date())])?.id, "b");
    assert.equal(startReply([mail("a", true), message("b", new Date())]), undefined);
  });

  it("starts a reply's subject after one Re:, whichever language said so already", () => {
    assert.equal(replySubject("Login fails"), "Re: Login fails");
    assert.equal(replySubject("RE: Login fails"), "RE: Login fails");
    assert.equal(replySubject("AW: Login fails"), "AW: Login fails");
    assert.equal(replySubject("Reports"), "Re: Reports");
    assert.equal(replySubject(""), "Re:");
  });
});

describe("contact-words", () => {
  it("opens Edit Contact on every address, email first, empty for a hidden number and a channel without one", () => {
    assert.deepEqual(addressEdits(contact(1, { addresses: [WHATSAPP, { ...WHATSAPP, id: 12, phone: undefined }, MAIL] })), [
      { id: 11, channel: "mail", text: "mira@acme.example" },
      { id: 10, channel: "whatsapp", text: "+4915112345678" },
      { id: 12, channel: "whatsapp", text: "" },
    ]);
    assert.deepEqual(addressEdits(contact(1, { addresses: [WHATSAPP] }))[0], { channel: "mail", text: "" });
  });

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

  it("takes the first letters of the first and last word, '#' for a number", () => {
    assert.equal(initialsOf("Mira Kovač"), "MK");
    assert.equal(initialsOf("anna maria lopez"), "AL");
    assert.equal(initialsOf("Bob"), "B");
    assert.equal(initialsOf("+49 151 2345678"), "#");
  });
});

describe("contact-order", () => {
  const last = (at: number) => ({ channel: "mail", at, fromMe: false, text: "" }) as const;
  const shown = [contact(1, { unread: true, last: last(1) }), contact(2, { openNotes: 1 }), contact(3, { last: last(3) })];
  const read = contact(1, { last: last(1) });
  const ids = (list: readonly Contact[]): number[] => list.map((each) => each.id);

  it("leaves a contact in its place once read, as main last said it", () => {
    const kept = keepOrder(shown, [shown[1], shown[2], read]);
    assert.deepEqual(ids(kept), [1, 2, 3]);
    assert.equal(kept[0].unread, false);
    assert.deepEqual(ids(keepOrder(kept, [shown[1], shown[2], read])), [1, 2, 3], "through a change that orders nothing");
  });

  it("takes main's order with a new message, a note done, a contact come or gone, and at first", () => {
    const kept = keepOrder(shown, [shown[1], shown[2], read]);
    const written = contact(3, { unread: true, last: last(4) });
    assert.deepEqual(ids(keepOrder(kept, [written, shown[1], read])), [3, 2, 1]);
    assert.deepEqual(ids(keepOrder(kept, [shown[2], read, contact(2)])), [3, 1, 2]);
    assert.deepEqual(ids(keepOrder(kept, [shown[1], shown[2], read, contact(4)])), [2, 3, 1, 4]);
    assert.deepEqual(ids(keepOrder(kept, [shown[2], read])), [3, 1]);
    assert.deepEqual(ids(keepOrder(undefined, [shown[1], read])), [2, 1]);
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

  it("lists the project's contacts, or the others with the projects they are in and their addresses", () => {
    assert.deepEqual(
      contactRows(contacts, "contacts", "p1", names, "", undefined, "name").map((row) => [row.name, row.channels]),
      [["Mira", ["mail"]]],
    );
    const others = contactRows(contacts, "others", "p1", names, "", undefined, "name");
    assert.deepEqual(
      others.map((row) => [row.name, row.projectNames, row.channels, row.detail]),
      [
        ["Contact 2", "api", ["whatsapp"], "Hidden number"],
        ["news@shop.example", "", ["mail"], "news@shop.example"],
      ],
    );
    assert.deepEqual(contactRows(contacts, "others", "p3", names, "", undefined, "name").map((row) => [row.projectNames, row.detail])[0], [
      "shop, api",
      "+4915112345678, mira@acme.example",
    ]);
  });

  it("says when a project's contact's newest message was, never what it says", () => {
    const [mira] = contactRows(contacts, "contacts", "p1", names, "", undefined, "name");
    assert.doesNotMatch(mira.detail, /Invoice/);
    const [silent] = contactRows([contact(4, { projects: ["p1"] })], "contacts", "p1", names, "", undefined, "name");
    assert.equal(silent.detail, "No messages");
  });

  it("shows a contact by its company where asked and it has one, its tooltip naming both", () => {
    const rows = contactRows(contacts, "others", "p3", names, "", undefined, "company");
    assert.deepEqual(
      rows.map((row) => row.name),
      ["Acme", "Contact 2", "news@shop.example"],
    );
    assert.match(rows[0].tooltip, /^Mira\nAcme\n/);
  });

  it("says in the tooltip how many notes are not done, none where all are", () => {
    const [open, done] = contactRows([contact(1, { openNotes: 2 }), contact(2)], "others", "p3", names, "", undefined, "name");
    assert.match(open.tooltip, /\nNotes not done: 2$/);
    assert.doesNotMatch(done.tooltip, /Notes/);
  });

  it("narrows to the contacts writing on a channel", () => {
    assert.deepEqual(
      contactRows(contacts, "others", "p3", names, "", "mail", "name").map((row) => row.contact.id),
      [1, 3],
    );
    assert.deepEqual(
      contactRows(contacts, "others", "p3", names, "", "whatsapp", "name").map((row) => row.contact.id),
      [1, 2],
    );
  });

  it("filters by every word typed, over name, company, addresses, the names channels give and fields", () => {
    assert.deepEqual(
      contactRows(contacts, "others", "p3", names, "acme mi", undefined, "name").map((row) => row.contact.id),
      [1],
    );
    assert.deepEqual(
      contactRows(contacts, "others", "p3", names, "49151", undefined, "name").map((row) => row.contact.id),
      [1],
    );
    assert.deepEqual(
      contactRows(contacts, "others", "p3", names, "u-4711", undefined, "name").map((row) => row.contact.id),
      [1],
    );
    assert.deepEqual(
      contactRows(contacts, "others", "p3", names, "shop.example", undefined, "name").map((row) => row.contact.id),
      [3],
    );
  });

  it("adds the project to a contact or takes it off, leaving the others", () => {
    assert.deepEqual(withProject(contacts[1], "p1", true), ["p2", "p1"]);
    assert.deepEqual(withProject(contacts[0], "p1", false), ["p2"]);
    assert.deepEqual(withProject(contacts[0], "p1", true), ["p2", "p1"]);
  });
});
