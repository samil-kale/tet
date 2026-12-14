import * as fs from "node:fs";
import * as path from "node:path";
import { errorMessage } from "../../shared/errors";
import type { NoticeSeverity } from "../../shared/types/app";
import type {
  Channel,
  Contact,
  ContactChange,
  ContactMessages,
  MailStatus,
  MediaResult,
  MessageCursor,
  WhatsAppStatus,
} from "../../shared/types/contacts";
import { logError } from "../util/error-log";
import type { UtilityApi } from "../util/utility-client";
import { contactsClient, type ContactsProcess } from "./contacts-client";
import type { ContactsModule } from "./contacts-module";
import { Mail } from "./mail";
import type { MailAccountStore } from "./mail-accounts";
import type { AgentMessage, FetchedMedia, HostEvent } from "./protocol";
import { WhatsApp } from "./whatsapp";

/** The largest media shown in its tab; a larger one opens in the system's own app. */
export const MAX_SHOWN_MEDIA_BYTES = 20 * 1024 * 1024;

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

  constructor(
    private readonly dir: string,
    accounts: Pick<MailAccountStore, "get" | "password" | "set" | "remove">,
    newSenderDays: () => number,
    private readonly events: ContactsEvents,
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

  async markRead(contactId: number, at: number): Promise<void> {
    await (await this.api()).markRead(contactId, at);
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

  async agentMessage(contactId: number, messageId: string): Promise<AgentMessage> {
    return (await this.api()).agentMessage(contactId, messageId);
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
