import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import { WAMessageStubType, type WAMessage, type WAMessageUpdate } from "baileys";
import { ChatStore } from "../../src/main/whatsapp/chat-store";
import { incomingMessage, isDirectChat, messageChange, phoneOf } from "../../src/main/whatsapp/normalize";
import type { HostEvent, StoredMessage } from "../../src/main/whatsapp/protocol";
import { WhatsApp } from "../../src/main/whatsapp/whatsapp";
import { forkUtilitiesInProcess, tempDir } from "../helpers";

/** whatsapp/: what of WhatsApp's messages is kept and how (normalize.ts, chat-store.ts), and the
 *  account linking and staying connected (whatsapp.ts) over a faked process. */

const PHONE = "4915112345678";
const PN = `${PHONE}@s.whatsapp.net`;
const LID = "98765432101234@lid";
const MINUTE_MS = 60_000;

/** A message of a chat as Baileys hands it, as `M1`. */
function waMessage(remoteJid: string, message: WAMessage["message"], fields: Partial<WAMessage> & { fromMe?: boolean } = {}): WAMessage {
  const { fromMe = false, ...rest } = fields;
  return { key: { remoteJid, id: "M1", fromMe }, messageTimestamp: 1_700_000_000, message, ...rest };
}

describe("normalize", () => {
  it("keeps a person's chat, by number or LID, and nothing else", () => {
    assert.equal(isDirectChat(PN), true);
    assert.equal(isDirectChat(LID), true);
    for (const jid of ["120363000000000000@g.us", "status@broadcast", "123@newsletter", undefined]) {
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
    assert.deepEqual(read, { jid: PN, pushName: "Mira", message: { id: "M1", at: 1_700_000_000_000, fromMe: false, text: "Hello" } });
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
});

/** A message at `minutes` past a fixed day's noon. */
function stored(id: string, minutes: number, fields: Partial<StoredMessage> = {}): StoredMessage {
  return { id, at: new Date(2026, 9, 1, 12, minutes).getTime(), fromMe: false, text: id, ...fields };
}

describe("ChatStore", () => {
  const stores: ChatStore[] = [];
  const storeIn = (dir: string): ChatStore => {
    const store = new ChatStore(dir);
    stores.push(store);
    return store;
  };
  afterEach(() => {
    for (const store of stores.splice(0)) {
      store.flush();
    }
  });

  it("gives a contact one id for both its ids, kept across a restart", () => {
    const dir = tempDir("whatsapp-store");
    const store = storeIn(dir);
    const id = store.ensure(LID, PN, PHONE);
    assert.equal(store.ensure(PN, undefined, undefined), id);
    assert.notEqual(store.ensure("491700000000@s.whatsapp.net", undefined, "491700000000"), id);
    store.flush();
    const again = storeIn(dir);
    assert.equal(again.idOf(PN), id);
    assert.equal(again.contact(id).phone, PHONE);
  });

  it("merges messages by id, oldest first, the newest its preview, and never hands out their source", () => {
    const store = storeIn(tempDir("whatsapp-store"));
    const id = store.ensure(PN, undefined, PHONE);
    store.addMessages(id, [stored("b", 2), stored("a", 1, { source: "{}" })]);
    store.addMessages(id, [stored("b", 2, { text: "b again" })]);
    const { messages, more } = store.messages(id, undefined, 10);
    assert.deepEqual(
      messages.map((message) => message.text),
      ["a", "b again"],
    );
    assert.equal(more, false);
    assert.ok(messages.every((message) => !("source" in message)));
    assert.equal(store.contact(id).last?.text, "b again");
  });

  it("reads older pages before a time", () => {
    const store = storeIn(tempDir("whatsapp-store"));
    const id = store.ensure(PN, undefined, PHONE);
    store.addMessages(
      id,
      [1, 2, 3, 4, 5].map((minute) => stored(`m${minute}`, minute)),
    );
    const newest = store.messages(id, undefined, 2);
    assert.deepEqual(
      newest.messages.map((message) => message.id),
      ["m4", "m5"],
    );
    assert.equal(newest.more, true);
    const older = store.messages(id, newest.messages[0].at, 2);
    assert.deepEqual(
      older.messages.map((message) => message.id),
      ["m2", "m3"],
    );
  });

  it("counts the contact's newest message unread until seen, or answered from the phone", () => {
    const store = storeIn(tempDir("whatsapp-store"));
    const id = store.ensure(PN, undefined, PHONE);
    store.addMessages(id, [stored("a", 1)]);
    assert.equal(store.contact(id).unread, true);
    store.markRead(id, stored("a", 1).at);
    assert.equal(store.contact(id).unread, false);
    store.addMessages(id, [stored("b", 2)]);
    store.addMessages(id, [stored("c", 3, { fromMe: true })]);
    assert.equal(store.contact(id).unread, false);
  });

  it("hands an agent the message's day up to it", () => {
    const store = storeIn(tempDir("whatsapp-store"));
    const id = store.ensure(PN, undefined, PHONE);
    const yesterday = { id: "y", at: new Date(2026, 8, 30, 18).getTime(), fromMe: false, text: "y" };
    store.addMessages(id, [yesterday, stored("a", 1), stored("b", 2), stored("c", 3)]);
    assert.deepEqual(
      store.dayUpTo(id, "b").map((message) => message.id),
      ["a", "b"],
    );
  });

  it("takes a removed project off every contact", () => {
    const store = storeIn(tempDir("whatsapp-store"));
    const first = store.ensure(PN, undefined, PHONE);
    const second = store.ensure(LID, undefined, undefined);
    store.update(first, { projects: ["p1", "p2"] });
    store.update(second, { projects: ["p1"] });
    store.forgetProject("p1");
    assert.deepEqual(store.contact(first).projects, ["p2"]);
    assert.deepEqual(store.contact(second).projects, []);
  });

  it("drops messages and media at unlinking, keeping what the user typed of a contact", () => {
    const dir = tempDir("whatsapp-store");
    const store = storeIn(dir);
    const id = store.ensure(PN, undefined, PHONE);
    store.update(id, { name: "Mira", company: "Acme", notes: "Calls on Fridays", projects: ["p1"] });
    store.addMessages(id, [stored("a", 1)]);
    fs.mkdirSync(store.mediaDir(id), { recursive: true });
    store.wipe();
    assert.equal(fs.existsSync(path.join(dir, "messages")), false);
    assert.equal(fs.existsSync(path.join(dir, "media")), false);
    const again = storeIn(dir);
    const contact = again.contact(id);
    assert.deepEqual([contact.name, contact.company, contact.notes, contact.projects], ["Mira", "Acme", "Calls on Fridays", ["p1"]]);
    assert.equal(contact.last, undefined);
    assert.deepEqual(again.messages(id, undefined, 10).messages, []);
  });
});

/** The WhatsApp process faked: the calls the account makes of it, and the events it posts. */
interface FakeHost {
  emit: (event: HostEvent) => void;
  calls: string[];
}

/** An account in a fresh folder, its process served by `FakeHost` in this process. */
function accountWith(): { whatsapp: WhatsApp; host: FakeHost; states: string[]; notices: string[] } {
  const host: FakeHost = { emit: () => undefined, calls: [] };
  forkUtilitiesInProcess({
    "whatsapp-host.js": (emit: (event: unknown) => void) => {
      host.emit = emit;
      const call = (name: string) => () => {
        host.calls.push(name);
        return Promise.resolve();
      };
      return { open: call("open"), connect: call("connect"), disconnect: call("disconnect"), logout: call("logout"), wipe: call("wipe") };
    },
  });
  const states: string[] = [];
  const notices: string[] = [];
  const whatsapp = new WhatsApp(tempDir("whatsapp"), {
    status: (status) => states.push(status.state === "linked" ? `linked${status.connected ? "" : " (offline)"}` : status.state),
    changed: () => undefined,
    notice: (_severity, message) => notices.push(message),
  });
  return { whatsapp, host, states, notices };
}

const ACCOUNT = { phone: PHONE, name: "Me", device: "TET" };

describe("WhatsApp", () => {
  it("links through a code, then loads the chats the phone hands over", async () => {
    const { whatsapp, host, states } = accountWith();
    assert.deepEqual(await whatsapp.link(), { ok: true });
    host.emit({ type: "qr", qr: "code" });
    assert.deepEqual(whatsapp.status(), { state: "linking", qr: "code" });
    // The phone scanned it: the connection restarts once, then opens as a new login.
    host.emit({ type: "close", reason: "restartRequired" });
    host.emit({ type: "open", account: ACCOUNT, newLogin: true });
    host.emit({ type: "synced" });
    assert.deepEqual(states, ["linking", "linking", "syncing", "linked"]);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(host.calls, ["open", "wipe", "connect", "connect"]);
    await whatsapp.stop();
  });

  it("tells a code expired when the phone scanned none in time", async () => {
    const { whatsapp, host } = accountWith();
    await whatsapp.link();
    host.emit({ type: "close", reason: "lost" });
    assert.deepEqual(whatsapp.status(), { state: "linking", expired: true });
    await whatsapp.stop();
  });

  it("connects again after a lost connection, waiting longer each time", async (context) => {
    context.mock.timers.enable({ apis: ["setTimeout"] });
    const { whatsapp, host } = accountWith();
    await whatsapp.link();
    host.emit({ type: "open", account: ACCOUNT, newLogin: false });
    host.emit({ type: "close", reason: "lost" });
    assert.deepEqual(whatsapp.status(), { state: "linked", account: ACCOUNT, connected: false });
    const connects = (): number => host.calls.filter((call) => call === "connect").length;
    assert.equal(connects(), 1);
    context.mock.timers.tick(1000);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(connects(), 2);
    host.emit({ type: "close", reason: "lost" });
    context.mock.timers.tick(1000);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(connects(), 2);
    context.mock.timers.tick(1000);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(connects(), 3);
    await whatsapp.stop();
  });

  it("forgets the link the phone took back, and tells so", async () => {
    const { whatsapp, host, notices } = accountWith();
    await whatsapp.link();
    host.emit({ type: "open", account: ACCOUNT, newLogin: false });
    host.emit({ type: "close", reason: "loggedOut" });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(whatsapp.status(), { state: "unlinked" });
    assert.equal(host.calls.filter((call) => call === "wipe").length, 2);
    assert.deepEqual(notices, ["WhatsApp was unlinked on the phone"]);
    await whatsapp.stop();
  });

  it("stays off when another client took its place", async (context) => {
    context.mock.timers.enable({ apis: ["setTimeout"] });
    const { whatsapp, host, notices } = accountWith();
    await whatsapp.link();
    host.emit({ type: "open", account: ACCOUNT, newLogin: false });
    host.emit({ type: "close", reason: "replaced" });
    context.mock.timers.tick(MINUTE_MS * 10);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(whatsapp.status(), { state: "linked", account: ACCOUNT, connected: false });
    assert.equal(host.calls.filter((call) => call === "connect").length, 1);
    assert.equal(notices.length, 1);
    await whatsapp.stop();
  });

  it("unlinks: logged out on the phone, the keys and chats deleted", async () => {
    const { whatsapp, host } = accountWith();
    await whatsapp.link();
    host.emit({ type: "open", account: ACCOUNT, newLogin: false });
    assert.deepEqual(await whatsapp.unlink(), { ok: true });
    assert.deepEqual(whatsapp.status(), { state: "unlinked" });
    assert.deepEqual(host.calls.slice(-2), ["logout", "wipe"]);
    await whatsapp.stop();
  });
});
