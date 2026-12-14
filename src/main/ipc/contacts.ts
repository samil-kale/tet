import * as fs from "node:fs";
import { shell } from "electron";
import { attempt, errorMessage } from "../../shared/errors";
import type { ActionResult } from "../../shared/types/action";
import type { AgentId } from "../../shared/types/agents";
import type { Channel, MessageCursor } from "../../shared/types/contacts";
import type { ProjectRef } from "../../shared/types/project";
import { addMailAddress, mergeContacts, sendContactToAgent, updateContact, type ContactDeps } from "../contact-sessions";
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
  handle("contacts:messages", (_event, contactId: number, before: MessageCursor | undefined, limit: number, channel?: Channel) =>
    contacts.messages(contactId, before, limit, channel),
  );
  handle("contacts:update", (_event, contactId, change) => attempt(() => updateContact(deps, contactId, change)));
  handle("contacts:merge", (_event, fromId: number, intoId: number) => attempt(() => mergeContacts(deps, fromId, intoId)));
  handle("contacts:detach", (_event, contactId: number, addressId: number) => attempt(() => contacts.detach(contactId, addressId)));
  handle("contacts:add-mail-address", (_event, contactId: number, email: string) => addMailAddress(deps, contactId, email));
  handle("contacts:send-to-agent", (_event, ref: ProjectRef, contactId: number, messageId: string, agentId: AgentId) =>
    sendContactToAgent(deps, ref, contactId, messageId, agentId),
  );
  on("contacts:mark-read", (_event, contactId: number, at: number) => {
    contacts.markRead(contactId, at).catch((error: unknown) => logError("could not mark a contact read", error));
  });
  handle("contacts:media", (_event, contactId: number, messageId: string) => contacts.media(contactId, messageId));
  handle("contacts:picture", (_event, addressId: number) => contacts.picture(addressId));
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

  const { whatsapp, mail } = contacts;
  handle("whatsapp:status", () => whatsapp.status());
  handle("whatsapp:link", () => whatsapp.link());
  on("whatsapp:cancel-link", () => void whatsapp.cancelLink());
  handle("whatsapp:unlink", () => whatsapp.unlink());

  handle("mail:status", () => mail.status());
  handle("mail:sign-in", (_event, signIn) => mail.signIn(signIn));
  handle("mail:sign-out", () => mail.signOut());
}
