import * as fs from "node:fs";
import * as path from "node:path";
import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";
import type { MessageCursor, NoteMessage } from "../../shared/types/contacts";
import { hasStrings, isRecord, logFailure } from "../util/json-file";
import type { StoredMessage } from "./protocol";

/** The version of `SCHEMA`, kept as the database's `user_version`; 0 is a database just made. */
const SCHEMA_VERSION = 1;

/** The tables of records, each a row by its key: what `ContactsRecords` holds under the same name. */
const RECORD_TABLES = ["contacts", "addresses", "names", "folders"] as const;

/** Its single values, each a row of `state`. */
const STATE_KEYS = ["nextId", "nextAddressId", "ownEmails"] as const;

/** Each `data` is the record, message or note as JSON; the columns beside it are what it is found and
 *  ordered by. */
const SCHEMA = `
  ${[...RECORD_TABLES, "state"].map((table) => `CREATE TABLE ${table} (key TEXT PRIMARY KEY, data TEXT NOT NULL) WITHOUT ROWID;`).join("\n  ")}
  CREATE TABLE messages (
    address_id INTEGER NOT NULL,
    id TEXT NOT NULL,
    at INTEGER NOT NULL,
    data TEXT NOT NULL,
    PRIMARY KEY (address_id, id)
  );
  CREATE INDEX messages_by_time ON messages (address_id, at, id);
  CREATE TABLE notes (
    id TEXT PRIMARY KEY,
    contact_id INTEGER NOT NULL,
    at INTEGER NOT NULL,
    data TEXT NOT NULL
  );
  CREATE INDEX notes_by_time ON notes (contact_id, at, id);
`;

/** A message's id as the window gets it (`messageIdOf`), which orders those of one time. */
const shownId = (table: string): string => `${table}.address_id || ':' || ${table}.id`;

/** The newest messages of `:addresses` before the cursor. A mail kept under several of `:mails` is the
 *  first of its copies alone. */
const PAGE = `
  SELECT m.address_id AS addressId, m.data FROM messages m
  WHERE m.address_id IN (SELECT value FROM json_each(:addresses))
    AND (m.at < :at OR (m.at = :at AND ${shownId("m")} < :id))
    AND NOT (m.address_id IN (SELECT value FROM json_each(:mails)) AND EXISTS (
      SELECT 1 FROM json_each(:mails) mails JOIN messages other ON other.address_id = mails.value AND other.id = m.id
      WHERE other.at < m.at OR (other.at = m.at AND ${shownId("other")} < ${shownId("m")})
    ))
  ORDER BY m.at DESC, ${shownId("m")} DESC LIMIT :limit
`;

/** The contacts, their addresses and what is kept beside them, which the store holds whole. */
export interface ContactsRecords extends Record<(typeof RECORD_TABLES)[number], Record<string, unknown>> {
  nextId: number;
  nextAddressId: number;
  ownEmails: string[];
}

/** Before every message or note there is: the cursor of the newest page. */
const NEWEST: MessageCursor = { at: Number.MAX_SAFE_INTEGER, id: "" };

/**
 * `contacts.db` in the contacts' folder: the records, the messages by address and the notes by contact.
 * What is written joins one transaction, read back at once and kept by `commit`, so a message and
 * the records it changes are kept together or not at all.
 */
export class ContactsDb {
  private readonly db: DatabaseSync;
  private readonly statements = new Map<string, StatementSync>();
  /** Each record's JSON as written, by table and key: `writeRecords` writes only those that differ. */
  private readonly written = new Map<string, Map<string, string>>();
  /** A transaction was begun and not committed yet. SQLite may have rolled it back itself, on a full disk. */
  private pending = false;

  constructor(dir: string) {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "contacts.db");
    // Made for this account alone, as SQLite would not.
    fs.closeSync(fs.openSync(file, "a", 0o600));
    this.db = new DatabaseSync(file, { timeout: 5000 });
    try {
      // What is deleted (signing out of mail) is overwritten, not only let go of.
      this.db.exec("PRAGMA secure_delete = ON");
      if (this.get("PRAGMA user_version")?.user_version === 0) {
        this.begin();
        this.db.exec(SCHEMA);
        importJson(dir, this);
        this.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
        this.commit();
      }
    } catch (error) {
      this.db.close();
      throw error;
    }
    dropJson(dir);
  }

  private statement(sql: string): StatementSync {
    let statement = this.statements.get(sql);
    if (!statement) {
      statement = this.db.prepare(sql);
      this.statements.set(sql, statement);
    }
    return statement;
  }

  private get(sql: string, ...values: SQLInputValue[]): Record<string, unknown> | undefined {
    return this.statement(sql).get(...values);
  }

  /** The `data` of the rows found, parsed. */
  private all<T>(sql: string, ...values: SQLInputValue[]): T[] {
    return this.statement(sql)
      .all(...values)
      .map((row) => JSON.parse(String(row.data)) as T);
  }

  private begin(): void {
    if (!this.db.isTransaction) {
      if (this.pending) {
        // Rolled back: the records written in it are not there.
        this.readRecords();
      }
      this.db.exec("BEGIN IMMEDIATE");
      this.pending = true;
    }
  }

  private run(sql: string, ...values: SQLInputValue[]): void {
    this.begin();
    this.statement(sql).run(...values);
  }

  /** Keeps what was written since the last one; throws when it cannot, to be tried again. */
  commit(): void {
    if (this.db.isTransaction) {
      this.db.exec("COMMIT");
    }
    this.pending = false;
  }

  close(): void {
    this.db.close();
  }

  /** The records as kept, their shape the caller's to check. */
  readRecords(): Record<string, unknown> {
    const read = (table: string): Record<string, unknown> => {
      const rows = this.statement(`SELECT key, data FROM ${table}`).all();
      this.written.set(table, new Map(rows.map((row) => [String(row.key), String(row.data)])));
      return Object.fromEntries(rows.map((row) => [String(row.key), JSON.parse(String(row.data)) as unknown]));
    };
    return { ...read("state"), ...Object.fromEntries(RECORD_TABLES.map((table) => [table, read(table)])) };
  }

  /** Writes the records that changed, and deletes those gone. */
  writeRecords(records: ContactsRecords): void {
    this.begin();
    const state = Object.fromEntries(STATE_KEYS.map((key) => [key, records[key]]));
    for (const [table, rows] of [...RECORD_TABLES.map((name) => [name, records[name]] as const), ["state", state] as const]) {
      const written = this.written.get(table) ?? new Map<string, string>();
      this.written.set(table, written);
      for (const [key, record] of Object.entries(rows)) {
        const data = JSON.stringify(record);
        if (written.get(key) !== data) {
          this.run(`INSERT OR REPLACE INTO ${table} (key, data) VALUES (?, ?)`, key, data);
          written.set(key, data);
        }
      }
      for (const key of [...written.keys()]) {
        if (!Object.hasOwn(rows, key)) {
          this.run(`DELETE FROM ${table} WHERE key = ?`, key);
          written.delete(key);
        }
      }
    }
  }

  message(addressId: number, id: string): StoredMessage | undefined {
    return this.all<StoredMessage>("SELECT data FROM messages WHERE address_id = ? AND id = ?", addressId, id)[0];
  }

  /** The address's newest message; undefined without one. */
  newestMessage(addressId: number): StoredMessage | undefined {
    return this.all<StoredMessage>("SELECT data FROM messages WHERE address_id = ? ORDER BY at DESC, id DESC LIMIT 1", addressId)[0];
  }

  /** The address's messages sent since `since`, oldest first. */
  messagesSince(addressId: number, since: number): StoredMessage[] {
    return this.all("SELECT data FROM messages WHERE address_id = ? AND at >= ? ORDER BY at, id", addressId, since);
  }

  /** The address's messages older than its newest `count`. */
  messagesBeyond(addressId: number, count: number): StoredMessage[] {
    return this.all("SELECT data FROM messages WHERE address_id = ? ORDER BY at DESC, id DESC LIMIT -1 OFFSET ?", addressId, count);
  }

  /** The newest `limit` messages of the addresses before `before` (the newest without), newest first, a
   *  mail kept under several of `mails`, the mail addresses among them, once. */
  messagePage(
    addresses: number[],
    mails: number[],
    before: MessageCursor | undefined,
    limit: number,
  ): { addressId: number; message: StoredMessage }[] {
    const { at, id } = before ?? NEWEST;
    return this.statement(PAGE)
      .all({ addresses: JSON.stringify(addresses), mails: JSON.stringify(mails), at, id, limit })
      .map((row) => ({ addressId: Number(row.addressId), message: JSON.parse(String(row.data)) as StoredMessage }));
  }

  putMessage(addressId: number, message: StoredMessage): void {
    this.run(
      "INSERT OR REPLACE INTO messages (address_id, id, at, data) VALUES (?, ?, ?, ?)",
      addressId,
      message.id,
      message.at,
      JSON.stringify(message),
    );
  }

  removeMessage(addressId: number, id: string): void {
    this.run("DELETE FROM messages WHERE address_id = ? AND id = ?", addressId, id);
  }

  removeMessages(addressId: number): void {
    this.run("DELETE FROM messages WHERE address_id = ?", addressId);
  }

  /** The newest `limit` of the contact's notes before `before` (the newest without), newest first. */
  notePage(contactId: number, before: MessageCursor | undefined, limit: number): NoteMessage[] {
    const { at, id } = before ?? NEWEST;
    return this.all(
      "SELECT data FROM notes WHERE contact_id = ? AND (at < ? OR (at = ? AND id < ?)) ORDER BY at DESC, id DESC LIMIT ?",
      contactId,
      at,
      at,
      id,
      limit,
    );
  }

  notes(contactId: number): NoteMessage[] {
    return this.all("SELECT data FROM notes WHERE contact_id = ? ORDER BY at, id", contactId);
  }

  note(contactId: number, id: string): NoteMessage | undefined {
    return this.all<NoteMessage>("SELECT data FROM notes WHERE contact_id = ? AND id = ?", contactId, id)[0];
  }

  putNote(contactId: number, note: NoteMessage): void {
    this.run(
      "INSERT OR REPLACE INTO notes (id, contact_id, at, data) VALUES (?, ?, ?, ?)",
      note.id,
      contactId,
      note.at,
      JSON.stringify(note),
    );
  }

  removeNote(id: string): void {
    this.run("DELETE FROM notes WHERE id = ?", id);
  }

  /** The notes of one contact made another's. */
  moveNotes(fromId: number, intoId: number): void {
    this.run("UPDATE notes SET contact_id = ? WHERE contact_id = ?", intoId, fromId);
  }
}

// The JSON files the contacts were kept in before `contacts.db`, taken into it once and then deleted.
// Everything below goes on 2027-07-01, and with it `Contacts.forgetProject`'s look for `contacts.json`.

/** A file of them, parsed; undefined where there is none or it is no JSON. One that is there but cannot be
 *  read throws, so nothing is imported, and then deleted, without it. */
function jsonOf(file: string): unknown {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function rowsOf(file: string): Record<string, unknown>[] {
  const parsed: unknown = jsonOf(file);
  return Array.isArray(parsed)
    ? parsed.filter((entry): entry is Record<string, unknown> => hasStrings(entry, "id", "text") && typeof entry.at === "number")
    : [];
}

function importJson(dir: string, db: ContactsDb): void {
  const parsed = jsonOf(path.join(dir, "contacts.json"));
  if (!isRecord(parsed)) {
    return;
  }
  const table = (name: string): Record<string, unknown> => (isRecord(parsed[name]) ? parsed[name] : {});
  const addresses = table("addresses");
  const contacts = table("contacts");
  db.writeRecords({
    contacts,
    addresses,
    names: table("names"),
    folders: table("folders"),
    nextId: typeof parsed.nextId === "number" ? parsed.nextId : 1,
    nextAddressId: typeof parsed.nextAddressId === "number" ? parsed.nextAddressId : 1,
    ownEmails: Array.isArray(parsed.ownEmails) ? (parsed.ownEmails as string[]) : [],
  });
  for (const id of Object.keys(addresses)) {
    for (const row of rowsOf(path.join(dir, "messages", `${id}.json`))) {
      if (row.channel === "whatsapp" || row.channel === "mail") {
        db.putMessage(Number(id), row as unknown as StoredMessage);
      }
    }
  }
  for (const id of Object.keys(contacts)) {
    for (const row of rowsOf(path.join(dir, "notes", `${id}.json`))) {
      if (row.channel === "note" && Array.isArray(row.attachments)) {
        db.putNote(Number(id), row as unknown as NoteMessage);
      }
    }
  }
}

function dropJson(dir: string): void {
  for (const name of ["contacts.json", "messages", "notes"]) {
    logFailure("delete the contacts' JSON files", () => fs.rmSync(path.join(dir, name), { recursive: true, force: true }));
  }
}
