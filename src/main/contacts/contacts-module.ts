import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { makeWASocket } from "baileys";
import type { ImapFlow, ImapFlowOptions } from "imapflow";
import { errorMessage } from "../../shared/errors";
import {
  contactName,
  type Channel,
  type Contact,
  type ContactChange,
  type ContactCreated,
  type ContactEdit,
  type ContactEdited,
  type ContactMessages,
  type MailAttachment,
  type MailSignIn,
  type MessageCursor,
  type NewContact,
  type NewContactField,
  type NewNote,
  type NoteMessage,
  type OutgoingMessage,
  type PictureSize,
  type WhatsAppAccount,
} from "../../shared/types/contacts";
import { ContactStore, isNoteId, noteIdOf, type TypedAddress } from "./contact-store";
import { mailConnection } from "./mail-connection";
import { safeFileName, writeMedia } from "./media-file";
import type { AgentMessage, FetchedMedia, HostEvent, MailConnectResult, PictureAsked, PictureLookup } from "./protocol";
import { whatsappConnection } from "./whatsapp-connection";
import { phoneJidOf } from "./whatsapp-normalize";

/**
 * The contacts and the channels they write on, served in the contacts process (contacts-host.ts):
 * the store (contact-store.ts), the WhatsApp account's connection (whatsapp-connection.ts) and the
 * mail account's (mail-connection.ts). `open` names its folder before any other call. Nothing is sent
 * but what the user writes (`send`) and reacts with (`react`): no read receipt, no presence, nor is a mail marked seen.
 * `makeSocket`, `makeClient` and `makeTransport` stand in for Baileys', ImapFlow and nodemailer in the
 * tests.
 */
export function contactsModule(
  emit: (event: HostEvent) => void,
  makeSocket: typeof makeWASocket = makeWASocket,
  makeClient?: (options: ImapFlowOptions) => ImapFlow,
  makeTransport?: Parameters<typeof mailConnection>[4],
) {
  let dir: string | undefined;
  let store: ContactStore | undefined;

  const storeOf = (): ContactStore => {
    if (!store) {
      throw new Error("The contacts' folder is not open");
    }
    return store;
  };

  const fail = (what: string, error: unknown): void => emit({ type: "error", message: `${what}: ${errorMessage(error)}` });

  const whatsapp = whatsappConnection(
    storeOf,
    () => path.join(dir ?? "", "whatsapp", "auth"),
    (event) => emit({ type: "whatsapp", event }),
    fail,
    makeSocket,
  );
  const mail = mailConnection(storeOf, (event) => emit({ type: "mail", event }), fail, makeClient, makeTransport);

  const found = (contactId: number, messageId: string) => {
    const kept = storeOf().message(contactId, messageId);
    if (!kept) {
      throw new Error("The message is no longer kept");
    }
    return kept;
  };

  const foundNote = (contactId: number, noteId: string): NoteMessage => {
    const note = storeOf().note(contactId, noteId);
    if (!note) {
      throw new Error("The note is no longer kept");
    }
    return note;
  };

  /** Where a note's file is kept, under its own name, as a mail's attachment is. */
  const noteFile = (noteId: string, { part, fileName }: MailAttachment): string =>
    path.join(storeOf().noteDir(noteId), safeFileName(part), safeFileName(fileName ?? `attachment-${part}`));

  /** The number's ids: its own, and its LID asked of WhatsApp where connected, so chats WhatsApp names by
   *  it alone find the contact too. */
  const whatsappIdsOf = async (phone: string): Promise<string[]> => {
    const jid = phoneJidOf(phone);
    const lid = await whatsapp.lidOf(jid).catch((error: unknown) => {
      fail("could not ask WhatsApp for a number's LID", error);
      return undefined;
    });
    return lid === undefined ? [jid] : [jid, lid];
  };

  /** What refuses an address typed that a contact has already. */
  const hasAlready = (addressId: number, channel: Channel): string =>
    `${contactName(storeOf().contact(storeOf().ownerOf(addressId)))} has this ${channel === "mail" ? "address" : "number"} already.`;

  /** A change the user made written at once; a contact they touched has its older mails read, and
   *  one now in a project its recent media fetched. */
  const changed = (): void => {
    storeOf().flush();
    mail.syncSoon();
    whatsapp.fetchMediaSoon();
  };

  return {
    /** Names the folder the contacts are kept in; they are read from there. */
    open(folder: string): void {
      if (dir === folder) {
        return;
      }
      dir = folder;
      store = new ContactStore(
        folder,
        (messages) => emit({ type: "changed", contacts: storeOf().contacts(), messages }),
        (error) => fail("could not write the contacts", error),
      );
    },

    whatsappConnect: (): Promise<void> => whatsapp.connect(),
    whatsappLogout: (): Promise<void> => whatsapp.logout(),
    whatsappWipe: (): Promise<void> => whatsapp.wipe(),
    whatsappAccount: (): WhatsAppAccount | undefined => whatsapp.account(),
    whatsappPicture: (addressId: number, size: PictureSize): PictureLookup => storeOf().picture(addressId, size),
    whatsappPictureUrl: (addressId: number, size: PictureSize): Promise<PictureAsked> => whatsapp.pictureUrl(addressId, size),
    whatsappSavePicture: (addressId: number, size: PictureSize, bytes: Uint8Array, type: string): Promise<void> =>
      whatsapp.savePicture(addressId, size, bytes, type),

    mailConnect: (signIn: MailSignIn, newSenderDays: number): Promise<MailConnectResult> => mail.connect(signIn, newSenderDays),
    mailCheckSending: (signIn: MailSignIn): Promise<void> => mail.checkSending(signIn),
    mailWipe: (): Promise<void> => mail.wipe(),
    mailSetNewSenderDays: (days: number): void => mail.setNewSenderDays(days),

    /** Closes both connections at once, their logins kept, and writes what is pending: each close is
     *  bounded, so this answers within the quit's wait for it (main.ts's `QUIT_TEARDOWN_TIMEOUT_MS`). */
    async disconnect(): Promise<void> {
      await Promise.all([whatsapp.disconnect(), mail.disconnect()]);
      store?.flush();
    },

    contacts: (): Contact[] => storeOf().contacts(),

    /** The contact with the id; undefined for one not kept. */
    contact: (contactId: number): Contact | undefined => storeOf().find(contactId),

    messages: (contactId: number, before: MessageCursor | undefined, limit: number, channel?: Channel): ContactMessages =>
      storeOf().messages(contactId, before, limit, channel),

    updateContact(contactId: number, change: ContactChange): void {
      storeOf().update(contactId, change);
      changed();
    },

    merge(fromId: number, intoId: number): void {
      storeOf().merge(fromId, intoId);
      changed();
    },

    /** Answers the id of the contact the address now is. */
    detach(contactId: number, addressId: number): number {
      const detached = storeOf().detach(contactId, addressId);
      changed();
      return detached;
    },

    /** Answers the contact merged in, where the address was another's. */
    addMailAddress(contactId: number, email: string): { merged?: number } {
      const added = storeOf().addMailAddress(contactId, email);
      changed();
      return added;
    },

    /**
     * A contact the user created (`ContactStore.create`), its mail address and WhatsApp number checked
     * already, "" for none, the number as its digits. Refused at the field whose address another
     * contact has.
     */
    async createContact(contact: NewContact): Promise<ContactCreated> {
      const store = storeOf();
      const jids = contact.phone === "" ? undefined : await whatsappIdsOf(contact.phone);
      const taken = (field: NewContactField, addressId: number | undefined): ContactCreated | undefined =>
        addressId === undefined ? undefined : { ok: false, field, error: hasAlready(addressId, field === "email" ? "mail" : "whatsapp") };
      const refused =
        (contact.email === "" ? undefined : taken("email", store.mailAddressOf(contact.email))) ??
        (jids === undefined ? undefined : taken("phone", store.whatsappAddressOf(jids[0], jids[1])));
      if (refused) {
        return refused;
      }
      const contactId = store.create({
        name: contact.name,
        projects: contact.projects,
        ...(contact.email !== "" && { email: contact.email }),
        ...(jids !== undefined && { whatsapp: { jids, phone: contact.phone } }),
      });
      changed();
      return { ok: true, contactId };
    },

    /** The contact as the user edited it (`ContactStore.edit`), its addresses checked already, a number
     *  as its digits. Refused at the address a contact has already, nothing changed then. */
    async editContact(contactId: number, { addresses, ...change }: ContactEdit): Promise<ContactEdited> {
      const store = storeOf();
      const edits = await Promise.all(
        addresses.map(async ({ id, channel, text }): Promise<{ over?: number; typed: TypedAddress }> => ({
          over: id,
          typed: channel === "mail" ? { channel, email: text } : { channel, jids: await whatsappIdsOf(text), phone: text },
        })),
      );
      for (const [address, { over, typed }] of edits.entries()) {
        const known = store.typedAddressOf(typed);
        if (known !== undefined && known !== over) {
          return { ok: false, address, error: hasAlready(known, typed.channel) };
        }
      }
      store.edit(contactId, change, edits);
      changed();
      return { ok: true };
    },

    markRead(contactId: number, at: number): void {
      storeOf().markRead(contactId, at);
      storeOf().flush();
    },

    setDone(contactId: number, messageId: string, done: boolean): void {
      storeOf().setDone(contactId, messageId, done);
      storeOf().flush();
    },

    /** Sends the user's message to the contact's address; throws where its channel did not take it. */
    async send(contactId: number, message: OutgoingMessage): Promise<void> {
      const address = storeOf()
        .contact(contactId)
        .addresses.find(({ id }) => id === message.addressId);
      if (message.channel === "whatsapp" && address?.channel === "whatsapp") {
        await whatsapp.send(address.id, message.text, message.file);
        storeOf().flush();
      } else if (message.channel === "mail" && address?.channel === "mail") {
        const { text, files, subject, replyTo } = message;
        if (replyTo === undefined) {
          await mail.send({ to: address.email, text, files, subject });
          return;
        }
        const answers = found(contactId, replyTo).message;
        if (answers.channel !== "mail") {
          throw new Error("Only a mail can be replied to");
        }
        await mail.send({ to: address.email, text, files, subject, answers });
      } else {
        throw new Error("The contact no longer has this address");
      }
    },

    /** A note the user posts among the contact's messages, kept here and sent nowhere; answers its id. */
    async addNote(contactId: number, { text, files }: NewNote): Promise<string> {
      storeOf().contact(contactId);
      const typed = text.trim();
      if (typed === "" && files.length === 0) {
        throw new Error("The note is empty");
      }
      const id = noteIdOf(randomUUID());
      const attachments: MailAttachment[] = [];
      try {
        for (const [index, { name, mimetype, dataBase64 }] of files.entries()) {
          const content = Buffer.from(dataBase64, "base64");
          const attachment = { part: String(index + 1), fileName: name, ...(mimetype && { mimetype }), size: content.length };
          await writeMedia(noteFile(id, attachment), content);
          attachments.push(attachment);
        }
        storeOf().addNote(contactId, { channel: "note", id, at: Date.now(), fromMe: true, text: typed, attachments });
      } catch (error) {
        fs.rmSync(storeOf().noteDir(id), { recursive: true, force: true });
        throw error;
      }
      storeOf().flush();
      return id;
    },

    /** The note's text as the user edited it, its files left. */
    editNote(contactId: number, noteId: string, text: string): void {
      const typed = text.trim();
      if (typed === "" && foundNote(contactId, noteId).attachments.length === 0) {
        throw new Error("The note is empty");
      }
      storeOf().editNote(contactId, noteId, typed);
      storeOf().flush();
    },

    removeNote(contactId: number, noteId: string): void {
      storeOf().removeNote(contactId, noteId);
      storeOf().flush();
    },

    /** Sends the user's reaction to the WhatsApp message, "" taking it back; throws where WhatsApp did
     *  not take it. */
    async react(contactId: number, messageId: string, emoji: string): Promise<void> {
      const { addressId, message } = found(contactId, messageId);
      if (message.channel !== "whatsapp") {
        throw new Error("Only a WhatsApp message can be reacted to");
      }
      await whatsapp.react(addressId, message, emoji);
      storeOf().flush();
    },

    forgetProject(projectId: string): void {
      storeOf().forgetProject(projectId);
      storeOf().flush();
    },

    /** A WhatsApp message's media, or a mail's attachment by its `part`, fetched to a file; a note's file
     *  by its `part`, which is kept. */
    async fetchMedia(contactId: number, messageId: string, part?: string): Promise<FetchedMedia> {
      if (isNoteId(messageId)) {
        const attachment = foundNote(contactId, messageId).attachments.find((entry) => entry.part === part);
        if (!attachment) {
          throw new Error("The note has no such file");
        }
        const file = noteFile(messageId, attachment);
        return { path: file, size: fs.statSync(file).size, mimetype: attachment.mimetype ?? "application/octet-stream" };
      }
      const { addressId, message } = found(contactId, messageId);
      return message.channel === "whatsapp"
        ? whatsapp.fetchMedia(addressId, message)
        : mail.fetchAttachment(addressId, message, part ?? "");
    },

    /** What an agent is handed of a message: the contact and the messages it is read with. Its files,
     *  slow to fetch, are asked for apart (`agentFiles`). */
    agentMessage(contactId: number, messageId: string): AgentMessage {
      if (isNoteId(messageId)) {
        return { channel: "note", contact: storeOf().contact(contactId), messages: [foundNote(contactId, messageId)] };
      }
      const { message } = found(contactId, messageId);
      const contact = storeOf().contact(contactId);
      return message.channel === "whatsapp"
        ? { channel: "whatsapp", contact, messages: storeOf().dayUpTo(contactId, messageId) }
        : { channel: "mail", contact, messages: storeOf().threadUpTo(contactId, messageId) };
    },

    /** The paths of a note's files, a WhatsApp message's media or a mail's attachments, fetched for an agent; one that
     *  could not be is left out. */
    async agentFiles(contactId: number, messageId: string): Promise<string[]> {
      if (isNoteId(messageId)) {
        return foundNote(contactId, messageId)
          .attachments.map((attachment) => noteFile(messageId, attachment))
          .filter((file) => fs.existsSync(file));
      }
      const { addressId, message } = found(contactId, messageId);
      if (message.channel === "whatsapp") {
        if (!message.media || message.mediaGone) {
          return [];
        }
        try {
          return [(await whatsapp.fetchMedia(addressId, message)).path];
        } catch (error) {
          fail("could not fetch a message's media for an agent", error);
          return [];
        }
      }
      const paths: string[] = [];
      for (const { part } of message.attachments) {
        try {
          paths.push((await mail.fetchAttachment(addressId, message, part)).path);
        } catch (error) {
          fail("could not fetch a mail's attachment for an agent", error);
        }
      }
      return paths;
    },
  };
}

/** What the contacts process serves. */
export type ContactsModule = ReturnType<typeof contactsModule>;
