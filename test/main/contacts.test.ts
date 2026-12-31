import * as assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as path from "node:path";
import { Readable } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, it } from "node:test";
import {
  generateWAMessage,
  proto,
  WAMessageStubType,
  type AnyMessageContent,
  type BaileysEventMap,
  type WAMessage,
  type WAMessageUpdate,
} from "baileys";
import type { ImapFlow, MessageStructureObject } from "imapflow";
import type { createTransport, SMTPTransportOptions } from "nodemailer";
import { ContactStore, MAX_MAILS, type TypedAddress } from "../../src/main/contacts/contact-store";
import { Contacts } from "../../src/main/contacts/contacts";
import { contactsModule } from "../../src/main/contacts/contacts-module";
import type { MailAccountStore } from "../../src/main/contacts/mail-accounts";
import { mailConnection } from "../../src/main/contacts/mail-connection";
import type {
  HostEvent,
  MailConnectResult,
  PictureAsked,
  PictureLookup,
  StoredMailMessage,
  StoredWhatsAppMessage,
} from "../../src/main/contacts/protocol";
import { whatsappConnection } from "../../src/main/contacts/whatsapp-connection";
import {
  incomingMessage,
  isDirectChat,
  messageChange,
  outgoingContent,
  phoneOf,
  reactionChange,
  sourceMessage,
} from "../../src/main/contacts/whatsapp-normalize";
import { addressWords, type MailAccount, type MailStatus, type OutgoingFile, type WhatsAppStatus } from "../../src/shared/types/contacts";
import { deferred, forkedUtilities, forkUtilitiesInProcess, tempDir } from "../helpers";

/** contacts/: what of WhatsApp's messages and the mail account's mails is kept and how
 *  (whatsapp-normalize.ts, contact-store.ts, mail-connection.ts), and the channels linking, signing in
 *  and staying connected (whatsapp.ts, mail.ts, contacts.ts) over a faked process. */

const PHONE = "4915112345678";
const PN = `${PHONE}@s.whatsapp.net`;
const LID = "98765432101234@lid";
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const ME = "me@example.com";

/** As Baileys hands it, as `M1`. */
function waMessage(remoteJid: string, message: WAMessage["message"], fields: Partial<WAMessage> & { fromMe?: boolean } = {}): WAMessage {
  const { fromMe = false, ...rest } = fields;
  return { key: { remoteJid, id: "M1", fromMe }, messageTimestamp: 1_700_000_000, message, ...rest };
}

/** An address as the user typed it. */
const typedMail = (email: string): TypedAddress => ({ channel: "mail", email });
const typedPhone = (jids: string[]): TypedAddress => ({ channel: "whatsapp", jids, phone: PHONE });

function outgoingFile(name: string, mimetype: string, content: string): OutgoingFile {
  return { name, mimetype, dataBase64: Buffer.from(content).toString("base64") };
}

/** As Baileys' `sendMessage` makes and answers it, its media uploaded nowhere. */
function sentMessage(jid: string, content: AnyMessageContent, messageId: string): Promise<WAMessage> {
  return generateWAMessage(jid, content, {
    userJid: "491700000000@s.whatsapp.net",
    messageId,
    upload: async () => ({ mediaUrl: "https://mmg.whatsapp.net/x", directPath: "/x" }),
  });
}

describe("whatsapp-normalize", () => {
  it("sends a picture and a video as such and any other file as a document, the text its caption, fetched again from what is kept", async () => {
    const kindOf = (mimetype: string): string => Object.keys(outgoingContent("", outgoingFile("a", mimetype, "x")))[0];
    assert.deepEqual(["image/jpeg", "image/png", "video/mp4", "image/svg+xml", "audio/mpeg", ""].map(kindOf), [
      "image",
      "image",
      "video",
      "document",
      "document",
      "document",
    ]);
    const content = outgoingContent("The offer", outgoingFile("offer.pdf", "application/pdf", "%PDF"));
    const kept = incomingMessage(await sentMessage(PN, content, "S1"))?.message;
    assert.equal(kept?.fromMe, true);
    assert.equal(kept?.text, "The offer");
    assert.deepEqual(kept?.media, { kind: "document", mimetype: "application/pdf", fileName: "offer.pdf", size: 4 });
    // Kept as base64, which Baileys reads a media key from as well.
    const mediaKey = sourceMessage(kept?.source ?? "").message?.documentMessage?.mediaKey;
    assert.equal(Buffer.from(String(mediaKey), "base64").length, 32);
  });

  it("keeps a person's chat, by number or LID, and nothing else", () => {
    assert.equal(isDirectChat(PN), true);
    assert.equal(isDirectChat(LID), true);
    for (const jid of ["120363000000000000@g.us", "status@broadcast", "123@newsletter", "0@s.whatsapp.net", undefined]) {
      assert.equal(isDirectChat(jid), false, String(jid));
    }
  });

  it("reads the number off a number's id, with or without its device, and none off a LID", () => {
    assert.equal(phoneOf(PN), PHONE);
    assert.equal(phoneOf(`${PHONE}:3@s.whatsapp.net`), PHONE);
    assert.equal(phoneOf(LID), undefined);
  });

  it("reads a text, its time in ms and the name its sender gives", () => {
    const read = incomingMessage(waMessage(PN, { conversation: "Hello" }, { pushName: "Mira" }));
    assert.deepEqual(read, {
      jid: PN,
      pushName: "Mira",
      message: { channel: "whatsapp", id: "M1", at: 1_700_000_000_000, fromMe: false, text: "Hello" },
    });
  });

  it("takes a LID's chat with the number WhatsApp sends beside it, and not the user's own name", () => {
    const message = waMessage(LID, { conversation: "Hi" }, { fromMe: true, pushName: "Me" });
    message.key.remoteJidAlt = PN;
    const read = incomingMessage(message);
    assert.equal(read?.jid, LID);
    assert.equal(read?.altJid, PN);
    assert.equal(read?.pushName, undefined);
    assert.equal(read?.message.fromMe, true);
  });

  it("refuses a group's message, a reaction and a system notice", () => {
    assert.equal(incomingMessage(waMessage("120363000000000000@g.us", { conversation: "Hi all" })), undefined);
    assert.equal(incomingMessage(waMessage(PN, { reactionMessage: { text: "+1" } })), undefined);
    assert.equal(incomingMessage(waMessage(PN, null, { messageStubType: WAMessageStubType.REVOKE })), undefined);
  });

  it("reads media as its kind with what fetching it takes, a caption as its text", () => {
    const image = incomingMessage(waMessage(PN, { imageMessage: { caption: "The error", mimetype: "image/jpeg" } }));
    assert.equal(image?.message.text, "The error");
    assert.deepEqual(image?.message.media, { kind: "image", mimetype: "image/jpeg" });
    assert.ok(image?.message.source);
    const voice = incomingMessage(waMessage(PN, { audioMessage: { ptt: true, seconds: 12, mimetype: "audio/ogg" } }));
    assert.deepEqual(voice?.message.media, { kind: "voice", mimetype: "audio/ogg", seconds: 12 });
    const document = incomingMessage(waMessage(PN, { documentMessage: { fileName: "offer.pdf" } }));
    assert.deepEqual(document?.message.media, { kind: "document", fileName: "offer.pdf" });
  });

  it("reads a picture's copy in a higher quality as the message it names, with the copy's media", () => {
    const hd = incomingMessage(
      waMessage(
        PN,
        {
          messageContextInfo: {
            messageAssociation: {
              associationType: proto.MessageAssociation.AssociationType.HD_IMAGE_DUAL_UPLOAD,
              parentMessageKey: { remoteJid: PN, id: "SD" },
            },
          },
          associatedChildMessage: { message: { imageMessage: { caption: "The invoice", mimetype: "image/jpeg", fileLength: 900 } } },
        },
        { messageTimestamp: 1_700_000_003 },
      ),
    );
    assert.equal(hd?.message.id, "SD");
    assert.equal(hd?.message.text, "The invoice");
    assert.deepEqual(hd?.message.media, { kind: "image", mimetype: "image/jpeg", size: 900 });
    assert.equal(hd?.message.mediaCopy, true);
    assert.equal((sourceMessage(hd?.message.source ?? "{}").key as { id?: string }).id, "M1", "fetched as the copy");
    const album = incomingMessage(
      waMessage(PN, {
        messageContextInfo: {
          messageAssociation: {
            associationType: proto.MessageAssociation.AssociationType.MEDIA_ALBUM,
            parentMessageKey: { remoteJid: PN, id: "ALBUM" },
          },
        },
        associatedChildMessage: { message: { imageMessage: { mimetype: "image/jpeg" } } },
      }),
    );
    assert.equal(album?.message.id, "M1", "an album's picture is one of its own");
    assert.equal(album?.message.mediaCopy, undefined);
  });

  it("unwraps a disappearing message, and words what it shows no other way", () => {
    assert.equal(
      incomingMessage(waMessage(PN, { ephemeralMessage: { message: { conversation: "Gone soon" } } }))?.message.text,
      "Gone soon",
    );
    assert.equal(incomingMessage(waMessage(PN, { locationMessage: { degreesLatitude: 1 } }))?.message.text, "[Location]");
    assert.equal(incomingMessage(waMessage(PN, { pollCreationMessage: { name: "When?" } }))?.message.text, "[Poll] When?");
  });

  it("reads an edit as its new text and a revoke as deleted", () => {
    const key = { remoteJid: PN, id: "M1", fromMe: false };
    const edit: WAMessageUpdate = { key, update: { message: { editedMessage: { message: { conversation: "Fixed" } } } } };
    assert.deepEqual(messageChange(edit), { jid: PN, id: "M1", text: "Fixed" });
    const revoke: WAMessageUpdate = { key, update: { message: null, messageStubType: WAMessageStubType.REVOKE } };
    assert.deepEqual(messageChange(revoke), { jid: PN, id: "M1", deleted: true });
    assert.equal(messageChange({ key, update: {} }), undefined);
  });

  it("reads a reaction by the chat and side of its own key, one taken back as empty, and those a message is handed with", () => {
    const key = { remoteJid: PN, id: "M1", fromMe: true };
    const theirs = { remoteJid: LID, remoteJidAlt: PN, id: "R1", fromMe: false };
    assert.deepEqual(reactionChange({ key, reaction: { key: theirs, text: "👍" } }), {
      jid: LID,
      altJid: PN,
      id: "M1",
      by: "contact",
      emoji: "👍",
    });
    const own = { remoteJid: PN, id: "R2", fromMe: true };
    assert.deepEqual(reactionChange({ key, reaction: { key: own, text: "" } }), { jid: PN, id: "M1", by: "own", emoji: "" });
    assert.equal(reactionChange({ key, reaction: { key: { ...own, remoteJid: "1@g.us" }, text: "👍" } }), undefined);
    const reactions = [
      { key: theirs, text: "👍" },
      { key: own, text: "🙏" },
    ];
    assert.deepEqual(incomingMessage(waMessage(PN, { conversation: "Hi" }, { reactions }))?.message.reactions, {
      contact: "👍",
      own: "🙏",
    });
  });
});

/** A WhatsApp message at `minutes` past a fixed day's noon. */
function chat(id: string, minutes: number, fields: Partial<StoredWhatsAppMessage> = {}): StoredWhatsAppMessage {
  return { channel: "whatsapp", id, at: new Date(2026, 9, 1, 12, minutes).getTime(), fromMe: false, text: id, ...fields };
}

/** A mail at `minutes` past a fixed day's noon. */
function mail(id: string, minutes: number, fields: Partial<StoredMailMessage> = {}): StoredMailMessage {
  return {
    channel: "mail",
    id,
    at: new Date(2026, 9, 1, 12, minutes).getTime(),
    fromMe: false,
    text: id,
    subject: id,
    from: { name: "Mira", email: "mira@acme.example" },
    to: [{ name: "", email: ME }],
    cc: [],
    attachments: [],
    folder: "INBOX",
    uid: minutes,
    uidValidity: "7",
    thread: [],
    ...fields,
  };
}

const stores: ContactStore[] = [];

/** Written out after the test. */
function storeIn(dir: string): ContactStore {
  const store = new ContactStore(dir);
  stores.push(store);
  return store;
}

afterEach(() => {
  for (const store of stores.splice(0)) {
    store.flush();
  }
});

describe("ContactStore", () => {
  it("gives a WhatsApp address one id for both its ids, and a contact of its own, kept across a restart", () => {
    const dir = tempDir("contacts-store");
    const store = storeIn(dir);
    const id = store.ensureWhatsApp(LID, PN, PHONE);
    assert.equal(store.ensureWhatsApp(PN, undefined, undefined), id);
    assert.notEqual(store.ensureWhatsApp("491700000000@s.whatsapp.net", undefined, "491700000000"), id);
    store.flush();
    const again = storeIn(dir);
    assert.equal(again.whatsappAddressOf(PN), id);
    assert.deepEqual(again.contact(again.ownerOf(id)).addresses, [{ id, channel: "whatsapp", phone: PHONE, label: "" }]);
  });

  it("reads no address of WhatsApp's own account, nor the contact it alone made", () => {
    const dir = tempDir("contacts-store");
    const store = storeIn(dir);
    store.ensureWhatsApp("0@s.whatsapp.net", undefined, "0");
    const id = store.ensureWhatsApp(PN, undefined, PHONE);
    store.flush();
    const again = storeIn(dir);
    assert.equal(again.whatsappAddressOf("0@s.whatsapp.net"), undefined);
    assert.deepEqual(
      again.contacts().map((contact) => contact.addresses.map((address) => address.id)),
      [[id]],
    );
  });

  it("knows a mail address whatever its case, named as its mails give it until it has a name", () => {
    const store = storeIn(tempDir("contacts-store"));
    const id = store.ensureMail("Mira@Acme.example", "");
    assert.equal(store.ensureMail("mira@acme.example", "Mira K."), id);
    assert.equal(store.mailAddressOf("MIRA@acme.example"), id);
    assert.equal(store.contact(store.ownerOf(id)).addresses[0].label, "Mira K.");
  });

  it("keeps the newest mails of a mail address alone", () => {
    const dir = tempDir("contacts-store");
    const store = storeIn(dir);
    const id = store.ensureMail("mira@acme.example", "Mira");
    const mails = Array.from({ length: MAX_MAILS + 2 }, (_, minute) => mail(`m${minute}`, minute));
    store.addMessages(id, mails);
    const subjects = (kept: ContactStore): string[] =>
      kept.messages(kept.ownerOf(id), undefined, 50).messages.map((message) => (message.channel === "mail" ? message.subject : ""));
    assert.deepEqual(
      subjects(store),
      mails.slice(2).map((each) => each.subject),
    );
    store.flush();
    assert.deepEqual(
      subjects(storeIn(dir)),
      mails.slice(2).map((each) => each.subject),
    );
  });

  it("pages through a mail kept under two addresses once, and through notes and messages of one time", () => {
    const store = storeIn(tempDir("contacts-store"));
    const first = store.ensureMail("mira@acme.example", "");
    const second = store.ensureMail("mira@home.example", "");
    const id = store.ownerOf(first);
    store.merge(store.ownerOf(second), id);
    store.addMessages(first, [mail("a", 1), mail("b", 1)]);
    store.addMessages(second, [mail("a", 1), mail("b", 1)]);
    store.addNote(id, { channel: "note", id: "note:n", at: mail("a", 1).at, fromMe: true, text: "n", attachments: [] });
    const texts: string[] = [];
    let page = store.messages(id, undefined, 1);
    for (texts.unshift(page.messages[0].text); page.more; texts.unshift(page.messages[0].text)) {
      page = store.messages(id, page.messages[0], 1);
    }
    assert.deepEqual(texts, ["a", "b", "n"]);
  });

  it("merges messages by id, oldest first, the newest its preview, and never hands out where they came from", () => {
    const store = storeIn(tempDir("contacts-store"));
    const address = store.ensureWhatsApp(PN, undefined, PHONE);
    const id = store.ownerOf(address);
    store.addMessages(address, [chat("b", 2), chat("a", 1, { source: "{}" })]);
    store.addMessages(address, [chat("b", 2, { text: "b again" })]);
    const { messages, more } = store.messages(id, undefined, 10);
    assert.deepEqual(
      messages.map((message) => [message.id, "addressId" in message && message.addressId, message.text]),
      [
        [`${address}:a`, address, "a"],
        [`${address}:b`, address, "b again"],
      ],
    );
    assert.equal(more, false);
    assert.ok(messages.every((message) => !("source" in message)));
    assert.equal(store.contact(id).last?.text, "b again");
  });

  it("reads older pages before a message, never dropping one sent in the same millisecond", () => {
    const store = storeIn(tempDir("contacts-store"));
    const address = store.ensureWhatsApp(PN, undefined, PHONE);
    const id = store.ownerOf(address);
    store.addMessages(address, [...[1, 2, 3, 4].map((minute) => chat(`m${minute}`, minute)), chat("m4b", 4)]);
    const newest = store.messages(id, undefined, 2);
    assert.deepEqual(
      newest.messages.map((message) => message.text),
      ["m4", "m4b"],
    );
    assert.equal(newest.more, true);
    const older = store.messages(id, newest.messages[0], 2);
    assert.deepEqual(
      older.messages.map((message) => message.text),
      ["m2", "m3"],
    );
  });

  it("lists a contact's messages of every channel as one, or of one, a mail kept twice shown once", () => {
    const store = storeIn(tempDir("contacts-store"));
    const phone = store.ensureWhatsApp(PN, undefined, PHONE);
    const first = store.ensureMail("mira@acme.example", "Mira");
    const second = store.ensureMail("mira@home.example", "Mira");
    const id = store.ownerOf(phone);
    store.merge(store.ownerOf(first), id);
    store.merge(store.ownerOf(second), id);
    store.addMessages(phone, [chat("w1", 1), chat("w2", 3)]);
    store.addMessages(first, [mail("both", 2)]);
    store.addMessages(second, [mail("both", 2), mail("home", 4)]);
    assert.deepEqual(
      store.messages(id, undefined, 10).messages.map((message) => message.text),
      ["w1", "both", "w2", "home"],
    );
    assert.deepEqual(
      store.messages(id, undefined, 10, "mail").messages.map((message) => message.text),
      ["both", "home"],
    );
  });

  it("counts a contact unread until seen, or answered, and keeps that through a merge", () => {
    const store = storeIn(tempDir("contacts-store"));
    const phone = store.ensureWhatsApp(PN, undefined, PHONE);
    const email = store.ensureMail("mira@acme.example", "");
    store.addMessages(phone, [chat("a", 1)]);
    assert.equal(store.contact(store.ownerOf(phone)).unread, true);
    store.markSeen(store.ownerOf(phone), chat("a", 1).at);
    assert.equal(store.contact(store.ownerOf(phone)).unread, false);
    store.addMessages(email, [mail("m", 2)]);
    store.merge(store.ownerOf(email), store.ownerOf(phone));
    assert.equal(store.contact(store.ownerOf(phone)).unread, true, "the mail is still unread");
    store.addMessages(phone, [chat("b", 3, { fromMe: true })]);
    assert.equal(store.contact(store.ownerOf(phone)).unread, true, "an answer on WhatsApp reads no mail");
    store.addMessages(email, [mail("re", 4, { fromMe: true })]);
    assert.equal(store.contact(store.ownerOf(phone)).unread, false);
  });

  it("counts a contact unread again once marked so, but not where the user wrote last", () => {
    const store = storeIn(tempDir("contacts-store"));
    const phone = store.ensureWhatsApp(PN, undefined, PHONE);
    const id = store.ownerOf(phone);
    store.markUnread(id);
    assert.equal(store.contact(id).unread, false, "no message to be unread");
    store.addMessages(phone, [chat("a", 1)]);
    store.markSeen(id, chat("a", 1).at);
    store.markUnread(id);
    assert.equal(store.contact(id).unread, true);
    store.markSeen(id, chat("a", 1).at);
    assert.equal(store.contact(id).unread, false);
    store.addMessages(phone, [chat("b", 2, { fromMe: true })]);
    store.markUnread(id);
    assert.equal(store.contact(id).unread, false);
  });

  it("lists the unread first, then those with a note not done, each newest message first", () => {
    const store = storeIn(tempDir("contacts-store"));
    const added = (name: string, minutes: number, read: boolean): number => {
      const address = store.ensureMail(`${name}@acme.example`, name);
      store.addMessages(address, [mail(name, minutes)]);
      const id = store.ownerOf(address);
      if (read) {
        store.markSeen(id, mail(name, minutes).at);
      }
      return id;
    };
    const note = (id: string) => ({ channel: "note" as const, id, at: 1, fromMe: true as const, text: id, attachments: [] });
    const unreadOld = added("a", 1, false);
    const noteOld = added("b", 2, true);
    const unreadNew = added("c", 3, false);
    const noteNew = added("d", 4, true);
    const seen = added("e", 5, true);
    store.addNote(noteOld, note("note:b"));
    store.addNote(noteNew, note("note:d"));
    store.addNote(unreadOld, note("note:a"));
    const order = (): number[] => store.contacts().map((contact) => contact.id);
    assert.deepEqual(order(), [unreadNew, unreadOld, noteNew, noteOld, seen]);
    store.setDone(noteNew, "note:d", true);
    assert.deepEqual(order(), [unreadNew, unreadOld, noteOld, seen, noteNew]);
  });

  it("marks a message done and no longer, kept across a restart and through a channel handing it again", () => {
    const dir = tempDir("contacts-store");
    const store = storeIn(dir);
    const address = store.ensureWhatsApp(PN, undefined, PHONE);
    const id = store.ownerOf(address);
    store.addMessages(address, [chat("a", 1), chat("b", 2)]);
    const done = (kept: ContactStore): string[] =>
      kept
        .messages(id, undefined, 10)
        .messages.filter((message) => message.done)
        .map((message) => message.text);
    store.setDone(id, `${address}:a`, true);
    store.addMessages(address, [chat("a", 1, { text: "a again" })]);
    assert.deepEqual(done(store), ["a again"]);
    store.flush();
    const again = storeIn(dir);
    assert.deepEqual(done(again), ["a again"]);
    again.setDone(id, `${address}:a`, false);
    assert.deepEqual(done(again), []);
    assert.throws(() => again.setDone(id, `${address}:gone`, true));
  });

  it("keeps each side's reaction across a restart and through a channel handing the message again, until taken back", () => {
    const dir = tempDir("contacts-store");
    const store = storeIn(dir);
    const address = store.ensureWhatsApp(PN, undefined, PHONE);
    const id = store.ownerOf(address);
    store.addMessages(address, [chat("a", 1)]);
    const reactions = (kept: ContactStore) =>
      kept.messages(id, undefined, 10).messages.map((message) => (message.channel === "whatsapp" ? message.reactions : undefined));
    store.setReaction(address, "a", "contact", "👍");
    store.setReaction(address, "a", "own", "😂");
    store.setReaction(address, "a", "own", "🙏");
    store.setReaction(address, "gone", "own", "🙏");
    store.addMessages(address, [chat("a", 1)]);
    store.flush();
    const again = storeIn(dir);
    assert.deepEqual(reactions(again), [{ contact: "👍", own: "🙏" }]);
    again.setReaction(address, "a", "contact", "");
    assert.deepEqual(reactions(again), [{ own: "🙏" }]);
    again.setReaction(address, "a", "own", "");
    assert.deepEqual(reactions(again), [undefined]);
  });

  it("keeps a message's media gone across a restart and through a channel handing it again", () => {
    const dir = tempDir("contacts-store");
    const store = storeIn(dir);
    const address = store.ensureWhatsApp(PN, undefined, PHONE);
    const id = store.ownerOf(address);
    const image = chat("a", 1, { media: { kind: "image" }, source: "{}" });
    store.addMessages(address, [image, chat("b", 2)]);
    const gone = (kept: ContactStore): string[] =>
      kept
        .messages(id, undefined, 10)
        .messages.filter((message) => message.channel === "whatsapp" && message.mediaGone)
        .map((message) => message.text);
    store.setMediaGone(address, "a");
    store.setMediaGone(address, "not kept");
    store.addMessages(address, [image]);
    assert.deepEqual(gone(store), ["a"]);
    store.flush();
    assert.deepEqual(gone(storeIn(dir)), ["a"]);
  });

  it("shows a picture and its copy in a higher quality as one, with the copy's media, whichever came first", () => {
    const dir = tempDir("contacts-store");
    const store = storeIn(dir);
    const address = store.ensureWhatsApp(PN, undefined, PHONE);
    const id = store.ownerOf(address);
    const sd = (name: string): StoredWhatsAppMessage =>
      chat(name, 1, { text: "The invoice", media: { kind: "image", mimetype: "image/jpeg", size: 30 }, source: "sd" });
    const hd = (name: string): StoredWhatsAppMessage =>
      chat(name, 2, { text: "The invoice", media: { kind: "image", mimetype: "image/jpeg", size: 900 }, source: "hd", mediaCopy: true });
    const fetched = path.join(store.mediaDir(address), "first.jpg");
    fs.mkdirSync(path.dirname(fetched), { recursive: true });
    fs.writeFileSync(fetched, "sd");
    store.addMessages(address, [sd("first")]);
    store.setMediaGone(address, "first");
    store.setDone(id, `${address}:first`, true);
    store.addMessages(address, [hd("first")]);
    store.addMessages(address, [hd("second"), sd("second")]);
    store.addMessages(address, [sd("first"), hd("second")]);
    const { messages } = store.messages(id, undefined, 10);
    assert.deepEqual(
      messages.map(
        (message) => message.channel === "whatsapp" && [message.id, message.at, message.media?.size, message.mediaGone, message.done],
      ),
      [
        [`${address}:first`, chat("", 1).at, 900, undefined, true],
        [`${address}:second`, chat("", 1).at, 900, undefined, undefined],
      ],
    );
    assert.ok(messages.every((message) => !("mediaCopy" in message)));
    const second = store.message(id, `${address}:second`)?.message;
    assert.equal(second?.channel === "whatsapp" ? second.source : undefined, "hd", "fetched as the copy");
    assert.equal(fs.existsSync(fetched), false, "the picture fetched before is fetched again, as the copy");
  });

  it("hands an agent a WhatsApp message's day up to it, and a mail's thread", () => {
    const store = storeIn(tempDir("contacts-store"));
    const phone = store.ensureWhatsApp(PN, undefined, PHONE);
    const email = store.ensureMail("mira@acme.example", "");
    const id = store.ownerOf(phone);
    store.merge(store.ownerOf(email), id);
    const yesterday = chat("y", 0, { at: new Date(2026, 8, 30, 18).getTime() });
    store.addMessages(phone, [yesterday, chat("a", 1), chat("b", 2), chat("c", 3)]);
    assert.deepEqual(
      store.dayUpTo(id, `${phone}:b`).map((message) => message.text),
      ["a", "b"],
    );
    store.addMessages(email, [mail("q", 1), mail("other", 2), mail("answer", 3, { thread: ["q"] }), mail("later", 4, { thread: ["q"] })]);
    assert.deepEqual(
      store.threadUpTo(id, `${email}:answer`).map((message) => message.text),
      ["q", "answer"],
    );
  });

  it("merges a contact into another: addresses, projects and fields joined, the other's name kept", () => {
    const store = storeIn(tempDir("contacts-store"));
    const into = store.ownerOf(store.ensureWhatsApp(PN, undefined, PHONE));
    const email = store.ensureMail("mira@acme.example", "");
    const from = store.ownerOf(email);
    store.update(into, { name: "Mira", notes: "Calls on Fridays", projects: ["p1"], fields: [{ key: "userId", value: "u-1" }] });
    store.update(from, {
      name: "M. Kovač",
      company: "Acme",
      notes: "Pays late",
      projects: ["p1", "p2"],
      fields: [
        { key: "UserId", value: "u-2" },
        { key: "plan", value: "pro" },
      ],
    });
    store.merge(from, into);
    const merged = store.contact(into);
    assert.deepEqual(
      [merged.name, merged.company, merged.notes, merged.projects],
      ["Mira", "Acme", "Calls on Fridays\n\nPays late", ["p1", "p2"]],
    );
    assert.deepEqual(merged.fields, [
      { key: "userId", value: "u-1" },
      { key: "plan", value: "pro" },
    ]);
    assert.deepEqual(
      merged.addresses.map((address) => address.id),
      [merged.addresses[0].id, email],
    );
    assert.equal(store.ownerOf(email), into);
    assert.throws(() => store.contact(from));
    assert.throws(() => store.merge(into, into));
  });

  it("detaches an address into a contact of its own, its messages with it, but never a contact's last", () => {
    const store = storeIn(tempDir("contacts-store"));
    const phone = store.ensureWhatsApp(PN, undefined, PHONE);
    const email = store.ensureMail("mira@acme.example", "");
    const id = store.ownerOf(phone);
    store.merge(store.ownerOf(email), id);
    store.update(id, { name: "Mira", projects: ["p1"] });
    store.addMessages(email, [mail("m", 1)]);
    const detached = store.detach(id, email);
    assert.deepEqual(
      store.contact(id).addresses.map((address) => address.id),
      [phone],
    );
    const own = store.contact(detached);
    assert.deepEqual([own.name, own.projects], ["", []]);
    assert.deepEqual(
      store.messages(detached, undefined, 10).messages.map((message) => message.text),
      ["m"],
    );
    assert.throws(() => store.detach(id, phone), /one address at least/);
  });

  it("adds a mail address to a contact, merging in the contact that had it", () => {
    const store = storeIn(tempDir("contacts-store"));
    const id = store.ownerOf(store.ensureWhatsApp(PN, undefined, PHONE));
    assert.deepEqual(store.addMailAddress(id, "mira@acme.example"), {});
    assert.equal(store.ownerOf(store.mailAddressOf("mira@acme.example") ?? 0), id);
    const other = store.ownerOf(store.ensureMail("mira@home.example", ""));
    assert.deepEqual(store.addMailAddress(id, "Mira@Home.example"), { merged: other });
    assert.equal(store.contact(id).addresses.length, 3);
    assert.deepEqual(store.addMailAddress(id, "mira@acme.example"), {}, "an address of its own changes nothing");
  });

  it("creates a contact of a mail address, a number or both, found by every id of them, kept across a restart", () => {
    const dir = tempDir("contacts-store");
    const store = storeIn(dir);
    store.setWhatsAppName(LID, "Mira K.");
    const both = store.create({
      name: " Mira ",
      projects: ["p1", "p1"],
      addresses: [typedMail("Mira@Acme.example"), typedPhone([PN, LID])],
    });
    const mailOnly = store.create({ name: "", projects: [], addresses: [typedMail("ole@shop.example")] });
    store.flush();
    const again = storeIn(dir);
    const mira = again.contact(both);
    assert.deepEqual([mira.name, mira.projects], ["Mira", ["p1"]]);
    const [email, phone] = mira.addresses;
    assert.deepEqual(email, { id: email.id, channel: "mail", email: "Mira@Acme.example", label: "" });
    assert.deepEqual(phone, { id: phone.id, channel: "whatsapp", phone: PHONE, label: "Mira K." });
    assert.equal(again.mailAddressOf("mira@acme.example"), email.id);
    assert.equal(again.whatsappAddressOf(LID), phone.id);
    assert.equal(again.ensureWhatsApp(PN, undefined, PHONE), phone.id, "a message of the number finds it");
    assert.deepEqual(
      again.mailAddresses().find((address) => address.email === "ole@shop.example"),
      { id: again.contact(mailOnly).addresses[0].id, email: "ole@shop.example", history: false, kept: true },
      "one created is a contact the user touched, whose older mails are searched for",
    );
  });

  it("refuses to create a contact without an address, or of one another contact has", () => {
    const store = storeIn(tempDir("contacts-store"));
    store.ensureMail("mira@acme.example", "");
    store.ensureWhatsApp(LID, undefined, undefined);
    assert.throws(() => store.create({ name: "Mira", projects: [], addresses: [] }), /one address at least/);
    assert.throws(() => store.create({ name: "", projects: [], addresses: [typedMail("MIRA@acme.example")] }), /another contact's/);
    assert.throws(() => store.create({ name: "", projects: [], addresses: [typedPhone([PN, LID])] }), /another contact's/);
    assert.equal(store.contacts().length, 2);
  });

  it("takes an address typed over one without messages in its place, over one with messages beside it", () => {
    const store = storeIn(tempDir("contacts-store"));
    const id = store.create({
      name: "Mira",
      projects: [],
      addresses: [typedMail("mria@acme.example"), typedPhone([PN, LID])],
    });
    const [typo, phone] = store.contact(id).addresses.map((address) => address.id);
    store.addMessages(phone, [chat("a", 1)]);
    store.saveEdit(id, { company: "Acme" }, [
      { over: typo, typed: { channel: "mail", email: "mira@acme.example" } },
      { over: phone, typed: { channel: "whatsapp", jids: ["491700000001@s.whatsapp.net"], phone: "491700000001" } },
    ]);
    const edited = store.contact(id);
    assert.deepEqual(
      [edited.name, edited.company, edited.addresses.map(addressWords)],
      ["Mira", "Acme", ["mira@acme.example", `+${PHONE}`, "+491700000001"]],
    );
    assert.equal(store.mailAddressOf("mria@acme.example"), undefined);
    assert.notEqual(edited.addresses[0].id, typo, "what was read for the one replaced never counts for the new one");
    assert.deepEqual(
      store.messages(id, undefined, 10).messages.map((message) => "addressId" in message && message.addressId),
      [phone],
    );
    assert.doesNotThrow(() => store.setHistory(typo), "a history read under way outlives the address");
  });

  it("takes the first address of a channel, the contact then one the user touched", () => {
    const store = storeIn(tempDir("contacts-store"));
    const id = store.ownerOf(store.ensureMail("mira@acme.example", ""));
    store.saveEdit(id, {}, [{ over: store.mailAddressOf("mira@acme.example"), typed: { channel: "mail", email: "mira@home.example" } }]);
    assert.equal(store.prune(30, Date.now()), 0, "kept, though no mail of it came yet");
    store.saveEdit(id, {}, [{ typed: { channel: "whatsapp", jids: [PN], phone: PHONE } }]);
    assert.deepEqual(store.contact(id).addresses.map(addressWords), ["mira@home.example", `+${PHONE}`]);
  });

  it("notes the number typed over the address WhatsApp hid it of", () => {
    const store = storeIn(tempDir("contacts-store"));
    const hidden = store.ensureWhatsApp(LID, undefined, undefined);
    const id = store.ownerOf(hidden);
    store.saveEdit(id, {}, [{ over: hidden, typed: { channel: "whatsapp", jids: [PN, LID], phone: PHONE } }]);
    assert.deepEqual(store.contact(id).addresses, [{ id: hidden, channel: "whatsapp", phone: PHONE, label: "" }]);
    assert.equal(store.whatsappAddressOf(PN), hidden);
  });

  it("refuses to edit in an address a contact has already, or over one no longer the contact's, changing nothing", () => {
    const store = storeIn(tempDir("contacts-store"));
    const id = store.create({ name: "Mira", projects: [], addresses: [typedMail("mira@acme.example")] });
    const ole = store.ensureMail("ole@shop.example", "");
    const typed = (email: string) => ({ channel: "mail" as const, email });
    assert.throws(() => store.saveEdit(id, { name: "M" }, [{ typed: typed("OLE@shop.example") }]), /another contact's/);
    assert.throws(() => store.saveEdit(id, { name: "M" }, [{ over: ole, typed: typed("new@shop.example") }]), /no longer has this address/);
    assert.deepEqual([store.contact(id).name, store.contact(id).addresses.map(addressWords)], ["Mira", ["mira@acme.example"]]);
  });

  it("lets a mail sender the user never touched go once their last mail is older than the days", () => {
    const store = storeIn(tempDir("contacts-store"));
    const now = new Date(2026, 10, 15).getTime();
    const old = store.ensureMail("old@shop.example", "");
    const recent = store.ensureMail("new@shop.example", "");
    const named = store.ensureMail("named@shop.example", "");
    const phone = store.ensureWhatsApp(PN, undefined, PHONE);
    const created = store.contact(store.create({ name: "", projects: [], addresses: [typedMail("created@shop.example")] })).addresses[0].id;
    store.addMessages(old, [mail("o", 1)]);
    store.addMessages(recent, [mail("r", 1, { at: now - DAY_MS })]);
    store.addMessages(named, [mail("n", 1)]);
    store.addMessages(phone, [chat("w", 1)]);
    store.update(store.ownerOf(named), { name: "Named" });
    assert.equal(store.prune(30, now), 1);
    assert.equal(store.mailAddressOf("old@shop.example"), undefined);
    assert.deepEqual(
      store
        .contacts()
        .map((contact) => contact.addresses[0].id)
        .sort(),
      [recent, named, phone, created].sort(),
    );
  });

  it("drops one channel's messages and media, keeping every contact with what the user typed", () => {
    const dir = tempDir("contacts-store");
    const store = storeIn(dir);
    const phone = store.ensureWhatsApp(PN, undefined, PHONE);
    const email = store.ensureMail("mira@acme.example", "");
    const id = store.ownerOf(phone);
    store.merge(store.ownerOf(email), id);
    store.update(id, { name: "Mira", company: "Acme", notes: "Calls on Fridays", projects: ["p1"] });
    store.addMessages(phone, [chat("w", 1)]);
    store.addMessages(email, [mail("m", 2)]);
    store.setFolderState("INBOX", { uidValidity: "7", lastUid: 2 });
    fs.mkdirSync(store.mediaDir(phone), { recursive: true });
    store.wipe("whatsapp");
    assert.equal(fs.existsSync(store.mediaDir(phone)), false);
    assert.deepEqual(
      store.messages(id, undefined, 10).messages.map((message) => message.text),
      ["m"],
    );
    store.addOwnEmail("Alias@Me.example");
    store.flush();
    assert.equal(storeIn(dir).isOwnEmail("alias@me.example"), true);
    store.wipe("mail");
    assert.equal(store.folderState("INBOX"), undefined);
    assert.equal(store.isOwnEmail("alias@me.example"), false);
    const again = storeIn(dir);
    const contact = again.contact(id);
    assert.deepEqual([contact.name, contact.company, contact.notes, contact.projects], ["Mira", "Acme", "Calls on Fridays", ["p1"]]);
    assert.equal(contact.addresses.length, 2);
    assert.equal(contact.last, undefined);
    assert.deepEqual(again.messages(id, undefined, 10).messages, []);
  });

  it("keeps a contact detached from another, and the one it was detached from, however old their mails", () => {
    const store = storeIn(tempDir("contacts-store"));
    const first = store.ensureMail("mira@acme.example", "");
    const second = store.ensureMail("mira@home.example", "");
    store.addMessages(first, [mail("a", 1)]);
    store.addMessages(second, [mail("b", 1)]);
    store.merge(store.ownerOf(second), store.ownerOf(first));
    store.detach(store.ownerOf(first), second);
    assert.equal(store.prune(30, mail("", 1).at + 400 * DAY_MS), 0);
  });

  it("writes a change of an address beside those of many others", () => {
    const dir = tempDir("contacts-store");
    const store = storeIn(dir);
    const address = store.ensureWhatsApp(PN, undefined, PHONE);
    store.addMessages(address, [chat("a", 1)]);
    store.flush();
    const again = storeIn(dir);
    for (let other = 0; other < 40; other++) {
      again.addMessages(again.ensureWhatsApp(`49170000${1000 + other}@s.whatsapp.net`, undefined, undefined), [chat("x", 1)]);
    }
    again.setReaction(address, "a", "contact", "👍");
    again.flush();
    const [message] = storeIn(dir).messages(again.ownerOf(address), undefined, 10).messages;
    assert.deepEqual(message?.channel === "whatsapp" && message.reactions, { contact: "👍" });
  });

  it("counts a mail not yet seen unread, though its contact's older mails are read after it", () => {
    const store = storeIn(tempDir("contacts-store"));
    const address = store.ensureMail("mira@acme.example", "");
    store.addMessages(address, [mail("new", 5)]);
    store.addMessages(address, [mail("old", 1), mail("new", 5)], true);
    assert.equal(store.contact(store.ownerOf(address)).unread, true);
  });

  it("deletes what was fetched of a message deleted for everyone, or of a mail no longer kept", () => {
    const store = storeIn(tempDir("contacts-store"));
    const fetched = (file: string): string => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, "x");
      return file;
    };
    const phone = store.ensureWhatsApp(PN, undefined, PHONE);
    const picture = chat("a", 1, { media: { kind: "image", mimetype: "image/jpeg" }, source: "{}" });
    store.addMessages(phone, [picture]);
    const image = fetched(store.mediaFile(phone, picture));
    store.changeMessage(phone, "a", { deleted: true });
    assert.equal(fs.existsSync(image), false);
    assert.equal(store.contact(store.ownerOf(phone)).last?.text, "[Deleted]");

    const email = store.ensureMail("mira@acme.example", "");
    store.addMessages(email, [mail("m0", 0)]);
    const offer = fetched(path.join(store.attachmentsDir(email, "m0"), "2", "offer.pdf"));
    store.addMessages(
      email,
      Array.from({ length: MAX_MAILS }, (_, minute) => mail(`m${minute + 1}`, minute + 1)),
    );
    assert.equal(fs.existsSync(offer), false);
  });

  it("never deletes beyond a mail's own files, whatever its sender named it", () => {
    const store = storeIn(tempDir("contacts-store"));
    const address = store.ensureMail("mira@acme.example", "");
    const note = path.join(store.noteDir("note:a"), "1", "plan.pdf");
    fs.mkdirSync(path.dirname(note), { recursive: true });
    fs.writeFileSync(note, "x");
    for (const id of ["..", ".", " .. ", ". ."]) {
      assert.equal(path.dirname(store.attachmentsDir(address, id)), store.mediaDir(address), id);
      store.addMessages(address, [mail(id, 1)]);
      store.removeMail(address, id);
    }
    assert.ok(fs.existsSync(note));
  });

  it("takes a removed project off every contact", () => {
    const store = storeIn(tempDir("contacts-store"));
    const first = store.ownerOf(store.ensureWhatsApp(PN, undefined, PHONE));
    const second = store.ownerOf(store.ensureMail("mira@acme.example", ""));
    store.update(first, { projects: ["p1", "p2"] });
    store.update(second, { projects: ["p1"] });
    store.forgetProject("p1");
    assert.deepEqual(store.contact(first).projects, ["p2"]);
    assert.deepEqual(store.contact(second).projects, []);
  });
});

describe("the contacts' files", () => {
  const filesIn = (dir: string): Record<string, string> =>
    Object.fromEntries(
      fs
        .readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => path.join(entry.parentPath, entry.name))
        .sort()
        .map((file) => [path.relative(dir, file).split(path.sep).join("/"), fs.readFileSync(file, "utf8")]),
    );
  const changedBetween = (before: Record<string, string>, after: Record<string, string>): string[] =>
    [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((name) => before[name] !== after[name]);

  it("are touched where something changed alone: a message its month's, a contact its own, what is gone deleted", () => {
    const dir = tempDir("contacts-files");
    const store = storeIn(dir);
    const phone = store.ensureWhatsApp(PN, undefined, PHONE);
    const email = store.ensureMail("mira@acme.example", "");
    const [id, other] = [store.ownerOf(phone), store.ownerOf(email)];
    const november = chat("n", 1, { at: Date.UTC(2026, 10, 5) });
    store.addMessages(phone, [chat("a", 1), november]);
    store.addMessages(email, [mail("m", 1)]);
    store.flush();
    let before = filesIn(dir);
    assert.deepEqual(
      Object.keys(before).sort(),
      [
        `contacts/${id}.json`,
        `contacts/${other}.json`,
        `messages/${email}/2026-10.jsonl`,
        `messages/${phone}/2026-10.jsonl`,
        `messages/${phone}/2026-11.jsonl`,
        "state.json",
      ].sort(),
    );
    const changes = (change: () => void): string[] => {
      change();
      store.flush();
      const after = filesIn(dir);
      const changed = changedBetween(before, after);
      before = after;
      return changed.sort();
    };
    assert.deepEqual(
      changes(() => store.addMessages(phone, [chat("b", 2), november])),
      [`messages/${phone}/2026-10.jsonl`],
    );
    assert.deepEqual(
      changes(() => store.update(id, { name: "Mira" })),
      [`contacts/${id}.json`],
    );
    assert.deepEqual(
      changes(() => store.merge(other, id)),
      [`contacts/${id}.json`, `contacts/${other}.json`].sort(),
    );
    assert.deepEqual(
      changes(() => store.removeMail(email, "m")),
      [`messages/${email}/2026-10.jsonl`],
    );
    assert.equal(fs.existsSync(path.join(dir, "messages", String(email))), false);
    storeIn(dir).flush();
    assert.deepEqual(filesIn(dir), before, "the same contents give the same bytes");
  });

  it("hold their notes, counted anew at a restart", () => {
    const dir = tempDir("contacts-files");
    const store = storeIn(dir);
    const id = store.ownerOf(store.ensureWhatsApp(PN, undefined, PHONE));
    store.addNote(id, { channel: "note", id: "note:a", at: 1, fromMe: true, text: "a", attachments: [] });
    store.flush();
    const again = storeIn(dir);
    assert.equal(again.contact(id).openNotes, 1);
    assert.equal(again.note(id, "note:a")?.text, "a");
  });

  it("are refused when one is broken, and left as they are", () => {
    for (const name of ["contacts/5.json", "messages/5/2026-10.jsonl", "state.json"]) {
      const dir = tempDir("contacts-files");
      const file = path.join(dir, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, "{ secret");
      assert.throws(
        () => new ContactStore(dir),
        (error: Error) => error.message.includes("is broken") && !error.message.includes("secret"),
      );
      assert.equal(fs.readFileSync(file, "utf8"), "{ secret");
    }
  });

  it("are written on after a write that failed", () => {
    const dir = tempDir("contacts-files");
    const store = storeIn(dir);
    const address = store.ensureWhatsApp(PN, undefined, PHONE);
    store.addMessages(address, [chat("a", 1)]);
    const blocked = path.join(dir, "messages");
    fs.writeFileSync(blocked, "");
    assert.throws(() => store.flush());
    assert.equal(fs.existsSync(path.join(dir, "state.json")), false, "never says more was read than is kept");
    fs.rmSync(blocked);
    store.flush();
    assert.equal(storeIn(dir).messages(store.ownerOf(address), undefined, 10).messages.length, 1);
  });

  /** As TET kept them before the files. */
  const databaseIn = (dir: string): void => {
    const db = new DatabaseSync(path.join(dir, "contacts.db"));
    for (const table of ["contacts", "addresses", "names", "folders", "state"]) {
      db.exec(`CREATE TABLE ${table} (key TEXT PRIMARY KEY, data TEXT NOT NULL)`);
    }
    db.exec("CREATE TABLE messages (address_id INTEGER, id TEXT, at INTEGER, data TEXT)");
    db.exec("CREATE TABLE notes (id TEXT, contact_id INTEGER, at INTEGER, data TEXT)");
    db.exec("PRAGMA user_version = 1");
    const record = (table: string, key: string, data: unknown): unknown =>
      db.prepare(`INSERT INTO ${table} VALUES (?, ?)`).run(key, JSON.stringify(data));
    record("contacts", "3", { name: "Mira", company: "", notes: "", fields: [], projects: ["p1"], addresses: [7] });
    record("addresses", "7", { channel: "whatsapp", jids: [PN], phone: PHONE, label: "", readAt: 0 });
    record("names", LID, "Ole");
    record("folders", "INBOX", { uidValidity: "7", lastUid: 4 });
    record("state", "ownEmails", [ME]);
    const message = chat("a", 1);
    db.prepare("INSERT INTO messages VALUES (7, ?, ?, ?)").run(message.id, message.at, JSON.stringify(message));
    const note = { channel: "note", id: "note:a", at: 1, fromMe: true, text: "n", attachments: [] };
    db.prepare("INSERT INTO notes VALUES (?, 3, ?, ?)").run(note.id, note.at, JSON.stringify(note));
    db.close();
  };

  it("take in the database once, its ids kept, and set it aside until a channel's messages are dropped", () => {
    const dir = tempDir("contacts-files");
    databaseIn(dir);
    const store = storeIn(dir);
    assert.deepEqual(
      store.messages(3, undefined, 10).messages.map((message) => message.id),
      ["note:a", "7:a"],
    );
    const contact = store.contact(3);
    assert.deepEqual([contact.name, contact.projects, contact.unread, contact.openNotes], ["Mira", ["p1"], true, 1]);
    assert.deepEqual([store.folderState("INBOX")?.lastUid, store.isOwnEmail(ME)], [4, true]);
    assert.equal(fs.existsSync(path.join(dir, "contacts.db")), false);
    assert.ok(fs.existsSync(path.join(dir, "contacts.db.bak")));
    store.wipe("whatsapp");
    assert.equal(fs.existsSync(path.join(dir, "contacts.db.bak")), false);
  });

  it("leave a database beside them alone once they are there", () => {
    const dir = tempDir("contacts-files");
    const store = storeIn(dir);
    const address = store.ensureMail("ole@shop.example", "");
    store.flush();
    databaseIn(dir);
    const again = storeIn(dir);
    assert.deepEqual(
      again.contacts().map((contact) => contact.addresses[0].id),
      [address],
    );
    assert.ok(fs.existsSync(path.join(dir, "contacts.db")));
  });
});

interface ServerMail {
  folder: string;
  uid: number;
  from: string;
  to?: string[];
  at: Date;
  /** Where that is not its own date. */
  arrived?: Date;
  subject?: string;
  text?: string;
  headers?: string;
  /** Its attachment, `offer.pdf`, is part 2. */
  attachment?: string;
  /** Marked deleted, not yet expunged. */
  deleted?: true;
  draft?: true;
  /** In angle brackets; unset, one made of where it lies. */
  messageId?: string;
  /** As X-GM-LABELS names them. */
  labels?: string[];
}

/** An IMAP server faked as ImapFlow speaks to it. */
function fakeServer(folders: { path: string; specialUse?: string }[], mails: ServerMail[], refuse = false) {
  const log: string[] = [];
  const of = (path: string): ServerMail[] => mails.filter((entry) => entry.folder === path);
  const messageIdOf = (entry: ServerMail): string => entry.messageId ?? `<${entry.folder}-${entry.uid}@mail.example>`;
  const make = (): ImapFlow => {
    let selected: string | undefined;
    const opened: { mailbox: false | { path: string; uidValidity: bigint; uidNext: number } } = { mailbox: false };
    const client = Object.assign(new EventEmitter(), opened, {
      connect: async () => {
        if (refuse) {
          throw Object.assign(new Error("Command failed"), { authenticationFailed: true, responseText: "Invalid credentials" });
        }
      },
      list: async () => folders,
      getMailboxLock: async (path: string, options?: { readOnly?: boolean }) => {
        log.push(`${options?.readOnly ? "examine" : "select"} ${path}`);
        if (selected === path) {
          // As ImapFlow: not selected again, so its `uidNext` stays that of the first time.
          return { path, release: () => undefined };
        }
        selected = path;
        client.mailbox = { path, uidValidity: 7n, uidNext: Math.max(0, ...of(path).map((entry) => entry.uid)) + 1 };
        return { path, release: () => undefined };
      },
      append: async (path: string, raw: Buffer, flags: string[]) => {
        log.push(`append ${path} ${flags.join(",")}`);
        const header = (name: string): string => new RegExp(`^${name}: (.*)$`, "im").exec(raw.toString())?.[1].trim() ?? "";
        mails.push({
          folder: path,
          uid: Math.max(0, ...of(path).map((entry) => entry.uid)) + 1,
          from: header("From"),
          to: [header("To")],
          at: new Date(),
          subject: header("Subject"),
          messageId: header("Message-ID"),
        });
        return { destination: path };
      },
      search: async (query: {
        since?: Date;
        uid?: string;
        or?: { from?: string; to?: string }[];
        header?: Record<string, string>;
        deleted?: boolean;
        draft?: boolean;
      }) => {
        // Every search leaves out drafts and what is marked deleted, so the log names the rest.
        assert.deepEqual([query.deleted, query.draft], [false, false]);
        const keys = Object.keys(query).flatMap((key) =>
          key === "deleted" || key === "draft" ? [] : [key === "uid" ? `uid ${query.uid}` : key],
        );
        log.push(`search ${selected} ${keys.join(",")}`);
        const inFolder = of(selected ?? "").filter((entry) => !entry.deleted && !entry.draft);
        const newest = Math.max(0, ...inFolder.map((entry) => entry.uid));
        return inFolder
          .filter((entry) => {
            if (query.since) {
              return entry.at >= query.since;
            }
            if (query.uid?.includes(":") === false) {
              return query.uid.split(",").map(Number).includes(entry.uid);
            }
            if (query.uid) {
              return entry.uid >= Number(query.uid.split(":")[0]) || entry.uid === newest;
            }
            if (query.header) {
              return messageIdOf(entry) === query.header["message-id"];
            }
            const email = query.or?.[0]?.from ?? "";
            return entry.from === email || (entry.to ?? [ME]).includes(email);
          })
          .map((entry) => entry.uid);
      },
      fetch: async function* (uids: number[]) {
        for (const uid of uids) {
          const entry = of(selected ?? "").find((candidate) => candidate.uid === uid);
          if (!entry) {
            continue;
          }
          const text: MessageStructureObject = { type: "text/plain", part: "1" };
          const structure = entry.attachment
            ? ({
                type: "multipart/mixed",
                childNodes: [
                  text,
                  { type: "application/pdf", part: "2", disposition: "attachment", dispositionParameters: { filename: "offer.pdf" } },
                ],
              } as MessageStructureObject)
            : ({ type: "text/plain" } as MessageStructureObject);
          yield {
            uid,
            envelope: {
              date: entry.at,
              subject: entry.subject ?? "",
              messageId: messageIdOf(entry),
              from: [{ name: "", address: entry.from }],
              to: (entry.to ?? [ME]).map((address) => ({ name: "", address })),
              cc: [],
            },
            bodyStructure: structure,
            headers: Buffer.from(entry.headers ?? ""),
            internalDate: entry.arrived ?? entry.at,
            labels: entry.labels && new Set(entry.labels),
          };
        }
      },
      download: async (uid: string, part: string) => {
        log.push(`download ${selected} ${uid} ${part}`);
        const entry = of(selected ?? "").find((candidate) => candidate.uid === Number(uid));
        const content = part === "2" ? (entry?.attachment ?? "") : (entry?.text ?? "");
        return { meta: {}, content: Readable.from([Buffer.from(content)]) };
      },
      logout: async () => undefined,
      close: () => undefined,
    });
    return client as unknown as ImapFlow;
  };
  return { log, make };
}

const MAIL_ACCOUNT: MailAccount = { email: ME, host: "imap.example.com", port: 993, smtpHost: "smtp.example.com", smtpPort: 465 };
const SIGN_IN = { ...MAIL_ACCOUNT, password: "app-pass" };
const INBOX = { path: "INBOX", specialUse: "\\Inbox" };
const SENT = { path: "Sent", specialUse: "\\Sent" };

/** nodemailer's transport faked: how it was made, and the mails it was handed; with `refuse`, each
 *  refused in its words. */
function fakeSmtp(refuse?: string) {
  const made: SMTPTransportOptions[] = [];
  const sent: { to: string[]; raw: string }[] = [];
  const answer = (): void => {
    if (refuse !== undefined) {
      throw new Error(refuse);
    }
  };
  const make = (options: SMTPTransportOptions): ReturnType<typeof createTransport> => {
    made.push(options);
    return {
      verify: async () => answer(),
      sendMail: async ({ envelope, raw }: { envelope: { to: string[] }; raw: Buffer }) => {
        answer();
        sent.push({ to: envelope.to, raw: raw.toString() });
      },
    } as unknown as ReturnType<typeof createTransport>;
  };
  return { made, sent, make };
}

async function readOnce(store: ContactStore, server: ReturnType<typeof fakeServer>, days = 30): Promise<MailConnectResult> {
  const connection = mailConnection(
    () => store,
    () => undefined,
    (what, error) => assert.fail(`${what}: ${String(error)}`),
    server.make,
  );
  const result = await connection.connect(SIGN_IN, days);
  // Waits for the read under way.
  await connection.disconnect();
  return result;
}

describe("mailConnection", () => {
  const recent = (days: number): Date => new Date(Date.now() - days * DAY_MS);

  it("reads every folder read-only, taking new senders from the inbox alone, never a list's or the user's own", async () => {
    const store = storeIn(tempDir("contacts-mail"));
    const server = fakeServer(
      [INBOX, SENT, { path: "Junk", specialUse: "\\Junk" }],
      [
        { folder: "INBOX", uid: 1, from: "mira@acme.example", at: recent(2), subject: "Login fails", text: "It fails." },
        { folder: "INBOX", uid: 2, from: "news@shop.example", at: recent(2), headers: "List-Unsubscribe: <mailto:off@shop.example>\r\n" },
        { folder: "INBOX", uid: 3, from: ME, to: ["bob@other.example"], at: recent(2) },
        { folder: "Sent", uid: 1, from: ME, to: ["stranger@other.example"], at: recent(2) },
        { folder: "Junk", uid: 1, from: "spam@other.example", at: recent(2) },
      ],
    );
    assert.deepEqual(await readOnce(store, server), { ok: true, folders: ["INBOX", "Sent"] });
    assert.deepEqual(
      store.contacts().map((contact) => contact.addresses.map((address) => address.channel === "mail" && address.email)),
      [["mira@acme.example"]],
    );
    const [mira] = store.contacts();
    const [message] = store.messages(mira.id, undefined, 10).messages;
    assert.equal(message.channel === "mail" && message.subject, "Login fails");
    assert.equal(message.text, "It fails.");
    assert.equal(mira.unread, false, "what a first look finds counts as read");
    assert.ok(
      server.log
        .filter((entry) => / (INBOX|Sent|Junk)$/.test(entry) && !entry.startsWith("search"))
        .every((entry) => entry.startsWith("examine")),
      "never opened to write",
    );
    assert.ok(!server.log.some((entry) => entry.includes("Junk")));
    assert.deepEqual(store.folderState("INBOX"), { uidValidity: "7", lastUid: 3, days: 30 });
  });

  it("reads only what came since, in every folder for a known address, as unread", async () => {
    const store = storeIn(tempDir("contacts-mail"));
    const mails: ServerMail[] = [{ folder: "INBOX", uid: 1, from: "mira@acme.example", at: recent(2) }];
    const server = fakeServer([INBOX, SENT], mails);
    await readOnce(store, server);
    mails.push(
      { folder: "INBOX", uid: 2, from: "mira@acme.example", at: recent(1), text: "Still failing" },
      { folder: "Sent", uid: 1, from: ME, to: ["mira@acme.example"], at: recent(0), text: "Which browser?" },
    );
    server.log.length = 0;
    await readOnce(store, server);
    assert.ok(server.log.includes("search INBOX uid 2:*"), "the inbox from its last mail on");
    const [mira] = store.contacts();
    assert.equal(store.messages(mira.id, undefined, 10).messages.length, 3);
    assert.equal(mira.unread, false, "the user's answer reads what came before it");
    mails.push({ folder: "INBOX", uid: 3, from: "mira@acme.example", at: new Date(Date.now() + MINUTE_MS), text: "Chrome" });
    await readOnce(store, server);
    assert.equal(store.contact(mira.id).unread, true);
  });

  it("searches a touched contact's older mails once, as read", async () => {
    const store = storeIn(tempDir("contacts-mail"));
    const address = store.ensureMail("old@acme.example", "");
    store.update(store.ownerOf(address), { name: "Old Customer" });
    const server = fakeServer([INBOX], [{ folder: "INBOX", uid: 1, from: "old@acme.example", at: recent(400), text: "Back then" }]);
    await readOnce(store, server);
    const id = store.ownerOf(address);
    assert.deepEqual(
      store.messages(id, undefined, 10).messages.map((message) => message.text),
      ["Back then"],
    );
    assert.equal(store.contact(id).unread, false);
    assert.deepEqual(store.mailAddresses(), [{ id: address, email: "old@acme.example", history: true, kept: true }]);
    server.log.length = 0;
    await readOnce(store, server);
    assert.ok(!server.log.includes("search INBOX or"));
  });

  it("learns an address the account sent from as its own, reading anew what came to it as unread", async () => {
    const store = storeIn(tempDir("contacts-mail"));
    const alias = store.ensureMail("alias@me.example", "");
    store.update(store.ownerOf(alias), { name: "Alias" });
    const mails: ServerMail[] = [{ folder: "INBOX", uid: 1, from: "mira@acme.example", to: ["alias@me.example"], at: recent(3) }];
    const server = fakeServer([INBOX, SENT], mails);
    await readOnce(store, server);
    assert.deepEqual(
      store.contacts().map((contact) => contact.name),
      ["Alias"],
      "to an address not yet known as the account's, the mail is that contact's",
    );
    mails.push({ folder: "Sent", uid: 1, from: "alias@me.example", to: ["jan@other.example"], at: recent(0) });
    server.log.length = 0;
    await readOnce(store, server);
    assert.equal(store.isOwnEmail("ALIAS@me.example"), true);
    assert.ok(server.log.includes("search INBOX since"), "the inbox read anew");
    const mira = store
      .contacts()
      .find((contact) => contact.addresses.some((address) => address.channel === "mail" && address.email === "mira@acme.example"));
    assert.ok(mira);
    assert.equal(store.messages(mira.id, undefined, 10).messages.length, 1);
    assert.equal(mira.unread, true);
    assert.equal(store.messages(store.ownerOf(alias), undefined, 10).messages.length, 1, "the contact it was taken as keeps it");
    server.log.length = 0;
    await readOnce(store, server);
    assert.ok(!server.log.includes("search INBOX since"), "read anew once");
  });

  it("learns the account's own address from Gmail's Sent label, before taking the mails read with it", async () => {
    const store = storeIn(tempDir("contacts-mail"));
    const server = fakeServer(
      [INBOX, { path: "[Gmail]/All Mail", specialUse: "\\All" }, { path: "[Gmail]/Sent Mail", specialUse: "\\Sent" }],
      [
        { folder: "[Gmail]/All Mail", uid: 1, from: "mira@acme.example", to: ["alias@me.example"], at: recent(2) },
        { folder: "[Gmail]/All Mail", uid: 2, from: "alias@me.example", to: ["jan@other.example"], at: recent(1), labels: ["\\Sent"] },
      ],
    );
    assert.deepEqual(await readOnce(store, server), { ok: true, folders: ["[Gmail]/All Mail"] }, "All Mail alone");
    assert.equal(store.isOwnEmail("alias@me.example"), true);
    assert.deepEqual(
      store.contacts().map((contact) => contact.addresses.map((address) => address.channel === "mail" && address.email)),
      [["mira@acme.example"]],
    );
    assert.equal(server.log.filter((entry) => entry.endsWith(" since")).length, 1, "nothing read before, nothing read anew");
  });

  it("takes a kept mail out once it is gone from the server or marked deleted there, its attachments with it", async () => {
    const store = storeIn(tempDir("contacts-mail"));
    const mails: ServerMail[] = [
      { folder: "INBOX", uid: 1, from: "mira@acme.example", at: recent(3), attachment: "%PDF" },
      { folder: "INBOX", uid: 2, from: "mira@acme.example", at: recent(2), text: "Still failing" },
      { folder: "INBOX", uid: 3, from: "mira@acme.example", at: recent(1) },
      { folder: "INBOX", uid: 4, from: "jan@other.example", at: recent(1) },
    ];
    const server = fakeServer([INBOX], mails);
    const connection = mailConnection(
      () => store,
      () => undefined,
      (what, error) => assert.fail(`${what}: ${String(error)}`),
      server.make,
    );
    await connection.connect(SIGN_IN, 30);
    await connection.disconnect();
    const mira = store
      .contacts()
      .find((contact) => contact.addresses.some((address) => address.channel === "mail" && address.email === "mira@acme.example"));
    assert.ok(mira);
    const [first] = store.messages(mira.id, undefined, 10).messages;
    const kept = store.message(mira.id, first.id);
    assert.ok(kept?.message.channel === "mail");
    await connection.connect(SIGN_IN, 30);
    const fetched = await connection.fetchAttachment(kept.addressId, kept.message, "2");
    await connection.disconnect();
    mails.splice(0, 1);
    mails[1].deleted = true;
    mails.splice(2, 1);
    await readOnce(store, server);
    assert.deepEqual(
      store.messages(mira.id, undefined, 10).messages.map((message) => message.text),
      ["Still failing"],
    );
    assert.equal(store.contact(mira.id).last?.text, "Still failing");
    assert.ok(!fs.existsSync(path.dirname(path.dirname(fetched.path))), "its attachments gone");
    assert.deepEqual(
      store.contacts().map((contact) => contact.id),
      [mira.id],
      "a new sender whose mails are all gone goes with them",
    );
  });

  it("takes no draft, and no mail as sent after it arrived", async () => {
    const store = storeIn(tempDir("contacts-mail"));
    const arrived = recent(1);
    const server = fakeServer(
      [INBOX],
      [
        { folder: "INBOX", uid: 1, from: "mira@acme.example", at: recent(-400), arrived, text: "From the future" },
        { folder: "INBOX", uid: 2, from: ME, to: ["mira@acme.example"], at: recent(0), draft: true },
      ],
    );
    await readOnce(store, server);
    const { messages } = store.messages(store.contacts()[0].id, undefined, 10);
    assert.deepEqual(
      messages.map((message) => [message.text, message.at]),
      [["From the future", arrived.getTime()]],
    );
  });

  it("reads a mail that comes while connected, though its one folder stays selected", async () => {
    const store = storeIn(tempDir("contacts-mail"));
    const mails: ServerMail[] = [{ folder: "INBOX", uid: 1, from: "mira@acme.example", at: recent(2) }];
    const server = fakeServer([INBOX], mails);
    const connection = mailConnection(
      () => store,
      () => undefined,
      (what, error) => assert.fail(`${what}: ${String(error)}`),
      server.make,
    );
    await connection.connect(SIGN_IN, 30);
    await eventuallyRead(store);
    await settle();
    mails.push({ folder: "INBOX", uid: 2, from: "mira@acme.example", at: recent(1), text: "Still failing" });
    connection.syncSoon();
    await settle();
    await connection.disconnect();
    const [mira] = store.contacts();
    assert.equal(mira.last?.text, "Still failing");
    assert.equal(mira.unread, true);
  });

  it("reads further back once more days are asked for, leaving what is unread so", async () => {
    const store = storeIn(tempDir("contacts-mail"));
    const mails: ServerMail[] = [
      { folder: "INBOX", uid: 1, from: "ole@shop.example", at: recent(50) },
      { folder: "INBOX", uid: 2, from: "mira@acme.example", at: recent(3) },
    ];
    const server = fakeServer([INBOX], mails);
    await readOnce(store, server);
    mails.push({ folder: "INBOX", uid: 3, from: "mira@acme.example", at: recent(1) });
    await readOnce(store, server);
    const unread = (): [string, boolean][] => store.contacts().map((contact) => [addressWords(contact.addresses[0]), contact.unread]);
    assert.deepEqual(unread(), [["mira@acme.example", true]]);
    await readOnce(store, server, 90);
    assert.deepEqual(unread(), [
      ["mira@acme.example", true],
      ["ole@shop.example", false],
    ]);
    server.log.length = 0;
    await readOnce(store, server, 90);
    assert.ok(!server.log.includes("search INBOX since"), "read further back once");
  });

  it("keeps no connection signed out of while it was made, and never logs in unencrypted", async () => {
    const store = storeIn(tempDir("contacts-mail"));
    const server = fakeServer([INBOX], [{ folder: "INBOX", uid: 1, from: "mira@acme.example", at: recent(1) }]);
    const reached = deferred();
    let closed = false;
    const made: { secure?: boolean; doSTARTTLS?: boolean }[] = [];
    const connection = mailConnection(
      () => store,
      () => undefined,
      (what, error) => assert.fail(`${what}: ${String(error)}`),
      (options) => {
        made.push({ secure: options.secure, doSTARTTLS: options.doSTARTTLS });
        return Object.assign(server.make(), { connect: () => reached.promise, close: () => (closed = true) });
      },
    );
    const connecting = connection.connect({ ...SIGN_IN, port: 143 }, 30);
    await settle();
    await connection.wipe();
    reached.resolve();
    assert.equal((await connecting).ok, false);
    await settle();
    assert.equal(closed, true);
    assert.deepEqual(store.contacts(), []);
    assert.deepEqual(made, [{ secure: false, doSTARTTLS: true }]);
  });

  it("answers a login the server refused as refused, in its words", async () => {
    const store = storeIn(tempDir("contacts-mail"));
    assert.deepEqual(await readOnce(store, fakeServer([INBOX], [], true)), { ok: false, refused: true, error: "Invalid credentials" });
  });

  it("fetches an attachment once, to a file of its own", async () => {
    const store = storeIn(tempDir("contacts-mail"));
    const server = fakeServer([INBOX], [{ folder: "INBOX", uid: 1, from: "mira@acme.example", at: recent(1), attachment: "%PDF" }]);
    const connection = mailConnection(
      () => store,
      () => undefined,
      (what, error) => assert.fail(`${what}: ${String(error)}`),
      server.make,
    );
    await connection.connect(SIGN_IN, 30);
    await eventuallyRead(store);
    const [mira] = store.contacts();
    const [shown] = store.messages(mira.id, undefined, 10).messages;
    assert.deepEqual(shown.channel === "mail" && shown.attachments, [{ part: "2", fileName: "offer.pdf", mimetype: "application/pdf" }]);
    const kept = store.message(mira.id, shown.id);
    assert.ok(kept?.message.channel === "mail");
    const fetched = await connection.fetchAttachment(kept.addressId, kept.message, "2");
    assert.equal(path.basename(fetched.path), "offer.pdf");
    assert.equal(fs.readFileSync(fetched.path, "utf8"), "%PDF");
    await connection.fetchAttachment(kept.addressId, kept.message, "2");
    assert.equal(server.log.filter((entry) => entry.endsWith(" 2")).length, 1, "fetched once");
    await connection.disconnect();
  });

  /** Signed in to the faked servers, Mira's one mail read; `failed`: what went wrong beside a call. */
  const signedIn = async (folders: { path: string; specialUse?: string }[], smtp: ReturnType<typeof fakeSmtp>) => {
    const store = storeIn(tempDir("contacts-mail"));
    const mails: ServerMail[] = [
      {
        folder: folders[0].path,
        uid: 1,
        from: "mira@acme.example",
        at: recent(1),
        subject: "Login fails",
        headers: "References: <first@acme.example>\r\n",
      },
    ];
    const server = fakeServer(folders, mails);
    const events: string[] = [];
    const failed: string[] = [];
    const connection = mailConnection(
      () => store,
      (event) => events.push(event.type),
      (what) => failed.push(what),
      () => server.make(),
      smtp.make,
    );
    await connection.connect(SIGN_IN, 30);
    await eventuallyRead(store);
    await settle();
    const [mira] = store.contacts();
    const answers = store.message(mira.id, store.messages(mira.id, undefined, 10).messages[0].id)?.message;
    assert.ok(answers?.channel === "mail");
    server.log.length = 0;
    return { store, server, mails, events, failed, connection, mira, answers };
  };

  it("sends a mail to the address alone, encrypted, and shows its copy from the sent mail", async () => {
    const smtp = fakeSmtp();
    const { store, server, connection, mira } = await signedIn([INBOX, SENT], smtp);
    await connection.send({
      to: "mira@acme.example",
      subject: "The offer",
      text: "Here it is.",
      files: [outgoingFile("offer.pdf", "application/pdf", "%PDF")],
    });
    assert.deepEqual(
      smtp.made.map(({ host, port, secure, requireTLS, auth }) => ({ host, port, secure, requireTLS, auth })),
      [{ host: "smtp.example.com", port: 465, secure: true, requireTLS: true, auth: { user: ME, pass: "app-pass" } }],
    );
    const [{ to, raw }] = smtp.sent;
    assert.deepEqual(to, ["mira@acme.example"]);
    assert.match(raw, /^From: me@example\.com$/m);
    assert.match(raw, /^Subject: The offer$/m);
    assert.match(raw, /filename=offer\.pdf/);
    assert.ok(raw.includes(Buffer.from("%PDF").toString("base64")));
    assert.doesNotMatch(raw, /^(In-Reply-To|References):/m);
    await settle();
    assert.ok(server.log.includes("append Sent \\Seen"));
    const shown = store.messages(mira.id, undefined, 10).messages.at(-1);
    assert.deepEqual([shown?.fromMe, shown?.channel === "mail" && shown.subject], [true, "The offer"]);
    assert.ok(!server.log.some((entry) => entry.startsWith("select")), "no folder opened to write");
    await connection.disconnect();
  });

  it("answers a mail in its thread, under the subject the user gave it", async () => {
    const smtp = fakeSmtp();
    const { connection, answers } = await signedIn([INBOX, SENT], smtp);
    await connection.send({ to: "mira@acme.example", subject: "Re: Login fixed", text: "Fixed.", files: [], answers });
    const [{ raw }] = smtp.sent;
    assert.match(raw, /^Subject: Re: Login fixed$/m);
    assert.match(raw, /^In-Reply-To: <INBOX-1@mail\.example>$/m);
    assert.match(raw, /^References: <first@acme\.example>\s+<INBOX-1@mail\.example>$/m);
    await connection.disconnect();
  });

  it("writes no copy where the server keeps what it sends, and tells where one could not be written", async () => {
    const gmail = await signedIn([{ path: "[Gmail]/All Mail", specialUse: "\\All" }], fakeSmtp());
    await gmail.connection.send({ to: "mira@acme.example", subject: "", text: "Hi", files: [] });
    await settle();
    assert.ok(!gmail.server.log.some((entry) => entry.startsWith("append")));
    await gmail.connection.disconnect();

    const smtp = fakeSmtp();
    const keeping = await signedIn([INBOX, SENT], {
      ...smtp,
      make: (options) => {
        const transport = smtp.make(options);
        return Object.assign(transport, {
          sendMail: async ({ raw }: { raw: Buffer }) => {
            const messageId = /^Message-ID: (.*)$/m.exec(raw.toString())?.[1].trim();
            keeping.mails.push({ folder: "Sent", uid: 1, from: ME, to: ["mira@acme.example"], at: new Date(), messageId });
          },
        });
      },
    });
    await keeping.connection.send({ to: "mira@acme.example", subject: "", text: "Hi", files: [] });
    await settle();
    assert.ok(!keeping.server.log.some((entry) => entry.startsWith("append")));
    assert.deepEqual(keeping.events, []);
    await keeping.connection.disconnect();

    const refusing = await signedIn([INBOX, SENT], fakeSmtp());
    const make = refusing.server.make;
    refusing.server.make = () => Object.assign(make(), { append: () => Promise.reject(new Error("over quota")) });
    await refusing.connection.connect(SIGN_IN, 30);
    await refusing.connection.send({ to: "mira@acme.example", subject: "", text: "Hi", files: [] });
    await settle();
    assert.deepEqual(refusing.events, ["copyFailed"]);
    assert.deepEqual(refusing.failed, ["could not save a sent mail to the sent mail"]);
    await refusing.connection.disconnect();
  });

  it("refuses a mail the server did not take, or while not connected, writing no copy", async () => {
    const { server, connection } = await signedIn([INBOX, SENT], fakeSmtp("Message rejected"));
    const mail = { to: "mira@acme.example", subject: "", text: "Hi", files: [] };
    await assert.rejects(connection.send(mail), { message: "Message rejected" });
    await assert.rejects(connection.checkSending(SIGN_IN), { message: "The SMTP server did not take the sign-in: Message rejected" });
    await settle();
    assert.ok(!server.log.some((entry) => entry.startsWith("append")));
    await connection.disconnect();
    await assert.rejects(connection.send(mail), { message: "The mail account is not connected" });
  });

  it("closes a connection whose server never answers its logout, without waiting for it", async (context) => {
    const store = storeIn(tempDir("contacts-mail"));
    const server = fakeServer([INBOX], []);
    let closed = false;
    const connection = mailConnection(
      () => store,
      () => undefined,
      (what, error) => assert.fail(`${what}: ${String(error)}`),
      () =>
        Object.assign(server.make(), {
          logout: () => new Promise<void>(() => undefined),
          close: () => {
            closed = true;
          },
        }),
    );
    await connection.connect(SIGN_IN, 30);
    context.mock.timers.enable({ apis: ["setTimeout"] });
    const disconnected = connection.disconnect();
    context.mock.timers.tick(2000);
    await disconnected;
    assert.equal(closed, true);
  });
});

describe("whatsappConnection", () => {
  it("lets go of a socket whose close WhatsApp never answers, without waiting for it", async (context) => {
    const store = storeIn(tempDir("contacts-store"));
    const authDir = tempDir("contacts-auth");
    let ended = false;
    const socket = {
      ev: { process: () => () => undefined },
      end: () => {
        ended = true;
        return new Promise<void>(() => undefined);
      },
    };
    const connection = whatsappConnection(
      () => store,
      () => authDir,
      () => undefined,
      (what, error) => assert.fail(`${what}: ${String(error)}`),
      (() => socket) as unknown as Parameters<typeof whatsappConnection>[4],
    );
    await connection.connect();
    context.mock.timers.enable({ apis: ["setTimeout"] });
    const disconnected = connection.disconnect();
    context.mock.timers.tick(2000);
    await disconnected;
    assert.equal(ended, true);
  });

  /** A connection to a faked socket, open: WhatsApp answers each message sent with `ack`'s attributes,
   *  or never, and knows the numbers `known`. */
  const connected = async (ack: Record<string, string> | undefined, known = [PN]) => {
    const store = storeIn(tempDir("contacts-store"));
    const sent: AnyMessageContent[] = [];
    let handle: ((events: Partial<BaileysEventMap>) => Promise<void>) | undefined;
    const ws = new EventEmitter();
    const socket = {
      ev: {
        process: (handler: typeof handle) => {
          handle = handler;
          return () => undefined;
        },
      },
      ws,
      user: { id: "491700000000@s.whatsapp.net", name: "Me" },
      onWhatsApp: async (jid: string) => (known.includes(jid) ? [{ jid, exists: true }] : []),
      sendMessage: async (jid: string, content: AnyMessageContent, { messageId }: { messageId: string }) => {
        sent.push(content);
        if (ack) {
          setImmediate(() => {
            ws.emit("CB:ack,class:message", { tag: "ack", attrs: { id: "another", error: "500" } });
            ws.emit("CB:ack,class:message", { tag: "ack", attrs: { id: messageId, ...ack } });
          });
        }
        return sentMessage(jid, content, messageId);
      },
      end: async () => undefined,
    };
    const connection = whatsappConnection(
      () => store,
      () => tempDir("contacts-auth"),
      () => undefined,
      (what, error) => assert.fail(`${what}: ${String(error)}`),
      (() => socket) as unknown as Parameters<typeof whatsappConnection>[4],
    );
    await connection.connect();
    await handle?.({ "connection.update": { connection: "open" } });
    const address = store.ensureWhatsApp(PN, undefined, PHONE);
    const texts = (): string[] => store.messages(store.ownerOf(address), undefined, 10).messages.map((message) => message.text);
    return { store, connection, address, sent, texts, ws, handle };
  };

  it("sends a message, kept once WhatsApp took it", async () => {
    const { store, connection, address, sent, texts, ws } = await connected({});
    await connection.send(address, "On it", undefined);
    assert.deepEqual(sent, [{ text: "On it", linkPreview: null }]);
    assert.deepEqual(texts(), ["On it"]);
    assert.equal(store.contact(store.ownerOf(address)).last?.fromMe, true);
    assert.equal(ws.listenerCount("CB:ack,class:message"), 0);
    await connection.disconnect();
  });

  it("keeps none WhatsApp refused, or never confirmed", async (context) => {
    const refused = await connected({ error: "463" });
    await assert.rejects(refused.connection.send(refused.address, "Hi", undefined), {
      message: "WhatsApp refused the message (error 463)",
    });
    assert.deepEqual(refused.texts(), []);
    await refused.connection.disconnect();

    const silent = await connected(undefined);
    context.mock.timers.enable({ apis: ["setTimeout"] });
    const sending = assert.rejects(silent.connection.send(silent.address, "Hi", undefined), /^Error: WhatsApp did not confirm the message/);
    await settle();
    context.mock.timers.tick(20_000);
    await sending;
    assert.deepEqual(silent.texts(), []);
    context.mock.timers.reset();
    await silent.connection.disconnect();
  });

  it("sends nothing to a number not on WhatsApp, or while not connected", async () => {
    const { connection, address, sent } = await connected({}, []);
    await assert.rejects(connection.send(address, "Hi", undefined), { message: "The number is not on WhatsApp" });
    await connection.disconnect();
    await assert.rejects(connection.send(address, "Hi", undefined), { message: "WhatsApp is not connected" });
    assert.deepEqual(sent, []);
  });

  it("sends a reaction, kept once WhatsApp took it, and takes the contact's", async () => {
    const { store, connection, address, sent, handle } = await connected({});
    store.addMessages(address, [chat("a", 1)]);
    const reactions = () => {
      const message = store.message(store.ownerOf(address), `${address}:a`)?.message;
      return message?.channel === "whatsapp" ? message.reactions : undefined;
    };
    await connection.react(address, chat("a", 1), "👍");
    const key = { remoteJid: PN, id: "a", fromMe: false };
    assert.partialDeepStrictEqual(sent, [{ react: { text: "👍", key } }]);
    assert.deepEqual(reactions(), { own: "👍" });
    await handle?.({ "messages.reaction": [{ key, reaction: { key: { ...key, id: "R1" }, text: "🙏" } }] });
    assert.deepEqual(reactions(), { own: "👍", contact: "🙏" });
    await connection.react(address, chat("a", 1), "");
    assert.deepEqual(reactions(), { contact: "🙏" });
    await connection.disconnect();
    await assert.rejects(connection.react(address, chat("a", 1), "👍"), { message: "WhatsApp is not connected" });

    const refused = await connected({ error: "463" });
    refused.store.addMessages(refused.address, [chat("a", 1)]);
    await assert.rejects(refused.connection.react(refused.address, chat("a", 1), "👍"), {
      message: "WhatsApp refused the reaction (error 463)",
    });
    assert.ok(!("reactions" in (refused.store.message(refused.store.ownerOf(refused.address), `${refused.address}:a`)?.message ?? {})));
    await refused.connection.disconnect();
  });

  it("fetches the recent media of a project's contact unasked, but no video, nothing large, old or of anyone else", async () => {
    const store = storeIn(tempDir("contacts-store"));
    const address = store.ensureWhatsApp(PN, undefined, PHONE);
    const other = store.ensureWhatsApp("491700000001@s.whatsapp.net", undefined, "491700000001");
    const contact = store.ownerOf(address);
    const image = (id: string, fields: Partial<StoredWhatsAppMessage> = {}): StoredWhatsAppMessage =>
      chat(id, 0, {
        at: Date.now() - MINUTE_MS,
        media: { kind: "image", mimetype: "image/jpeg", size: 10 },
        source: JSON.stringify({ key: { id } }),
        ...fields,
      });
    store.addMessages(address, [
      image("new"),
      image("expired"),
      image("video", { media: { kind: "video", mimetype: "video/mp4", size: 10 } }),
      image("large", { media: { kind: "image", mimetype: "image/jpeg", size: 21 * 1024 * 1024 } }),
      image("old", { at: Date.now() - 31 * DAY_MS }),
    ]);
    store.addMessages(other, [image("private")]);
    const asked: string[] = [];
    let handle: ((events: Partial<BaileysEventMap>) => Promise<void>) | undefined;
    const socket = {
      ev: {
        process: (handler: typeof handle) => {
          handle = handler;
          return () => undefined;
        },
      },
      user: { id: "491700000000@s.whatsapp.net", name: "Me" },
      end: async () => undefined,
    };
    const connection = whatsappConnection(
      () => store,
      () => tempDir("contacts-auth"),
      () => undefined,
      (what, error) => assert.fail(`${what}: ${String(error)}`),
      (() => socket) as unknown as Parameters<typeof whatsappConnection>[4],
      (async ({ key }: WAMessage) => {
        asked.push(key.id ?? "");
        if (key.id === "expired") {
          throw Object.assign(new Error("Forbidden"), { output: { statusCode: 403 } });
        }
        if (key.id === "deleted") {
          store.changeMessage(address, "deleted", { deleted: true });
        }
        return Buffer.from("picture");
      }) as unknown as Parameters<typeof whatsappConnection>[5],
    );
    const files = (): string[] => (fs.existsSync(store.mediaDir(address)) ? fs.readdirSync(store.mediaDir(address)) : []);
    const eventually = async (done: () => boolean): Promise<void> => {
      for (let tries = 0; tries < 200 && !done(); tries++) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      await settle();
    };
    await connection.connect();
    await handle?.({ "connection.update": { connection: "open" } });
    await settle();
    assert.equal(asked.length, 0);

    store.update(contact, { projects: ["p"] });
    connection.fetchMediaSoon();
    await eventually(() => asked.length === 2 && files().includes("new.jpg"));
    assert.deepEqual([...asked].sort(), ["expired", "new"]);
    assert.deepEqual(files(), ["new.jpg"]);

    store.addMessages(address, [image("deleted")]);
    connection.fetchMediaSoon();
    await eventually(() => asked.includes("deleted"));
    assert.deepEqual([...asked].sort(), ["deleted", "expired", "new"]);
    assert.deepEqual(files(), ["new.jpg"]);

    const kept = store.message(contact, `${address}:new`)?.message;
    assert.equal(kept?.channel, "whatsapp");
    assert.equal((await connection.fetchMedia(address, kept)).size, 7);
    assert.equal(asked.length, 3);
    await connection.disconnect();
  });

  it("refuses a message's media kept as gone, without asking WhatsApp or the phone", async () => {
    const store = storeIn(tempDir("contacts-store"));
    const address = store.ensureWhatsApp(PN, undefined, PHONE);
    store.addMessages(address, [chat("a", 1, { media: { kind: "image" }, source: "{}" })]);
    store.setMediaGone(address, "a");
    const connection = whatsappConnection(
      () => store,
      () => tempDir("contacts-auth"),
      () => undefined,
      (what, error) => assert.fail(`${what}: ${String(error)}`),
    );
    const kept = store.message(store.ownerOf(address), `${address}:a`)?.message;
    assert.equal(kept?.channel, "whatsapp");
    await assert.rejects(connection.fetchMedia(address, kept), {
      message: "WhatsApp's copy has expired and your phone no longer has it",
    });
  });
});

describe("contactsModule", () => {
  it("creates a contact, refused at the field whose address another has, a number by the LID WhatsApp names", async () => {
    let handle: ((events: Partial<BaileysEventMap>) => Promise<void>) | undefined;
    const socket = {
      ev: {
        process: (handler: typeof handle) => {
          handle = handler;
          return () => undefined;
        },
      },
      user: { id: "491700000000@s.whatsapp.net", name: "Me" },
      signalRepository: { lidMapping: { getLIDForPN: async (jid: string) => (jid === PN ? LID : null) } },
      end: async () => undefined,
    };
    const module = contactsModule(() => undefined, (() => socket) as unknown as Parameters<typeof contactsModule>[1]);
    module.open(tempDir("contacts"));
    await module.whatsappConnect();
    await handle?.({ "connection.update": { connection: "open" } });
    // Mira wrote from her LID alone: WhatsApp named no number beside it.
    await handle?.({ "messages.upsert": { messages: [waMessage(LID, { conversation: "Hi" }, { pushName: "Mira K." })], type: "notify" } });
    assert.deepEqual(await module.createContact({ name: "", email: "", phone: PHONE, projects: [] }), {
      ok: false,
      field: "phone",
      error: "Mira K. has this number already.",
    });
    const ole = await module.createContact({ name: "Ole", email: "ole@shop.example", phone: "491700000001", projects: ["p1"] });
    assert.equal(ole.ok, true);
    assert.deepEqual(await module.createContact({ name: "", email: "OLE@shop.example", phone: "", projects: [] }), {
      ok: false,
      field: "email",
      error: "Ole has this address already.",
    });
    assert.deepEqual(
      module.contacts().map((contact) => [contact.name, contact.projects, contact.addresses.map(addressWords)]),
      [
        ["", [], [`Hidden number`]],
        ["Ole", ["p1"], ["ole@shop.example", "+491700000001"]],
      ],
    );
    await module.disconnect();
  });

  it("edits a contact with the addresses typed, refused at the one a contact has already with nothing changed", async () => {
    const module = contactsModule(() => undefined);
    module.open(tempDir("contacts"));
    const mira = await module.createContact({ name: "Mira", email: "mira@acme.example", phone: "", projects: [] });
    const ole = await module.createContact({ name: "Ole", email: "ole@shop.example", phone: "", projects: [] });
    assert.ok(mira.ok && ole.ok);
    const phone = { channel: "whatsapp" as const, text: PHONE };
    const kept = { name: "Ole", company: "Shop", notes: "" };
    assert.deepEqual(
      await module.saveContactEdit(ole.contactId, { ...kept, addresses: [phone, { channel: "mail", text: "Mira@acme.example" }] }),
      { ok: false, address: 1, error: "Mira has this address already." },
    );
    assert.deepEqual([module.contact(ole.contactId)?.company, module.contact(ole.contactId)?.addresses.length], ["", 1]);
    assert.deepEqual(await module.saveContactEdit(ole.contactId, { ...kept, addresses: [phone] }), { ok: true });
    const edited = module.contact(ole.contactId);
    assert.deepEqual([edited?.company, edited?.addresses.map(addressWords)], ["Shop", ["ole@shop.example", `+${PHONE}`]]);
    await module.disconnect();
  });
});

describe("contactsModule's notes", () => {
  it("keeps a note with its files among the messages, open until done, and deletes both", async () => {
    const dir = tempDir("contacts");
    const module = contactsModule(() => undefined);
    module.open(dir);
    const created = await module.createContact({ name: "Ole", email: "ole@shop.example", phone: "", projects: [] });
    assert.ok(created.ok);
    const id = created.contactId;
    await assert.rejects(module.addNote(id, { text: " ", files: [] }), { message: "The note is empty" });
    const noteId = await module.addNote(id, { text: " Wants a refund ", files: [outgoingFile("plan.pdf", "application/pdf", "%PDF")] });
    const [note] = module.messages(id, undefined, 10).messages;
    assert.deepEqual([note.id, note.channel, note.text], [noteId, "note", "Wants a refund"]);
    const attachments = [{ part: "1", fileName: "plan.pdf", mimetype: "application/pdf", size: 4 }];
    assert.deepEqual(note.channel === "note" && note.attachments, attachments);
    assert.deepEqual(module.messages(id, undefined, 10, "mail").messages, [], "of no channel");
    // The contact's row stays the messages' alone but for the note not done.
    assert.deepEqual([module.contact(id)?.last, module.contact(id)?.unread, module.contact(id)?.openNotes], [undefined, false, 1]);

    const file = await module.fetchMedia(id, noteId, "1");
    assert.equal(fs.readFileSync(file.path, "utf8"), "%PDF");
    assert.equal(path.basename(file.path), "plan.pdf");
    assert.deepEqual(await module.agentFiles(id, noteId), [file.path]);
    assert.equal(module.agentMessage(id, noteId).channel, "note");

    module.setDone(id, noteId, true);
    assert.equal(module.contact(id)?.openNotes, undefined);
    module.editNote(id, noteId, "");
    assert.equal(module.messages(id, undefined, 10).messages[0].text, "", "its file is left of it");
    module.deleteNote(id, noteId);
    assert.deepEqual(module.messages(id, undefined, 10).messages, []);
    assert.equal(fs.existsSync(file.path), false);
    assert.throws(() => module.editNote(id, noteId, "x"), { message: "The note is no longer kept" });
    await module.disconnect();
  });

  it("moves them with a merge, leaves them at a detach and keeps their contact from being pruned, across a restart", () => {
    const dir = tempDir("contacts-store");
    const store = storeIn(dir);
    const note = (id: string, at: number) => ({ channel: "note" as const, id, at, fromMe: true as const, text: id, attachments: [] });
    const mira = store.ownerOf(store.ensureMail("mira@acme.example", ""));
    assert.equal(store.prune(30, Date.now()), 1);
    const address = store.ensureMail("mira@acme.example", "");
    const from = store.ownerOf(address);
    assert.notEqual(from, mira);
    const into = store.ownerOf(store.ensureWhatsApp(PN, undefined, PHONE));
    store.addNote(from, note("note:b", 2));
    assert.equal(store.prune(30, Date.now()), 0);
    store.addNote(into, note("note:a", 1));
    store.setDone(into, "note:a", true);
    store.merge(from, into);
    store.detach(into, address);
    store.flush();
    const again = storeIn(dir);
    assert.deepEqual(
      again.messages(into, undefined, 10).messages.map((message) => [message.id, message.done]),
      [
        ["note:a", true],
        ["note:b", undefined],
      ],
    );
    assert.equal(again.contact(into).openNotes, 1);
    assert.equal(again.contact(again.ownerOf(address)).openNotes, undefined);
  });
});

describe("contactsModule's send", () => {
  it("sends only to an address the contact has", async () => {
    const module = contactsModule(() => undefined);
    module.open(tempDir("contacts"));
    const created = await module.createContact({ name: "Ole", email: "ole@shop.example", phone: "", projects: [] });
    assert.ok(created.ok);
    const [address] = module.contacts()[0].addresses;
    const text = "Hi";
    const mail = { channel: "mail" as const, text, files: [], subject: "" };
    const gone = { message: "The contact no longer has this address" };
    await assert.rejects(module.send(created.contactId, { ...mail, addressId: address.id + 1 }), gone);
    await assert.rejects(module.send(created.contactId, { channel: "whatsapp", text, addressId: address.id }), gone);
    await assert.rejects(module.send(created.contactId, { ...mail, addressId: address.id }), {
      message: "The mail account is not connected",
    });
    await module.disconnect();
  });
});

/** Waits until the store keeps a mail, as a read under way takes its first. */
async function eventuallyRead(store: ContactStore): Promise<void> {
  for (let tries = 0; tries < 200 && !store.contacts().some((contact) => contact.last); tries++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/** The contacts process faked: the calls made of it, and the events it posts. */
interface FakeHost {
  emit: (event: HostEvent) => void;
  calls: string[];
  mailResult: MailConnectResult;
  /** What the SMTP server refuses the login with. */
  smtpRefusal?: string;
  /** What the store keeps of a profile picture, and what WhatsApp answers when asked for one. */
  picture: PictureLookup;
  pictureAsked: PictureAsked;
}

/** In memory. */
function accountsWith(stored?: { account: MailAccount; password: string }): Pick<MailAccountStore, "get" | "password" | "set" | "remove"> {
  let kept = stored;
  return {
    get: () => kept?.account,
    password: async () => kept?.password,
    set: async (account, password) => {
      kept = { account, password };
    },
    remove: () => {
      kept = undefined;
    },
  };
}

/** In a fresh folder, their process served by `FakeHost` in this process. */
function contactsWith(
  accounts = accountsWith(),
  newSenderDays = () => 30,
  fetchImage: (url: string) => Promise<Response | undefined> = () => Promise.resolve(undefined),
) {
  const host: FakeHost = {
    emit: () => undefined,
    calls: [],
    mailResult: { ok: true, folders: ["INBOX"] },
    picture: { unknown: true },
    pictureAsked: { offline: true },
  };
  const answers: Record<string, () => unknown> = {
    mailConnect: () => host.mailResult,
    mailCheckSending: () => {
      if (host.smtpRefusal !== undefined) {
        throw new Error(host.smtpRefusal);
      }
    },
    whatsappPicture: () => host.picture,
    whatsappPictureUrl: () => host.pictureAsked,
  };
  forkUtilitiesInProcess({
    "contacts-host.js": (emit: (event: unknown) => void) => {
      host.emit = emit;
      const call =
        (name: string) =>
        (...args: unknown[]) => {
          // The folder `open` names differs per test; a sign-in by its password alone, a picture by its
          // size, the rest are numbers and words.
          const shown =
            name === "open"
              ? []
              : args.map((arg) =>
                  arg instanceof Uint8Array
                    ? `${arg.length}B`
                    : typeof arg === "object"
                      ? (arg as { password: string }).password
                      : String(arg as number),
                );
          host.calls.push([name, ...shown].join(" "));
          return answers[name]?.();
        };
      return Object.fromEntries(
        [
          "open",
          "whatsappConnect",
          "whatsappLogout",
          "whatsappWipe",
          "mailConnect",
          "mailCheckSending",
          "mailWipe",
          "mailSetNewSenderDays",
          "whatsappPicture",
          "whatsappPictureUrl",
          "whatsappSavePicture",
          "disconnect",
        ].map((name) => [name, call(name)]),
      );
    },
  });
  const whatsappStates: string[] = [];
  const mailStates: MailStatus[] = [];
  const notices: string[] = [];
  const contacts = new Contacts(
    tempDir("contacts"),
    accounts,
    newSenderDays,
    {
      changed: () => undefined,
      whatsappStatus: (status: WhatsAppStatus) =>
        whatsappStates.push(status.state === "linked" ? `linked${status.connected ? "" : " (offline)"}` : status.state),
      mailStatus: (status) => mailStates.push(status),
      notice: (_severity, message) => notices.push(message),
    },
    fetchImage,
  );
  return { contacts, whatsapp: contacts.whatsapp, mail: contacts.mail, host, whatsappStates, mailStates, notices, accounts };
}

/** Lets the calls and answers in flight settle. */
async function settle(): Promise<void> {
  for (let round = 0; round < 10; round++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

const ACCOUNT = { phone: PHONE, name: "Me", device: "TET" };

function whatsappEvent(event: Extract<HostEvent, { type: "whatsapp" }>["event"]): HostEvent {
  return { type: "whatsapp", event };
}

describe("WhatsApp", () => {
  it("links through a code, then loads the chats the phone hands over", async () => {
    const { contacts, whatsapp, host, whatsappStates } = contactsWith();
    assert.deepEqual(await whatsapp.link(), { ok: true });
    host.emit(whatsappEvent({ type: "qr", qr: "code" }));
    assert.deepEqual(whatsapp.status(), { state: "linking", qr: "code" });
    // The phone scanned the code: the connection restarts once, then opens as a new login.
    host.emit(whatsappEvent({ type: "close", reason: "restartRequired" }));
    host.emit(whatsappEvent({ type: "open", account: ACCOUNT, newLogin: true }));
    host.emit(whatsappEvent({ type: "synced" }));
    assert.deepEqual(whatsappStates, ["linking", "linking", "syncing", "linked"]);
    await settle();
    assert.deepEqual(host.calls, ["open", "whatsappWipe", "whatsappConnect", "whatsappConnect"]);
    await contacts.stop();
  });

  it("tells a code expired when the phone scanned none in time", async () => {
    const { contacts, whatsapp, host } = contactsWith();
    await whatsapp.link();
    host.emit(whatsappEvent({ type: "close", reason: "lost" }));
    assert.deepEqual(whatsapp.status(), { state: "linking", expired: true });
    await contacts.stop();
  });

  it("connects again after a lost connection, waiting longer each time", async (context) => {
    context.mock.timers.enable({ apis: ["setTimeout"] });
    const { contacts, whatsapp, host } = contactsWith();
    await whatsapp.link();
    host.emit(whatsappEvent({ type: "open", account: ACCOUNT, newLogin: false }));
    host.emit(whatsappEvent({ type: "close", reason: "lost" }));
    assert.deepEqual(whatsapp.status(), { state: "linked", account: ACCOUNT, connected: false });
    const connects = (): number => host.calls.filter((call) => call === "whatsappConnect").length;
    assert.equal(connects(), 1);
    context.mock.timers.tick(1000);
    await settle();
    assert.equal(connects(), 2);
    host.emit(whatsappEvent({ type: "close", reason: "lost" }));
    context.mock.timers.tick(1000);
    await settle();
    assert.equal(connects(), 2);
    context.mock.timers.tick(1000);
    await settle();
    assert.equal(connects(), 3);
    await contacts.stop();
  });

  it("forgets the link the phone took back, and tells so", async () => {
    const { contacts, whatsapp, host, notices } = contactsWith();
    await whatsapp.link();
    host.emit(whatsappEvent({ type: "open", account: ACCOUNT, newLogin: false }));
    host.emit(whatsappEvent({ type: "close", reason: "loggedOut" }));
    await settle();
    assert.deepEqual(whatsapp.status(), { state: "unlinked" });
    assert.equal(host.calls.filter((call) => call === "whatsappWipe").length, 2);
    assert.deepEqual(notices, ["WhatsApp was unlinked on the phone"]);
    await contacts.stop();
  });

  it("stays off when another client took its place", async (context) => {
    context.mock.timers.enable({ apis: ["setTimeout"] });
    const { contacts, whatsapp, host, notices } = contactsWith();
    await whatsapp.link();
    host.emit(whatsappEvent({ type: "open", account: ACCOUNT, newLogin: false }));
    host.emit(whatsappEvent({ type: "close", reason: "replaced" }));
    context.mock.timers.tick(MINUTE_MS * 10);
    await settle();
    assert.deepEqual(whatsapp.status(), { state: "linked", account: ACCOUNT, connected: false });
    assert.equal(host.calls.filter((call) => call === "whatsappConnect").length, 1);
    assert.equal(notices.length, 1);
    await contacts.stop();
  });

  it("unlinks: logged out on the phone, the keys and chats deleted", async () => {
    const { contacts, whatsapp, host } = contactsWith();
    await whatsapp.link();
    host.emit(whatsappEvent({ type: "open", account: ACCOUNT, newLogin: false }));
    assert.deepEqual(await whatsapp.unlink(), { ok: true });
    assert.deepEqual(whatsapp.status(), { state: "unlinked" });
    assert.deepEqual(host.calls.slice(-2), ["whatsappLogout", "whatsappWipe"]);
    await contacts.stop();
  });
});

describe("WhatsApp unlinked while offline", () => {
  it("asks for no code of its own", async (context) => {
    context.mock.timers.enable({ apis: ["setTimeout"] });
    const { contacts, whatsapp, host } = contactsWith();
    await whatsapp.link();
    host.emit(whatsappEvent({ type: "open", account: ACCOUNT, newLogin: false }));
    host.emit(whatsappEvent({ type: "close", reason: "lost" }));
    assert.deepEqual(await whatsapp.unlink(), { ok: true });
    context.mock.timers.tick(MINUTE_MS);
    await settle();
    assert.equal(host.calls.filter((call) => call === "whatsappConnect").length, 1);
    await contacts.stop();
  });
});

describe("Mail", () => {
  it("signs in once the server took the login, keeping the account and its password", async () => {
    const accounts = accountsWith();
    const { contacts, mail, host } = contactsWith(accounts);
    assert.deepEqual(await mail.signIn({ ...MAIL_ACCOUNT, email: ` ${ME} `, password: "app-pass" }), { ok: true });
    assert.deepEqual(accounts.get(), MAIL_ACCOUNT);
    assert.equal(await accounts.password(), "app-pass");
    assert.deepEqual(mail.status(), { state: "signedIn", account: MAIL_ACCOUNT, connected: true, folders: ["INBOX"] });
    assert.deepEqual(host.calls, ["open", "mailCheckSending app-pass", "mailConnect app-pass 30"]);
    await contacts.stop();
  });

  it("answers a refused login in the server's words, keeping nothing", async () => {
    const accounts = accountsWith();
    const { contacts, mail, host } = contactsWith(accounts);
    host.mailResult = { ok: false, refused: true, error: "Invalid credentials" };
    assert.deepEqual(await mail.signIn({ ...MAIL_ACCOUNT, password: "wrong" }), { ok: false, error: "Invalid credentials" });
    assert.equal(accounts.get(), undefined);
    assert.deepEqual(mail.status(), { state: "signedOut" });
    await contacts.stop();
  });

  it("reads nothing of an account the SMTP server refused", async () => {
    const accounts = accountsWith();
    const { contacts, mail, host } = contactsWith(accounts);
    host.smtpRefusal = "535 refused";
    assert.deepEqual(await mail.signIn({ ...MAIL_ACCOUNT, password: "wrong" }), { ok: false, error: "535 refused" });
    assert.equal(accounts.get(), undefined);
    assert.deepEqual(host.calls, ["open", "mailCheckSending wrong"]);
    await contacts.stop();
  });

  it("tells of a sent mail without a copy in the sent mail", async () => {
    const { contacts, host, notices } = contactsWith(accountsWith({ account: MAIL_ACCOUNT, password: "app-pass" }));
    contacts.start();
    await settle();
    host.emit({ type: "mail", event: { type: "copyFailed" } });
    assert.deepEqual(notices, ["The email was sent, but could not be saved to the sent mail"]);
    await contacts.stop();
  });

  it("refuses an incomplete sign-in before asking the server", async () => {
    const { contacts, mail, host } = contactsWith();
    assert.deepEqual(await mail.signIn({ ...MAIL_ACCOUNT, email: "me", password: "app-pass" }), {
      ok: false,
      error: "Enter the email address.",
    });
    assert.deepEqual(await mail.signIn({ ...MAIL_ACCOUNT, port: 0, password: "app-pass" }), {
      ok: false,
      error: "Enter a port between 1 and 65535.",
    });
    assert.deepEqual(await mail.signIn({ ...MAIL_ACCOUNT, smtpHost: " ", password: "app-pass" }), {
      ok: false,
      error: "Enter the SMTP server.",
    });
    assert.deepEqual(host.calls, []);
    await contacts.stop();
  });

  it("stops at a password the server refuses later, saying so once", async (context) => {
    context.mock.timers.enable({ apis: ["setTimeout"] });
    const { contacts, mail, host, notices } = contactsWith(accountsWith({ account: MAIL_ACCOUNT, password: "old" }));
    host.mailResult = { ok: false, refused: true, error: "Invalid credentials" };
    contacts.start();
    await settle();
    assert.deepEqual(mail.status(), { state: "signedIn", account: MAIL_ACCOUNT, connected: false, folders: [], refused: true });
    assert.deepEqual(notices, ["The mail server refused the password; sign in again"]);
    context.mock.timers.tick(MINUTE_MS * 10);
    await settle();
    assert.equal(host.calls.filter((call) => call.startsWith("mailConnect")).length, 1);
    await contacts.stop();
  });

  it("connects again after a lost connection, telling once it failed five times in a row", async (context) => {
    context.mock.timers.enable({ apis: ["setTimeout"] });
    const { contacts, mail, host, notices } = contactsWith(accountsWith({ account: MAIL_ACCOUNT, password: "app-pass" }));
    contacts.start();
    await settle();
    assert.deepEqual(mail.status(), { state: "signedIn", account: MAIL_ACCOUNT, connected: true, folders: ["INBOX"] });
    host.mailResult = { ok: false, refused: false, error: "timed out" };
    host.emit({ type: "mail", event: { type: "close" } });
    assert.deepEqual(mail.status(), { state: "signedIn", account: MAIL_ACCOUNT, connected: false, folders: ["INBOX"] });
    for (const wait of [1000, 2000, 4000]) {
      context.mock.timers.tick(wait);
      await settle();
      assert.deepEqual(notices, []);
    }
    context.mock.timers.tick(8000);
    await settle();
    assert.equal(host.calls.filter((call) => call.startsWith("mailConnect")).length, 5);
    assert.deepEqual(notices, ["Email cannot connect; TET keeps trying"]);
    host.mailResult = { ok: true, folders: ["INBOX"] };
    context.mock.timers.tick(16000);
    await settle();
    assert.deepEqual(mail.status(), { state: "signedIn", account: MAIL_ACCOUNT, connected: true, folders: ["INBOX"] });
    await contacts.stop();
  });

  it("connects again after the process ended unasked", async (context) => {
    context.mock.timers.enable({ apis: ["setTimeout"] });
    const { contacts, mail, host } = contactsWith(accountsWith({ account: MAIL_ACCOUNT, password: "app-pass" }));
    contacts.start();
    await settle();
    forkedUtilities
      .filter((utility) => utility.name === "contacts-host.js")
      .at(-1)
      ?.exit(1);
    await settle();
    assert.deepEqual(mail.status(), { state: "signedIn", account: MAIL_ACCOUNT, connected: false, folders: ["INBOX"] });
    context.mock.timers.tick(1000);
    await settle();
    assert.deepEqual(host.calls.slice(-2), ["open", "mailConnect app-pass 30"], "opened anew before connecting");
    await contacts.stop();
  });

  it("signs out: the mails dropped, the account forgotten", async () => {
    const accounts = accountsWith({ account: MAIL_ACCOUNT, password: "app-pass" });
    const { contacts, mail, host } = contactsWith(accounts);
    contacts.start();
    await settle();
    assert.deepEqual(await mail.signOut(), { ok: true });
    assert.equal(accounts.get(), undefined);
    assert.deepEqual(mail.status(), { state: "signedOut" });
    assert.equal(host.calls.at(-1), "mailWipe");
    await contacts.stop();
  });

  it("hands the connected account a changed count of days", async () => {
    let days = 30;
    const { contacts, mail, host } = contactsWith(accountsWith({ account: MAIL_ACCOUNT, password: "app-pass" }), () => days);
    contacts.start();
    await settle();
    days = 7;
    mail.newSenderDaysChanged();
    await settle();
    assert.equal(host.calls.at(-1), "mailSetNewSenderDays 7");
    await contacts.stop();
  });
});

/** The first bytes of a JPEG. */
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]);

/** As WhatsApp's CDN answers. */
function jpegResponse(): Response {
  return new Response(JPEG, { headers: { "content-type": "image/jpeg" } });
}

describe("WhatsApp profile pictures", () => {
  it("are kept by address and size, forgotten when WhatsApp tells of a new one, and dropped with the chats", () => {
    const dir = tempDir("contacts-store");
    const store = storeIn(dir);
    const id = store.ensureWhatsApp(PN, undefined, PHONE);
    assert.deepEqual(store.picture(id, "small"), { unknown: true });
    const file = store.pictureFile(id, "small", "image/jpeg");
    const large = store.pictureFile(id, "large", "image/jpeg");
    assert.equal(path.basename(file), "picture.jpg");
    assert.equal(path.basename(large), "picture-large.jpg");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JPEG);
    store.setPicture(id, "small", { at: 5, type: "image/jpeg" });
    assert.deepEqual(store.picture(id, "large"), { unknown: true }, "the large one is asked for apart");
    fs.writeFileSync(large, JPEG);
    store.setPicture(id, "large", { at: 7, type: "image/jpeg" });
    store.flush();
    const again = storeIn(dir);
    assert.deepEqual(again.picture(id, "small"), { kept: { path: file, type: "image/jpeg" } });
    assert.deepEqual(again.picture(id, "large"), { kept: { path: large, type: "image/jpeg" } });
    assert.deepEqual(again.contact(again.ownerOf(id)).addresses, [{ id, channel: "whatsapp", phone: PHONE, label: "", picture: 5 }]);

    again.pictureChanged(id, false);
    assert.deepEqual(again.picture(id, "small"), { unknown: true });
    assert.deepEqual(again.picture(id, "large"), { unknown: true });
    assert.equal(fs.existsSync(file), false);
    assert.equal(fs.existsSync(large), false);
    again.pictureChanged(id, true);
    assert.deepEqual(again.picture(id, "small"), { none: true });
    assert.deepEqual(again.picture(id, "large"), { none: true });
    assert.equal((again.contact(again.ownerOf(id)).addresses[0] as { picture?: unknown }).picture, "none");

    fs.writeFileSync(file, JPEG);
    fs.writeFileSync(large, JPEG);
    again.setPicture(id, "small", { at: 6, type: "image/jpeg" });
    again.setPicture(id, "large", { at: 6, type: "image/jpeg" });
    again.setPicture(id, "large", "none");
    assert.deepEqual(again.picture(id, "small"), { none: true }, "none for one size is none for both");
    assert.equal(fs.existsSync(file), false);
    assert.equal(fs.existsSync(large), false);

    fs.writeFileSync(file, JPEG);
    fs.writeFileSync(large, JPEG);
    again.setPicture(id, "small", { at: 8, type: "image/jpeg" });
    again.setPicture(id, "large", { at: 8, type: "image/jpeg" });
    again.wipe("whatsapp");
    assert.deepEqual(again.picture(id, "small"), { unknown: true });
    assert.deepEqual(again.picture(id, "large"), { unknown: true });
    assert.equal(fs.existsSync(file), false);
    assert.equal(fs.existsSync(large), false);
    assert.deepEqual(again.picture(again.ensureMail("mira@acme.example", ""), "small"), { none: true }, "a mail address has none");
  });

  it("are asked of WhatsApp by the address's id once connected, none kept where the contact hides it", async () => {
    const store = storeIn(tempDir("contacts-store"));
    const id = store.ensureWhatsApp(PN, LID, PHONE);
    const asked: string[] = [];
    let answer: () => Promise<string | undefined> = () => Promise.resolve("https://pps.whatsapp.net/v/picture");
    const handlers: ((events: object) => Promise<void>)[] = [];
    const socket = {
      user: { id: "491700000000:1@s.whatsapp.net" },
      ev: {
        process: (handler: (events: object) => Promise<void>) => {
          handlers.push(handler);
          return () => undefined;
        },
      },
      profilePictureUrl: (jid: string, type: string) => {
        asked.push(`${jid} ${type}`);
        return answer();
      },
      end: () => Promise.resolve(),
    };
    const authDir = tempDir("contacts-auth");
    const connection = whatsappConnection(
      () => store,
      () => authDir,
      () => undefined,
      (what, error) => assert.fail(`${what}: ${String(error)}`),
      (() => socket) as unknown as Parameters<typeof whatsappConnection>[4],
    );
    await connection.connect();
    assert.deepEqual(await connection.pictureUrl(id, "small"), { offline: true });
    await handlers[0]({ "connection.update": { connection: "open" } });

    assert.deepEqual(await connection.pictureUrl(id, "small"), { url: "https://pps.whatsapp.net/v/picture" });
    assert.deepEqual(await connection.pictureUrl(id, "large"), { url: "https://pps.whatsapp.net/v/picture" });
    assert.deepEqual(asked, [`${PN} preview`, `${PN} image`]);
    answer = () => Promise.reject(Object.assign(new Error("server error"), { data: 500 }));
    await assert.rejects(connection.pictureUrl(id, "small"));
    assert.deepEqual(store.picture(id, "small"), { unknown: true }, "a failure keeps nothing");
    answer = () => Promise.reject(Object.assign(new Error("not-authorized"), { data: 401 }));
    assert.deepEqual(await connection.pictureUrl(id, "small"), { none: true });
    assert.deepEqual(store.picture(id, "small"), { none: true });

    await handlers[0]({ "contacts.update": [{ id: LID, imgUrl: "changed" }] });
    assert.deepEqual(store.picture(id, "small"), { unknown: true }, "asked for again once WhatsApp tells of a new one");
    await connection.savePicture(id, "small", JPEG, "image/jpeg");
    await connection.savePicture(id, "large", JPEG, "image/jpeg");
    for (const size of ["small", "large"] as const) {
      const lookup = store.picture(id, size);
      assert.ok("kept" in lookup);
      assert.deepEqual(fs.readFileSync(lookup.kept.path), JPEG);
    }
    await connection.disconnect();
  });

  it("shows one kept from its file, without asking WhatsApp", async () => {
    const { contacts, host } = contactsWith();
    const file = path.join(tempDir("contacts-picture"), "picture.jpg");
    fs.writeFileSync(file, JPEG);
    host.picture = { kept: { path: file, type: "image/jpeg" } };
    assert.equal(await contacts.picture(3, "small"), `data:image/jpeg;base64,${JPEG.toString("base64")}`);
    assert.deepEqual(host.calls, ["open", "whatsappPicture 3 small"]);
    await contacts.stop();
  });

  it("fetches one not kept yet here, through the URL WhatsApp names, and has it kept", async () => {
    const fetched: string[] = [];
    const { contacts, host } = contactsWith(undefined, undefined, (url) => {
      fetched.push(url);
      return Promise.resolve(jpegResponse());
    });
    host.pictureAsked = { url: "https://pps.whatsapp.net/v/picture" };
    assert.equal(await contacts.picture(3, "small"), `data:image/jpeg;base64,${JPEG.toString("base64")}`);
    assert.equal(await contacts.picture(3, "large"), `data:image/jpeg;base64,${JPEG.toString("base64")}`);
    assert.deepEqual(fetched, ["https://pps.whatsapp.net/v/picture", "https://pps.whatsapp.net/v/picture"]);
    assert.deepEqual(host.calls.slice(1), [
      "whatsappPicture 3 small",
      "whatsappPictureUrl 3 small",
      `whatsappSavePicture 3 small ${JPEG.length}B image/jpeg`,
      "whatsappPicture 3 large",
      "whatsappPictureUrl 3 large",
      `whatsappSavePicture 3 large ${JPEG.length}B image/jpeg`,
    ]);
    await contacts.stop();
  });

  it("asks again while WhatsApp is offline, but never again for one that could not be fetched", async () => {
    let answer: Response = new Response("<html></html>", { headers: { "content-type": "text/html" } });
    const { contacts, host } = contactsWith(undefined, undefined, () => Promise.resolve(answer));
    assert.equal(await contacts.picture(3, "small"), null);
    assert.equal(await contacts.picture(3, "small"), null);
    assert.equal(host.calls.filter((call) => call === "whatsappPictureUrl 3 small").length, 2, "offline: asked again");
    host.pictureAsked = { url: "https://pps.whatsapp.net/v/picture" };
    assert.equal(await contacts.picture(3, "small"), null);
    answer = jpegResponse();
    assert.equal(await contacts.picture(3, "small"), null);
    assert.equal(host.calls.filter((call) => call === "whatsappPictureUrl 3 small").length, 3, "not an image: given up on");
    assert.ok(await contacts.picture(3, "large"), "the other size is not given up on");
    await contacts.stop();
  });

  it("asks WhatsApp for one picture after the other, each once however often it is asked for", async () => {
    const answers = [deferred(), deferred()];
    let fetches = 0;
    const { contacts, host } = contactsWith(undefined, undefined, async () => {
      await answers[fetches++].promise;
      return jpegResponse();
    });
    host.pictureAsked = { url: "https://pps.whatsapp.net/v/picture" };
    const first = contacts.picture(3, "small");
    const again = contacts.picture(3, "small");
    const second = contacts.picture(4, "small");
    await settle();
    assert.equal(fetches, 1, "the second waits for the first");
    answers[0].resolve();
    await first;
    await settle();
    assert.equal(fetches, 2);
    answers[1].resolve();
    assert.ok(await second);
    assert.equal(await again, await first);
    assert.equal(host.calls.filter((call) => call.startsWith("whatsappPictureUrl")).length, 2);
    await contacts.stop();
  });
});
