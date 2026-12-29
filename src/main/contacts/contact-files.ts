import * as fs from "node:fs";
import * as path from "node:path";
import type { MessageCursor, NoteMessage } from "../../shared/types/contacts";
import { hasStrings, isRecord, writePrivate } from "../util/json-file";
import type { StoredMessage } from "./protocol";

/** What the files keep but messages and notes: the contacts and addresses by id, and `state.json`'s. */
export interface ContactsRecords {
  contacts: Record<string, { addresses: number[] }>;
  addresses: Record<string, unknown>;
  names: Record<string, unknown>;
  folders: Record<string, unknown>;
  ownEmails: string[];
}

/** The same as read, its shapes the caller's to check. */
export type ReadRecords = Record<keyof ContactsRecords, unknown>;

/** Written last by every commit: once there, what the files hold is whole. */
export const STATE_FILE = "state.json";

/** A message or note as its JSON, with what it is found and ordered by. */
interface Row {
  at: number;
  id: string;
  data: string;
}

/** Oldest first, those of one time by id. */
export function compare(a: { at: number; id: string }, b: { at: number; id: string }): number {
  return a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** The messages of one address, or the notes of one contact, in the order of `compare`. */
class Rows {
  readonly sorted: Row[] = [];
  private readonly byId = new Map<string, Row>();

  get(id: string): Row | undefined {
    return this.byId.get(id);
  }

  put(row: Row): void {
    this.remove(row.id);
    this.byId.set(row.id, row);
    this.sorted.splice(this.placeOf(row), 0, row);
  }

  remove(id: string): void {
    const row = this.byId.get(id);
    if (row) {
      this.byId.delete(id);
      this.sorted.splice(this.placeOf(row), 1);
    }
  }

  /** How many rows come before `row`. */
  private placeOf(row: Row): number {
    let low = 0;
    let high = this.sorted.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (compare(this.sorted[middle], row) < 0) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }
    return low;
  }
}

function rowOf(entry: { at: number; id: string }): Row {
  return { at: entry.at, id: entry.id, data: JSON.stringify(entry) };
}

function entryOf<T extends StoredMessage | NoteMessage>(row: Row): T {
  return JSON.parse(row.data) as T;
}

/** The month a message is filed under, in UTC, so every machine files it alike. */
function monthOf(at: number): string {
  return new Date(at).toISOString().slice(0, 7);
}

/** A message's id as the window gets it (`messageIdOf`), which orders those of one time. */
function shownRow(addressId: number, { at, id }: Row): { at: number; id: string } {
  return { at, id: `${addressId}:${id}` };
}

/** Indented, each object's keys sorted: one order whatever a key was set after. */
function jsonOf(value: unknown): string {
  const sorted = (_key: string, entry: unknown): unknown =>
    isRecord(entry) ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => (a < b ? -1 : 1))) : entry;
  return JSON.stringify(value, sorted, 2);
}

/** Its message names the file alone, never what is in it. */
function broken(file: string): Error {
  return new Error(`${file} is broken: repair or remove it`);
}

function parsed(file: string, text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw broken(file);
  }
}

function isEntry(value: unknown): value is { at: number; id: string } {
  return hasStrings(value, "id") && typeof value.at === "number";
}

/** The names in the folder that are `pattern`, sorted; none where there is no folder. */
function namesIn(dir: string, pattern: RegExp): string[] {
  return fs.existsSync(dir)
    ? fs
        .readdirSync(dir)
        .filter((name) => pattern.test(name))
        .sort()
    : [];
}

/**
 * The contacts' files, made to be synced one by one: a change writes the few it touches, and the same
 * contents give the same bytes.
 *
 *   state.json                             names, folders and the account's own addresses
 *   contacts/<contact id>.json             the contact, its addresses and its notes
 *   messages/<address id>/<yyyy-mm>.jsonl  the address's messages of the month, one a line, oldest first
 *
 * Read whole by the constructor, which throws on a broken file: starting without it would write over it.
 * What is put or removed is held here until `commit` writes it.
 */
export class ContactFiles {
  private readonly messages = new Map<number, Rows>();
  private readonly notesOf = new Map<number, Rows>();
  /** Each file but the messages', as on the disk, by its path beneath `dir`. */
  private readonly written = new Map<string, string>();
  /** The months whose messages changed since they were written, as `<address id>/<month>`. */
  private readonly changedMonths = new Set<string>();
  /** The records as the constructor found them. */
  readonly found: ReadRecords;

  constructor(private readonly dir: string) {
    this.found = this.readRecords();
    this.readMessages();
  }

  private readRecords(): ReadRecords {
    const contacts: Record<string, unknown> = {};
    const addresses: Record<string, unknown> = {};
    const seenNotes = new Set<string>();
    for (const name of namesIn(path.join(this.dir, "contacts"), /^[1-9]\d*\.json$/)) {
      const id = path.basename(name, ".json");
      const { file, value } = this.read(`contacts/${name}`);
      if (!isRecord(value.contact) || !isRecord(value.addresses) || !Array.isArray(value.notes) || !value.notes.every(isEntry)) {
        throw broken(file);
      }
      contacts[id] = value.contact;
      Object.assign(addresses, value.addresses);
      for (const note of value.notes) {
        // A merge cut short leaves the note with both contacts: it is the first's, as an address is.
        if (!seenNotes.has(note.id)) {
          seenNotes.add(note.id);
          this.rows(this.notesOf, Number(id)).put(rowOf(note));
        }
      }
    }
    const state = fs.existsSync(path.join(this.dir, STATE_FILE)) ? this.read(STATE_FILE).value : {};
    return { contacts, addresses, names: state.names, folders: state.folders, ownEmails: state.ownEmails };
  }

  private read(name: string): { file: string; value: Record<string, unknown> } {
    const file = path.join(this.dir, name);
    const text = fs.readFileSync(file, "utf8");
    const value = parsed(file, text);
    if (!isRecord(value)) {
      throw broken(file);
    }
    this.written.set(name, text);
    return { file, value };
  }

  private readMessages(): void {
    const root = path.join(this.dir, "messages");
    for (const address of namesIn(root, /^[1-9]\d*$/)) {
      const rows = this.rows(this.messages, Number(address));
      for (const name of namesIn(path.join(root, address), /\.jsonl$/)) {
        const file = path.join(root, address, name);
        for (const data of fs.readFileSync(file, "utf8").split("\n").filter(Boolean)) {
          const message = parsed(file, data);
          if (!isEntry(message)) {
            throw broken(file);
          }
          rows.put({ at: message.at, id: message.id, data });
        }
      }
    }
  }

  private rows(kept: Map<number, Rows>, id: number): Rows {
    let rows = kept.get(id);
    if (!rows) {
      rows = new Rows();
      kept.set(id, rows);
    }
    return rows;
  }

  private write(name: string, text: string): void {
    if (this.written.get(name) !== text) {
      this.writeFile(name, text);
      this.written.set(name, text);
    }
  }

  private writeFile(name: string, text: string): void {
    const file = path.join(this.dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writePrivate(file, text);
  }

  /**
   * Writes what differs from the disk; throws when it cannot, the rest left for the next one. Cut short, it
   * loses nothing: a contact is there before its messages, both before `state.json` says how far mail was
   * read, and a contact merged into another goes last.
   */
  commit(records: ContactsRecords): void {
    const kept = new Set([STATE_FILE]);
    for (const [id, contact] of Object.entries(records.contacts)) {
      const name = `contacts/${id}.json`;
      const addresses = Object.fromEntries(contact.addresses.map((address) => [address, records.addresses[address]]));
      this.write(name, jsonOf({ contact, addresses, notes: this.notes(Number(id)) }));
      kept.add(name);
    }
    for (const month of [...this.changedMonths]) {
      this.writeMonth(month);
      this.changedMonths.delete(month);
    }
    const { names, folders, ownEmails } = records;
    this.write(STATE_FILE, jsonOf({ names, folders, ownEmails }));
    for (const name of [...this.written.keys()].filter((written) => !kept.has(written))) {
      fs.rmSync(path.join(this.dir, name), { force: true });
      this.written.delete(name);
    }
  }

  private writeMonth(changed: string): void {
    const [address, month] = changed.split("/");
    const { sorted } = this.rows(this.messages, Number(address));
    const lines = sorted.filter((row) => monthOf(row.at) === month).map((row) => `${row.data}\n`);
    if (lines.length > 0) {
      this.writeFile(`messages/${changed}.jsonl`, lines.join(""));
    } else {
      // The folder goes with its last month.
      const gone = sorted.length > 0 ? `${changed}.jsonl` : address;
      fs.rmSync(path.join(this.dir, "messages", gone), { recursive: true, force: true });
    }
  }

  private touchMonth(addressId: number, at: number): void {
    this.changedMonths.add(`${addressId}/${monthOf(at)}`);
  }

  message(addressId: number, id: string): StoredMessage | undefined {
    const row = this.messages.get(addressId)?.get(id);
    return row && entryOf<StoredMessage>(row);
  }

  private messageRows(addressId: number): readonly Row[] {
    return this.messages.get(addressId)?.sorted ?? [];
  }

  /** Undefined without one. */
  newestMessage(addressId: number): StoredMessage | undefined {
    const row = this.messageRows(addressId).at(-1);
    return row && entryOf<StoredMessage>(row);
  }

  /** The address's messages sent since `since`, oldest first. */
  messagesSince(addressId: number, since: number): StoredMessage[] {
    return this.messageRows(addressId)
      .filter((row) => row.at >= since)
      .map((row) => entryOf<StoredMessage>(row));
  }

  /** The address's messages older than its newest `count`. */
  messagesBeyond(addressId: number, count: number): StoredMessage[] {
    return this.messageRows(addressId)
      .slice(0, -count)
      .map((row) => entryOf<StoredMessage>(row));
  }

  /** The newest `limit` messages of the addresses before `before` (the newest without), newest first; a
   *  mail kept under several of `mails` (the mail addresses among `addresses`) comes once. */
  messagePage(
    addresses: number[],
    mails: number[],
    before: MessageCursor | undefined,
    limit: number,
  ): { addressId: number; message: StoredMessage }[] {
    /** Whether the mail is kept under another address too, whose copy comes first. */
    const isCopy = (addressId: number, row: Row): boolean =>
      mails.includes(addressId) &&
      mails.some((mail) => {
        const other = this.messages.get(mail)?.get(row.id);
        return other !== undefined && compare(shownRow(mail, other), shownRow(addressId, row)) < 0;
      });
    return addresses
      .flatMap((addressId) =>
        this.messageRows(addressId)
          .filter((row) => (!before || compare(shownRow(addressId, row), before) < 0) && !isCopy(addressId, row))
          .slice(-limit)
          .map((row) => ({ addressId, row })),
      )
      .sort((a, b) => compare(shownRow(b.addressId, b.row), shownRow(a.addressId, a.row)))
      .slice(0, limit)
      .map(({ addressId, row }) => ({ addressId, message: entryOf<StoredMessage>(row) }));
  }

  putMessage(addressId: number, message: StoredMessage): void {
    const rows = this.rows(this.messages, addressId);
    const row = rowOf(message);
    const kept = rows.get(row.id);
    if (kept?.data === row.data) {
      return;
    }
    if (kept) {
      this.touchMonth(addressId, kept.at);
    }
    this.touchMonth(addressId, row.at);
    rows.put(row);
  }

  removeMessage(addressId: number, id: string): void {
    const rows = this.messages.get(addressId);
    const kept = rows?.get(id);
    if (rows && kept) {
      this.touchMonth(addressId, kept.at);
      rows.remove(id);
    }
  }

  removeMessages(addressId: number): void {
    this.messageRows(addressId).forEach((row) => this.touchMonth(addressId, row.at));
    this.messages.delete(addressId);
  }

  private noteRows(contactId: number): readonly Row[] {
    return this.notesOf.get(contactId)?.sorted ?? [];
  }

  /** The newest `limit` of the contact's notes before `before` (the newest without), oldest first. */
  notePage(contactId: number, before: MessageCursor | undefined, limit: number): NoteMessage[] {
    return this.noteRows(contactId)
      .filter((row) => !before || compare(row, before) < 0)
      .slice(-limit)
      .map((row) => entryOf<NoteMessage>(row));
  }

  notes(contactId: number): NoteMessage[] {
    return this.noteRows(contactId).map((row) => entryOf<NoteMessage>(row));
  }

  note(contactId: number, id: string): NoteMessage | undefined {
    const row = this.notesOf.get(contactId)?.get(id);
    return row && entryOf<NoteMessage>(row);
  }

  putNote(contactId: number, note: NoteMessage): void {
    this.rows(this.notesOf, contactId).put(rowOf(note));
  }

  removeNote(contactId: number, id: string): void {
    this.notesOf.get(contactId)?.remove(id);
  }

  moveNotes(fromId: number, intoId: number): void {
    this.noteRows(fromId).forEach((row) => this.rows(this.notesOf, intoId).put(row));
    this.notesOf.delete(fromId);
  }
}
