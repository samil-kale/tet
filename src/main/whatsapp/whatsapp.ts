import * as fs from "node:fs";
import * as path from "node:path";
import { errorMessage } from "../../shared/errors";
import type { ActionResult } from "../../shared/types/action";
import type { NoticeSeverity } from "../../shared/types/app";
import type {
  ChatContact,
  ChatContactChange,
  ChatMediaResult,
  ChatMessages,
  WhatsAppAccount,
  WhatsAppStatus,
} from "../../shared/types/chats";
import { logError } from "../util/error-log";
import type { UtilityApi } from "../util/utility-client";
import type { AgentChat, CloseReason, FetchedMedia, HostEvent } from "./protocol";
import { whatsappClient } from "./whatsapp-client";
import type { WhatsAppModule } from "./whatsapp-module";

/** The largest media shown in its chat; a larger one opens in the system's own app. */
export const MAX_SHOWN_MEDIA_BYTES = 20 * 1024 * 1024;

/** The first wait before connecting again, doubled per failure up to `MAX_RETRY_MS`. */
const FIRST_RETRY_MS = 1000;
const MAX_RETRY_MS = 5 * 60 * 1000;

/** Failures in a row after which the user is told the connection is down. */
const FAILURES_TOLD = 5;

/** How long a new link waits for the phone to say it handed over its chats before it counts as done. */
const SYNC_TIMEOUT_MS = 2 * 60 * 1000;

/** What the WhatsApp account tells the window. */
export interface WhatsAppEvents {
  status: (status: WhatsAppStatus) => void;
  changed: (change: { contacts: ChatContact[]; chats: number[] }) => void;
  notice: (severity: NoticeSeverity, message: string) => void;
}

/**
 * The linked WhatsApp account, kept in `~/.tet/whatsapp` (`dir`) by a process of its own
 * (whatsapp-module.ts): linking, staying connected, unlinking. Connected at start where a link is
 * kept, and again after every connection lost or a process gone, waiting longer each time; never
 * after the phone unlinked it or another client took its place. What the user is told names no
 * contact and no message.
 */
export class WhatsApp {
  private current: WhatsAppStatus = { state: "unlinked" };
  private readonly client: ReturnType<typeof whatsappClient>;
  private opened: Promise<void> | undefined;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private syncTimer: ReturnType<typeof setTimeout> | undefined;
  private failures = 0;
  private stopped = false;

  constructor(
    private readonly dir: string,
    private readonly events: WhatsAppEvents,
  ) {
    this.client = whatsappClient({ onEvent: (event) => this.onEvent(event), onExit: () => this.onExit() });
  }

  status(): WhatsAppStatus {
    return this.current;
  }

  private setStatus(status: WhatsAppStatus): void {
    this.current = status;
    if (status.state !== "syncing" && this.syncTimer) {
      clearTimeout(this.syncTimer);
      this.syncTimer = undefined;
    }
    this.events.status(status);
  }

  /** Whether a link is kept: the keys Baileys saved once the phone scanned a code. */
  private keysKept(): boolean {
    return fs.existsSync(path.join(this.dir, "auth", "creds.json"));
  }

  /** The process, its folder named first; started again after it ended. */
  private async api(): Promise<UtilityApi<WhatsAppModule>> {
    const api = this.client.api;
    this.opened ??= api.open(this.dir).catch((error: unknown) => {
      this.opened = undefined;
      throw error;
    });
    await this.opened;
    return api;
  }

  /** Connects where a link is kept; nothing starts otherwise. */
  start(): void {
    if (this.keysKept()) {
      this.setStatus({ state: "linked", connected: false });
      void this.connect();
    }
  }

  private async connect(): Promise<void> {
    if (this.retry) {
      clearTimeout(this.retry);
      this.retry = undefined;
    }
    try {
      await (await this.api()).connect();
    } catch (error) {
      logError("could not connect to WhatsApp", error);
      this.connectLater();
    }
  }

  /** Connects again after a wait that grows with each failure in a row. */
  private connectLater(): void {
    if (this.stopped || this.retry || this.current.state === "unlinked" || this.current.state === "linking") {
      return;
    }
    this.failures++;
    if (this.failures === FAILURES_TOLD) {
      this.events.notice("warning", "WhatsApp cannot connect; TET keeps trying");
    }
    const wait = Math.min(FIRST_RETRY_MS * 2 ** (this.failures - 1), MAX_RETRY_MS);
    this.retry = setTimeout(() => {
      this.retry = undefined;
      void this.connect();
    }, wait);
  }

  private onEvent(event: HostEvent): void {
    switch (event.type) {
      case "qr":
        this.setStatus({ state: "linking", qr: event.qr });
        break;
      case "open":
        this.connected(event.account, event.newLogin);
        break;
      case "synced":
        if (this.current.state === "syncing") {
          this.setStatus({ state: "linked", account: this.current.account, connected: true });
        }
        break;
      case "close":
        this.closed(event.reason);
        break;
      case "changed":
        this.events.changed({ contacts: event.contacts, chats: event.chats });
        break;
      case "error":
        logError(event.message);
        break;
    }
  }

  /** Connected; right after a scan the phone hands over its chats first. */
  private connected(account: WhatsAppAccount, newLogin: boolean): void {
    this.failures = 0;
    if (newLogin || this.current.state === "syncing") {
      this.setStatus({ state: "syncing", account });
      this.syncTimer ??= setTimeout(() => {
        this.syncTimer = undefined;
        if (this.current.state === "syncing") {
          this.setStatus({ state: "linked", account: this.current.account, connected: true });
        }
      }, SYNC_TIMEOUT_MS);
    } else {
      this.setStatus({ state: "linked", account, connected: true });
    }
  }

  private closed(reason: CloseReason): void {
    if (this.stopped) {
      return;
    }
    const linking = this.current.state === "linking";
    switch (reason) {
      case "restartRequired":
        // Asked for right after a code was scanned: the link is made, the connection restarts.
        void this.connect();
        return;
      case "loggedOut":
      case "mismatch":
        void this.forget(linking ? undefined : "WhatsApp was unlinked on the phone");
        return;
      case "replaced":
        this.setStatus({ state: "linked", ...this.accountOf(), connected: false });
        this.events.notice("warning", "Another client took over TET's WhatsApp connection; TET reads again at its next start");
        return;
      case "lost":
        if (linking) {
          // The phone scanned none of the codes in time.
          this.setStatus({ state: "linking", expired: true });
        } else {
          this.setStatus({ state: "linked", ...this.accountOf(), connected: false });
          this.connectLater();
        }
        return;
    }
  }

  private accountOf(): { account?: WhatsAppAccount } {
    return "account" in this.current && this.current.account ? { account: this.current.account } : {};
  }

  /** The process ended unasked: started again where linked. */
  private onExit(): void {
    this.opened = undefined;
    if (this.stopped) {
      return;
    }
    if (this.current.state === "linking") {
      this.setStatus({ state: "linking", expired: true });
    } else if (this.current.state !== "unlinked") {
      this.setStatus({ state: "linked", ...this.accountOf(), connected: false });
      this.connectLater();
    }
  }

  /** The keys and chats deleted, nothing linked; `told` says why, where the user did not ask. */
  private async forget(told: string | undefined): Promise<void> {
    try {
      await (await this.api()).wipe();
    } catch (error) {
      logError("could not delete WhatsApp's link", error);
    }
    this.setStatus({ state: "unlinked" });
    if (told) {
      this.events.notice("info", told);
    }
  }

  /** Starts linking: codes for the phone to scan arrive in the status. Again for new codes. */
  async link(): Promise<ActionResult> {
    if (this.current.state !== "unlinked" && !(this.current.state === "linking" && this.current.expired)) {
      return { ok: false, error: "WhatsApp is linked already" };
    }
    try {
      const api = await this.api();
      await api.wipe();
      this.setStatus({ state: "linking" });
      await api.connect();
      return { ok: true };
    } catch (error) {
      this.setStatus({ state: "unlinked" });
      return { ok: false, error: errorMessage(error) };
    }
  }

  /** Stops linking before the phone scanned a code. */
  async cancelLink(): Promise<void> {
    if (this.current.state === "linking") {
      await this.forget(undefined);
    }
  }

  /** Removes TET from the phone's linked devices and deletes the keys and chats; the contacts stay. */
  async unlink(): Promise<ActionResult> {
    try {
      const api = await this.api();
      await api.logout();
      await api.wipe();
      this.setStatus({ state: "unlinked" });
      return { ok: true };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  async contacts(): Promise<ChatContact[]> {
    return (await this.api()).contacts();
  }

  async messages(contactId: number, before: number | undefined, limit: number): Promise<ChatMessages> {
    return (await this.api()).messages(contactId, before, limit);
  }

  async updateContact(contactId: number, change: ChatContactChange): Promise<void> {
    await (await this.api()).updateContact(contactId, change);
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

  async fetchMedia(contactId: number, messageId: string): Promise<FetchedMedia> {
    return (await this.api()).fetchMedia(contactId, messageId);
  }

  /** A message's media to show in its chat: its data URL, or too large for one. */
  async media(contactId: number, messageId: string): Promise<ChatMediaResult> {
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

  async agentChat(contactId: number, messageId: string): Promise<AgentChat> {
    return (await this.api()).agentChat(contactId, messageId);
  }

  /** At quit: what is pending written, the connection closed, the process ended. */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.retry) {
      clearTimeout(this.retry);
    }
    if (this.syncTimer) {
      clearTimeout(this.syncTimer);
    }
    if (this.opened) {
      try {
        await this.client.api.disconnect();
      } catch (error) {
        logError("could not close WhatsApp's connection", error);
      }
    }
    this.client.stop();
  }
}
