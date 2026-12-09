import * as fs from "node:fs";
import * as path from "node:path";
import type { ChatContact, ChatContactChange, ChatMessage, ChatMessages, ChatPreview } from "../../shared/types/chats";
import { hasStrings, isRecord, readJson, writeJson } from "../util/json-file";
import type { StoredMessage } from "./protocol";

/** The most messages kept of one chat: the newest. */
export const MAX_MESSAGES = 5000;

/** How long a change waits for others before it is written, so a history sync writes each chat once. */
const WRITE_DELAY_MS = 1000;

/** How many chats' messages stay read: those of the open tabs and the newest written. */
const CACHED_CHATS = 30;

/** A contact as `contacts.json` keeps it: every id WhatsApp names it by, and what TET knows of it. */
interface ContactRecord {
  jids: string[];
  phone?: string;
  whatsappName: string;
  name: string;
  company: string;
  notes: string;
  projects: string[];
  /** When the user last saw the chat, in ms: a message of the contact's after it is unread. */
  readAt: number;
  last?: ChatPreview;
}

interface ContactsFile {
  nextId: number;
  contacts: Record<string, ContactRecord>;
  /** The names the phone's address book gives, by id: a contact first seen later takes its own. */
  names: Record<string, string>;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

function previewOf(value: unknown): ChatPreview | undefined {
  if (!isRecord(value) || typeof value.at !== "number" || typeof value.text !== "string") {
    return undefined;
  }
  return {
    at: value.at,
    fromMe: value.fromMe === true,
    text: value.text,
    ...(typeof value.media === "string" && { media: value.media as ChatPreview["media"] }),
  };
}

function recordOf(value: unknown): ContactRecord | undefined {
  if (!hasStrings(value, "whatsappName", "name", "company", "notes")) {
    return undefined;
  }
  const last = previewOf(value.last);
  return {
    jids: strings(value.jids),
    ...(typeof value.phone === "string" && { phone: value.phone }),
    whatsappName: value.whatsappName as string,
    name: value.name as string,
    company: value.company as string,
    notes: value.notes as string,
    projects: strings(value.projects),
    readAt: typeof value.readAt === "number" ? value.readAt : 0,
    ...(last && { last }),
  };
}

function messageOf(value: unknown): StoredMessage | undefined {
  if (!hasStrings(value, "id", "text") || typeof value.at !== "number") {
    return undefined;
  }
  return value as unknown as StoredMessage;
}

function previewOfMessage(message: StoredMessage): ChatPreview {
  return { at: message.at, fromMe: message.fromMe, text: message.text, ...(message.media && { media: message.media.kind }) };
}

/** A message as the window gets it: without what fetching its media takes. */
function shown(message: StoredMessage): ChatMessage {
  const copy = { ...message };
  delete copy.source;
  return copy;
}

/**
 * The linked account's contacts and messages, under `~/.tet/whatsapp/`: `contacts.json`, and a file
 * of messages per contact (`messages/<id>.json`, oldest first, the newest `MAX_MESSAGES` kept). Run in
 * the WhatsApp process alone, which writes them a moment after they change (`flush` writes at once).
 * A file that cannot be read starts empty.
 */
export class ChatStore {
  private readonly file: ContactsFile;
  /** Each contact's id by every id WhatsApp names it by. */
  private readonly ids = new Map<string, number>();
  /** Each chat's messages as read, newest used last. */
  private readonly chats = new Map<number, StoredMessage[]>();
  private readonly dirtyChats = new Set<number>();
  private contactsDirty = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly dir: string,
    /** Told once changes are written: the chats whose messages changed among them. */
    private readonly changed: (chats: number[]) => void = () => undefined,
    /** Told of a write that failed a moment after its change, nobody waiting on it. */
    private readonly failed: (error: unknown) => void = () => undefined,
  ) {
    const parsed = readJson(this.contactsFile());
    const contacts: Record<string, ContactRecord> = {};
    let nextId = 1;
    if (isRecord(parsed) && isRecord(parsed.contacts)) {
      for (const [id, value] of Object.entries(parsed.contacts)) {
        const record = recordOf(value);
        if (/^[1-9]\d*$/.test(id) && record) {
          contacts[id] = record;
          nextId = Math.max(nextId, Number(id) + 1);
        }
      }
      if (typeof parsed.nextId === "number" && parsed.nextId > nextId) {
        nextId = parsed.nextId;
      }
    }
    const names: Record<string, string> = {};
    if (isRecord(parsed) && isRecord(parsed.names)) {
      for (const [jid, name] of Object.entries(parsed.names)) {
        if (typeof name === "string") {
          names[jid] = name;
        }
      }
    }
    this.file = { nextId, contacts, names };
    for (const [id, record] of Object.entries(contacts)) {
      for (const jid of record.jids) {
        this.ids.set(jid, Number(id));
      }
    }
  }

  private contactsFile(): string {
    return path.join(this.dir, "contacts.json");
  }

  private messagesDir(): string {
    return path.join(this.dir, "messages");
  }

  private messagesFile(id: number): string {
    return path.join(this.messagesDir(), `${id}.json`);
  }

  /** Where a contact's fetched media lie. */
  mediaDir(id: number): string {
    return path.join(this.dir, "media", String(id));
  }

  private record(id: number): ContactRecord {
    const record = this.file.contacts[id];
    if (!record) {
      throw new Error("No such contact");
    }
    return record;
  }

  private contactOf(id: number, record: ContactRecord): ChatContact {
    return {
      id,
      name: record.name,
      whatsappName: record.whatsappName,
      ...(record.phone && { phone: record.phone }),
      company: record.company,
      notes: record.notes,
      projects: [...record.projects],
      ...(record.last && { last: record.last }),
      unread: record.last !== undefined && !record.last.fromMe && record.last.at > record.readAt,
    };
  }

  /** Every contact, newest chat first. */
  contacts(): ChatContact[] {
    return Object.entries(this.file.contacts)
      .map(([id, record]) => this.contactOf(Number(id), record))
      .sort((a, b) => (b.last?.at ?? 0) - (a.last?.at ?? 0) || a.id - b.id);
  }

  contact(id: number): ChatContact {
    return this.contactOf(id, this.record(id));
  }

  /** The id of the contact WhatsApp names by `jid` (or `altJid`), none where it is not yet one. */
  idOf(jid: string, altJid?: string): number | undefined {
    return this.ids.get(jid) ?? (altJid === undefined ? undefined : this.ids.get(altJid));
  }

  /**
   * The contact WhatsApp names by `jid` (and `altJid`, its other id), made at its first sight: each id
   * it is named by is noted, so either finds it again. `phone` is the number either id holds.
   */
  ensure(jid: string, altJid: string | undefined, phone: string | undefined): number {
    let id = this.idOf(jid, altJid);
    if (id === undefined) {
      id = this.file.nextId++;
      this.file.contacts[id] = {
        jids: [],
        whatsappName: this.file.names[jid] ?? (altJid === undefined ? "" : (this.file.names[altJid] ?? "")),
        name: "",
        company: "",
        notes: "",
        projects: [],
        readAt: 0,
      };
    }
    const record = this.record(id);
    for (const known of altJid === undefined ? [jid] : [jid, altJid]) {
      if (!this.ids.has(known)) {
        this.ids.set(known, id);
        record.jids.push(known);
      }
    }
    if (phone && !record.phone) {
      record.phone = phone;
    }
    this.touchContacts();
    return id;
  }

  /** The name the phone's address book (or the contact) gives `jid`, kept for a contact seen later. */
  setWhatsAppName(jid: string, name: string): void {
    if (this.file.names[jid] !== name) {
      this.file.names[jid] = name;
      this.touchContacts();
    }
    const id = this.ids.get(jid);
    if (id !== undefined && this.record(id).whatsappName !== name) {
      this.record(id).whatsappName = name;
      this.touchContacts();
    }
  }

  /** A name the contact gives itself, taken where none is known. */
  offerName(id: number, name: string): void {
    const record = this.record(id);
    if (!record.whatsappName) {
      record.whatsappName = name;
      this.touchContacts();
    }
  }

  private messagesOf(id: number): StoredMessage[] {
    let messages = this.chats.get(id);
    if (messages) {
      this.chats.delete(id);
    } else {
      const parsed = readJson(this.messagesFile(id));
      messages = Array.isArray(parsed) ? parsed.flatMap((entry) => messageOf(entry) ?? []) : [];
    }
    this.chats.set(id, messages);
    for (const [cached] of this.chats) {
      if (this.chats.size <= CACHED_CHATS) {
        break;
      }
      if (!this.dirtyChats.has(cached)) {
        this.chats.delete(cached);
      }
    }
    return messages;
  }

  /** Messages of the contact, new or newer than those kept, merged in by id, oldest first. Its preview
   *  follows its newest; one of the user's own marks the chat read up to it. */
  addMessages(id: number, added: StoredMessage[]): void {
    if (added.length === 0) {
      return;
    }
    const byId = new Map(this.messagesOf(id).map((message) => [message.id, message]));
    for (const message of added) {
      byId.set(message.id, { ...byId.get(message.id), ...message });
    }
    const messages = [...byId.values()].sort((a, b) => a.at - b.at).slice(-MAX_MESSAGES);
    this.chats.set(id, messages);
    this.touchChat(id);
    const record = this.record(id);
    const newest = messages[messages.length - 1];
    if (!record.last || newest.at >= record.last.at) {
      record.last = previewOfMessage(newest);
    }
    const ownNewest = added.filter((message) => message.fromMe).reduce((at, message) => Math.max(at, message.at), 0);
    if (ownNewest > record.readAt) {
      record.readAt = ownNewest;
    }
    this.touchContacts();
  }

  /** A kept message changed: edited to `text`, or deleted for everyone. One not kept is left. */
  changeMessage(id: number, messageId: string, change: { text: string } | { deleted: true }): void {
    const messages = this.messagesOf(id);
    const index = messages.findIndex((message) => message.id === messageId);
    if (index === -1) {
      return;
    }
    const message = messages[index];
    messages[index] =
      "deleted" in change
        ? { id: message.id, at: message.at, fromMe: message.fromMe, text: "", deleted: true }
        : { ...message, text: change.text, edited: true };
    this.touchChat(id);
    const record = this.record(id);
    if (index === messages.length - 1) {
      record.last = previewOfMessage(messages[index]);
      this.touchContacts();
    }
  }

  /** A chat the history names, without a message of its own yet: its time, and whether it was read. */
  addChat(id: number, at: number, read: boolean): void {
    const record = this.record(id);
    if (read && at > record.readAt) {
      record.readAt = at;
      this.touchContacts();
    }
  }

  /** The newest `limit` messages before `before` (ms; the newest without), oldest first. */
  messages(id: number, before: number | undefined, limit: number): ChatMessages {
    this.record(id);
    const messages = this.messagesOf(id);
    const end = before === undefined ? messages.length : messages.findIndex((message) => message.at >= before);
    const until = end === -1 ? messages.length : end;
    const start = Math.max(0, until - limit);
    return { messages: messages.slice(start, until).map(shown), more: start > 0 };
  }

  /** One kept message, with what fetching its media takes. */
  message(id: number, messageId: string): StoredMessage | undefined {
    return this.messagesOf(id).find((message) => message.id === messageId);
  }

  /** The messages of the day `messageId` was sent on, up to it. */
  dayUpTo(id: number, messageId: string): ChatMessage[] {
    const messages = this.messagesOf(id);
    const index = messages.findIndex((message) => message.id === messageId);
    if (index === -1) {
      throw new Error("The message is no longer kept");
    }
    const day = new Date(messages[index].at).toDateString();
    let start = index;
    while (start > 0 && new Date(messages[start - 1].at).toDateString() === day) {
      start--;
    }
    return messages.slice(start, index + 1).map(shown);
  }

  update(id: number, change: ChatContactChange): void {
    const record = this.record(id);
    if (change.name !== undefined) {
      record.name = change.name.trim();
    }
    if (change.company !== undefined) {
      record.company = change.company.trim();
    }
    if (change.notes !== undefined) {
      record.notes = change.notes;
    }
    if (change.projects !== undefined) {
      record.projects = [...new Set(change.projects)];
    }
    this.touchContacts();
  }

  /** The user saw the chat up to `at`. */
  markRead(id: number, at: number): void {
    const record = this.record(id);
    if (at > record.readAt) {
      record.readAt = at;
      this.touchContacts();
    }
  }

  /** A removed project, taken off every contact. */
  forgetProject(projectId: string): void {
    for (const record of Object.values(this.file.contacts)) {
      if (record.projects.includes(projectId)) {
        record.projects = record.projects.filter((project) => project !== projectId);
        this.touchContacts();
      }
    }
  }

  /** Every message and media gone, as unlinking leaves the account: the contacts stay, with what the
   *  user typed of them, found again by their ids at the next link. */
  wipe(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    this.chats.clear();
    this.dirtyChats.clear();
    for (const folder of [this.messagesDir(), path.join(this.dir, "media")]) {
      fs.rmSync(folder, { recursive: true, force: true });
    }
    for (const record of Object.values(this.file.contacts)) {
      delete record.last;
      record.readAt = 0;
    }
    this.contactsDirty = true;
    this.flush();
  }

  private touchChat(id: number): void {
    this.dirtyChats.add(id);
    this.schedule();
  }

  private touchContacts(): void {
    this.contactsDirty = true;
    this.schedule();
  }

  private schedule(): void {
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      try {
        this.flush();
      } catch (error) {
        this.failed(error);
      }
    }, WRITE_DELAY_MS);
  }

  /** Writes what changed now; throws when a file cannot be written, the rest kept for the next try. */
  flush(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    const chats = [...this.dirtyChats];
    const contacts = this.contactsDirty;
    if (chats.length > 0) {
      fs.mkdirSync(this.messagesDir(), { recursive: true });
    }
    for (const id of chats) {
      writeJson(this.messagesFile(id), this.chats.get(id) ?? []);
      this.dirtyChats.delete(id);
    }
    if (this.contactsDirty) {
      fs.mkdirSync(this.dir, { recursive: true });
      writeJson(this.contactsFile(), this.file);
      this.contactsDirty = false;
    }
    if (chats.length > 0 || contacts) {
      this.changed(chats);
    }
  }
}
