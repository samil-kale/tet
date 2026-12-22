import * as fs from "node:fs";
import * as path from "node:path";
import { pipeline } from "node:stream/promises";
import { app, dialog, shell } from "electron";
import { attempt, errorMessage, failure } from "../../shared/errors";
import type { ActionResult } from "../../shared/types/action";
import type { AgentId } from "../../shared/types/agents";
import type {
  AddressAdded,
  ContactEdit,
  MediaSaveResult,
  MessageCursor,
  NewContact,
  NewNote,
  OutgoingMessage,
  PictureSize,
} from "../../shared/types/contacts";
import type { ProjectRef } from "../../shared/types/project";
import {
  addMailAddress,
  createContact,
  createContactIssue,
  editContact,
  mergeContacts,
  sendContactToAgent,
  sendContactToSession,
  updateContact,
  type ContactDeps,
} from "../contact-sessions";
import { logError } from "../util/error-log";
import { isExecutableFile } from "../util/shell-open";
import { handle, on } from "./channels";
import type { IpcDeps } from "./deps";

/** The contacts and their channels (contacts/contacts.ts), and what contact-sessions.ts does of them. */
export function registerContactsIpc({
  contacts,
  settings,
  store,
  tabManagers,
}: Pick<IpcDeps, "contacts" | "settings" | "store" | "tabManagers">): void {
  const deps: ContactDeps = { settings, store, tabManagers, contacts };
  handle("contacts:list", () => contacts.contacts());
  handle("contacts:messages", (_event, contactId: number, before: MessageCursor | undefined, limit: number) =>
    contacts.messages(contactId, before, limit),
  );
  handle("contacts:update", (_event, contactId, change) => attempt(() => updateContact(deps, contactId, change)));
  handle("contacts:merge", (_event, fromId: number, intoId: number) => attempt(() => mergeContacts(deps, fromId, intoId)));
  handle("contacts:detach", (_event, contactId: number, addressId: number) => attempt(() => contacts.detach(contactId, addressId)));
  handle("contacts:add-mail-address", async (_event, contactId: number, email: string): Promise<AddressAdded> => {
    try {
      return { ok: true, ...(await addMailAddress(deps, contactId, email)) };
    } catch (error) {
      return failure(error);
    }
  });
  handle("contacts:create", (_event, contact: NewContact) => createContact(deps, contact));
  handle("contacts:edit", (_event, contactId: number, edit: ContactEdit) => editContact(deps, contactId, edit));
  handle("contacts:send", (_event, contactId: number, message: OutgoingMessage) => attempt(() => contacts.send(contactId, message)));
  handle("contacts:add-note", (_event, contactId: number, note: NewNote) => attempt(() => contacts.addNote(contactId, note)));
  handle("contacts:edit-note", (_event, contactId: number, noteId: string, text: string) =>
    attempt(() => contacts.editNote(contactId, noteId, text)),
  );
  handle("contacts:remove-note", (_event, contactId: number, noteId: string) => attempt(() => contacts.removeNote(contactId, noteId)));
  handle("contacts:react", (_event, contactId: number, messageId: string, emoji: string) =>
    attempt(() => contacts.react(contactId, messageId, emoji)),
  );
  handle("contacts:send-to-agent", (_event, ref: ProjectRef, contactId: number, messageId: string, agentId: AgentId) =>
    sendContactToAgent(deps, ref, contactId, messageId, agentId),
  );
  handle("contacts:send-to-session", (_event, projectId: string, contactId: number, messageId: string) =>
    sendContactToSession(deps, projectId, contactId, messageId),
  );
  handle("contacts:create-issue", (_event, ref: ProjectRef, contactId: number, messageId: string, agentId: AgentId) =>
    createContactIssue(deps, ref, contactId, messageId, agentId),
  );
  on("contacts:mark-read", (_event, contactId: number, at: number) => {
    contacts.markRead(contactId, at).catch((error: unknown) => logError("could not mark a contact read", error));
  });
  handle("contacts:set-done", (_event, contactId: number, messageId: string, done: boolean) =>
    attempt(() => contacts.setDone(contactId, messageId, done)),
  );
  handle("contacts:media", (_event, contactId: number, messageId: string) => contacts.media(contactId, messageId));
  handle("contacts:picture", (_event, addressId: number, size: PictureSize) => contacts.picture(addressId, size));
  /** A contact's file is opened like any other the OS would run: shown in its folder instead. */
  handle("contacts:open-media", async (_event, contactId: number, messageId: string, part?: string): Promise<ActionResult> => {
    try {
      const media = await contacts.fetchMedia(contactId, messageId, part);
      const stat = await fs.promises.stat(media.path);
      if (isExecutableFile(media.path, stat.mode)) {
        shell.showItemInFolder(media.path);
        return { ok: true };
      }
      const error = await shell.openPath(media.path);
      return error ? { ok: false, error } : { ok: true };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  });
  /** Fetched first, then asked where to, in the downloads folder under the sender's file name. Copied
   *  anew rather than by `copyFile`, which would keep the mode the media is kept with, the user's alone. */
  handle("contacts:save-media", async (_event, contactId: number, messageId: string, part?: string): Promise<MediaSaveResult> => {
    try {
      const media = await contacts.fetchMedia(contactId, messageId, part);
      const name = path.basename(media.fileName ?? media.path);
      const picked = await dialog.showSaveDialog({ defaultPath: path.join(app.getPath("downloads"), name) });
      if (picked.canceled || !picked.filePath) {
        return { ok: true };
      }
      await pipeline(fs.createReadStream(media.path), fs.createWriteStream(picked.filePath));
      return { ok: true, saved: path.basename(picked.filePath) };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  });

  const { whatsapp, mail } = contacts;
  handle("whatsapp:status", () => whatsapp.status());
  handle("whatsapp:link", () => whatsapp.link());
  on("whatsapp:cancel-link", () => void whatsapp.cancelLink());
  handle("whatsapp:unlink", () => whatsapp.unlink());

  handle("mail:status", () => mail.status());
  handle("mail:sign-in", (_event, signIn) => mail.signIn(signIn));
  handle("mail:sign-out", () => mail.signOut());
}
