import * as fs from "node:fs";
import * as path from "node:path";
import { errorMessage } from "../../shared/errors";
import type { NoticeSeverity } from "../../shared/types/app";
import type {
  Channel,
  Contact,
  ContactChange,
  ContactCreated,
  ContactEdit,
  ContactEdited,
  ContactMessages,
  MailStatus,
  MediaResult,
  MessageCursor,
  NewContact,
  NewNote,
  OutgoingFile,
  OutgoingMessage,
  PictureSize,
  WhatsAppStatus,
} from "../../shared/types/contacts";
import { logError } from "../util/error-log";
import { fetchHttpsImage, imageOf } from "../util/image-response";
import type { UtilityApi } from "../util/utility-client";
import { contactsClient, type ContactsProcess } from "./contacts-client";
import type { ContactsModule } from "./contacts-module";
import { Mail } from "./mail";
import type { MailAccountStore } from "./mail-accounts";
import type { AgentMessage, FetchedMedia, HostEvent } from "./protocol";
import { WhatsApp } from "./whatsapp";

/** The largest media shown in its tab; a larger one opens in the system's own app. */
export const MAX_SHOWN_MEDIA_BYTES = 20 * 1024 * 1024;

/** The most the files of one message or note may come to, held in memory on their way. */
const MAX_SENT_BYTES = 100 * 1024 * 1024;

/** The largest profile picture taken: the small one WhatsApp hands out is a few kilobytes, the large
 *  one well below it too. */
const MAX_PICTURE_BYTES = 1024 * 1024;

/** One address's picture of one size, as `Contacts` holds what it asks for. */
function pictureKey(addressId: number, size: PictureSize): string {
  return `${addressId} ${size}`;
}

/** Refuses files over `MAX_SENT_BYTES` in sum, as too large to `what`. */
function checkSize(files: readonly OutgoingFile[], what: string): void {
  if (files.reduce((size, file) => size + Buffer.byteLength(file.dataBase64, "base64"), 0) > MAX_SENT_BYTES) {
    throw new Error(files.length === 1 ? `The file is too large to ${what}` : `The files are too large to ${what}`);
  }
}

/** What the contacts and their channels tell the window. */
export interface ContactsEvents {
  changed: (change: { contacts: Contact[]; messages: number[] }) => void;
  whatsappStatus: (status: WhatsAppStatus) => void;
  mailStatus: (status: MailStatus) => void;
  notice: (severity: NoticeSeverity, message: string) => void;
}

/**
 * The contacts and the channels they write on, kept in `~/.tet/contacts` (`dir`) by a process of its
 * own (contacts-module.ts), started on the first call and again after it ended: WhatsApp and the mail
 * account each connect it (`whatsapp`, `mail`), and everything of the contacts themselves is asked of
 * it here.
 */
export class Contacts implements ContactsProcess {
  readonly whatsapp: WhatsApp;
  readonly mail: Mail;
  private readonly client: ReturnType<typeof contactsClient>;
  private opened: Promise<void> | undefined;
  private stopped = false;
  /** The profile pictures being asked for, each once however many rows show its address, by
   *  `pictureKey`. */
  private readonly pictures = new Map<string, Promise<string | null>>();
  /** Asking WhatsApp, one picture after the other. */
  private pictureQueue: Promise<unknown> = Promise.resolve();
  /** The pictures that could not be fetched, by `pictureKey`: not asked for again until a restart. */
  private readonly picturesFailed = new Set<string>();

  /** `fetchImage` fetches a picture WhatsApp names, through `net`; a stand-in in the tests. */
  constructor(
    private readonly dir: string,
    accounts: Pick<MailAccountStore, "get" | "password" | "set" | "remove">,
    newSenderDays: () => number,
    private readonly events: ContactsEvents,
    private readonly fetchImage: (url: string) => Promise<Response | undefined> = (url) => fetchHttpsImage(url),
  ) {
    this.client = contactsClient({ onEvent: (event) => this.onEvent(event), onExit: () => this.onExit() });
    this.whatsapp = new WhatsApp(this, path.join(dir, "whatsapp", "auth"), { status: events.whatsappStatus, notice: events.notice });
    this.mail = new Mail(this, accounts, newSenderDays, { status: events.mailStatus, notice: events.notice });
  }

  /** The process, its folder named first; started again after it ended. */
  async api(): Promise<UtilityApi<ContactsModule>> {
    const api = this.client.api;
    this.opened ??= api.open(this.dir).catch((error: unknown) => {
      this.opened = undefined;
      throw error;
    });
    await this.opened;
    return api;
  }

  /** Connects the channels with a login kept. */
  start(): void {
    this.whatsapp.start();
    this.mail.start();
  }

  private onEvent(event: HostEvent): void {
    switch (event.type) {
      case "whatsapp":
        this.whatsapp.onEvent(event.event);
        break;
      case "mail":
        this.mail.onEvent(event.event);
        break;
      case "changed":
        this.events.changed({ contacts: event.contacts, messages: event.messages });
        break;
      case "error":
        logError(event.message);
        break;
    }
  }

  /** The process ended unasked: each channel connects again where it was. */
  private onExit(): void {
    this.opened = undefined;
    if (!this.stopped) {
      this.whatsapp.onExit();
      this.mail.onExit();
    }
  }

  async contacts(): Promise<Contact[]> {
    return (await this.api()).contacts();
  }

  async contact(contactId: number): Promise<Contact | undefined> {
    return (await this.api()).contact(contactId);
  }

  async messages(contactId: number, before: MessageCursor | undefined, limit: number, channel?: Channel): Promise<ContactMessages> {
    return (await this.api()).messages(contactId, before, limit, channel);
  }

  async updateContact(contactId: number, change: ContactChange): Promise<void> {
    await (await this.api()).updateContact(contactId, change);
  }

  async merge(fromId: number, intoId: number): Promise<void> {
    await (await this.api()).merge(fromId, intoId);
  }

  async detach(contactId: number, addressId: number): Promise<number> {
    return (await this.api()).detach(contactId, addressId);
  }

  async addMailAddress(contactId: number, email: string): Promise<{ merged?: number }> {
    return (await this.api()).addMailAddress(contactId, email);
  }

  async createContact(contact: NewContact): Promise<ContactCreated> {
    return (await this.api()).createContact(contact);
  }

  async editContact(contactId: number, edit: ContactEdit): Promise<ContactEdited> {
    return (await this.api()).editContact(contactId, edit);
  }

  async markRead(contactId: number, at: number): Promise<void> {
    await (await this.api()).markRead(contactId, at);
  }

  async setDone(contactId: number, messageId: string, done: boolean): Promise<void> {
    await (await this.api()).setDone(contactId, messageId, done);
  }

  /** Sends the user's message to the contact's address; throws where its channel did not take it. */
  async send(contactId: number, message: OutgoingMessage): Promise<void> {
    checkSize(message.channel === "mail" ? message.files : message.file ? [message.file] : [], "send");
    await (await this.api()).send(contactId, message);
  }

  /** Posts the user's note among the contact's messages, sent nowhere; answers its id. */
  async addNote(contactId: number, note: NewNote): Promise<string> {
    checkSize(note.files, "keep");
    return (await this.api()).addNote(contactId, note);
  }

  async editNote(contactId: number, noteId: string, text: string): Promise<void> {
    await (await this.api()).editNote(contactId, noteId, text);
  }

  async removeNote(contactId: number, noteId: string): Promise<void> {
    await (await this.api()).removeNote(contactId, noteId);
  }

  /** Sends the user's reaction to the WhatsApp message, "" taking it back; throws where WhatsApp did not
   *  take it. */
  async react(contactId: number, messageId: string, emoji: string): Promise<void> {
    await (await this.api()).react(contactId, messageId, emoji);
  }

  /** A removed project taken off every contact; nothing to do where no contact was ever kept. */
  async forgetProject(projectId: string): Promise<void> {
    if (fs.existsSync(path.join(this.dir, "contacts.json"))) {
      await (await this.api()).forgetProject(projectId);
    }
  }

  async fetchMedia(contactId: number, messageId: string, part?: string): Promise<FetchedMedia> {
    return (await this.api()).fetchMedia(contactId, messageId, part);
  }

  /** A WhatsApp message's media to show in its tab: its data URL, or too large for one. */
  async media(contactId: number, messageId: string): Promise<MediaResult> {
    try {
      const media = await this.fetchMedia(contactId, messageId);
      if (media.size > MAX_SHOWN_MEDIA_BYTES) {
        return { ok: true, tooLarge: true };
      }
      const content = await fs.promises.readFile(media.path);
      return { ok: true, dataUrl: `data:${media.mimetype};base64,${content.toString("base64")}` };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  /**
   * A WhatsApp address's profile picture of `size` as a data URL: the one kept, else asked of
   * WhatsApp, one picture after the other, fetched here and kept by the process. Null where there is
   * none to show, WhatsApp is not connected to ask (asked again on the next call), or it could not be
   * fetched (not asked for again until a restart).
   */
  picture(addressId: number, size: PictureSize): Promise<string | null> {
    const key = pictureKey(addressId, size);
    if (this.picturesFailed.has(key)) {
      return Promise.resolve(null);
    }
    let asked = this.pictures.get(key);
    if (!asked) {
      asked = this.pictureOf(addressId, size)
        .catch((error: unknown) => {
          this.picturesFailed.add(key);
          logError("could not fetch a WhatsApp profile picture", error);
          return null;
        })
        .finally(() => this.pictures.delete(key));
      this.pictures.set(key, asked);
    }
    return asked;
  }

  private async pictureOf(addressId: number, size: PictureSize): Promise<string | null> {
    const api = await this.api();
    const lookup = await api.whatsappPicture(addressId, size);
    if ("kept" in lookup) {
      const content = await fs.promises.readFile(lookup.kept.path);
      return `data:${lookup.kept.type};base64,${content.toString("base64")}`;
    }
    if ("none" in lookup) {
      return null;
    }
    const asked = this.pictureQueue.then(() => this.fetchPicture(api, addressId, size));
    this.pictureQueue = asked.catch(() => undefined);
    return asked;
  }

  private async fetchPicture(api: UtilityApi<ContactsModule>, addressId: number, size: PictureSize): Promise<string | null> {
    const asked = await api.whatsappPictureUrl(addressId, size);
    if (!("url" in asked)) {
      return null;
    }
    const response = await this.fetchImage(asked.url);
    const image = response && (await imageOf(response, MAX_PICTURE_BYTES));
    if (!image) {
      throw new Error("WhatsApp's picture is no image TET takes");
    }
    await api.whatsappSavePicture(addressId, size, image.bytes, image.type);
    return `data:${image.type};base64,${image.bytes.toString("base64")}`;
  }

  async agentMessage(contactId: number, messageId: string): Promise<AgentMessage> {
    return (await this.api()).agentMessage(contactId, messageId);
  }

  async agentFiles(contactId: number, messageId: string): Promise<string[]> {
    return (await this.api()).agentFiles(contactId, messageId);
  }

  /** At quit: what is pending written, the connections closed, the process ended. */
  async stop(): Promise<void> {
    this.stopped = true;
    this.whatsapp.stop();
    this.mail.stop();
    if (this.opened) {
      try {
        await this.client.api.disconnect();
      } catch (error) {
        logError("could not close the contacts' connections", error);
      }
    }
    this.client.stop();
  }
}
