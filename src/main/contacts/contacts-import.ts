import * as fs from "node:fs";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { NoteMessage } from "../../shared/types/contacts";
import { logFailure } from "../util/json-file";
import { ContactFiles, STATE_FILE, type ContactsRecords } from "./contact-files";
import type { StoredMessage } from "./protocol";

// The SQLite database the contacts were kept in before their files, taken into them once and then kept
// beside them as a backup. This file goes on 2027-07-01, and with it `Contacts.forgetProject`'s look for
// `contacts.db`.

const DATABASE = "contacts.db";
const BACKUP = "contacts.db.bak";

/** Nothing to do once the files are whole (`STATE_FILE`): a database beside them is then an older TET's, or
 *  another machine's. One cut short before is done again, the same ids giving the same files. */
export function importDatabase(dir: string): void {
  const file = path.join(dir, DATABASE);
  if (!fs.existsSync(file) || fs.existsSync(path.join(dir, STATE_FILE))) {
    return;
  }
  const files = new ContactFiles(dir);
  const db = new DatabaseSync(file, { timeout: 5000 });
  try {
    if (db.prepare("PRAGMA user_version").get()?.user_version !== 1) {
      // Made, but never written.
      return;
    }
    const table = (name: string): Record<string, unknown> =>
      Object.fromEntries(
        db
          .prepare(`SELECT key, data FROM ${name}`)
          .all()
          .map((row) => [String(row.key), JSON.parse(String(row.data)) as unknown]),
      );
    for (const row of db.prepare("SELECT address_id, data FROM messages").all()) {
      files.putMessage(Number(row.address_id), JSON.parse(String(row.data)) as StoredMessage);
    }
    for (const row of db.prepare("SELECT contact_id, data FROM notes").all()) {
      files.putNote(Number(row.contact_id), JSON.parse(String(row.data)) as NoteMessage);
    }
    files.commit({
      contacts: table("contacts") as ContactsRecords["contacts"],
      addresses: table("addresses"),
      names: table("names"),
      folders: table("folders"),
      ownEmails: (table("state").ownEmails ?? []) as string[],
    });
  } finally {
    db.close();
  }
  logFailure("set the contacts' database aside", () => fs.renameSync(file, path.join(dir, BACKUP)));
}

/** The backup holds messages a channel's sign-out promises gone. */
export function dropDatabaseBackup(dir: string): void {
  fs.rmSync(path.join(dir, BACKUP), { force: true });
}
