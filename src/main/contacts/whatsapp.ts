import * as fs from "node:fs";
import * as path from "node:path";
import { errorMessage } from "../../shared/errors";
import type { ActionResult } from "../../shared/types/action";
import type { NoticeSeverity } from "../../shared/types/app";
import type { WhatsAppAccount, WhatsAppStatus } from "../../shared/types/contacts";
import { logError } from "../util/error-log";
import type { ContactsProcess } from "./contacts-client";
import type { CloseReason, WhatsAppEvent } from "./protocol";
import { Reconnect } from "./reconnect";

/** How long a new link waits for the phone to say it handed over its chats before it counts as done. */
const SYNC_TIMEOUT_MS = 2 * 60 * 1000;

/** What the WhatsApp account tells the window. */
export interface WhatsAppEvents {
  status: (status: WhatsAppStatus) => void;
  notice: (severity: NoticeSeverity, message: string) => void;
}

/**
 * The linked WhatsApp account, connected in the contacts process (whatsapp-connection.ts), its keys in
 * `authDir`: linking, staying connected, unlinking. Connected at start where a link is kept, and again
 * after every connection lost or a process gone, waiting longer each time; never after the phone
 * unlinked it or another client took its place. What the user is told names no contact and no message.
 */
export class WhatsApp {
  private current: WhatsAppStatus = { state: "unlinked" };
  private readonly reconnect = new Reconnect(
    () => void this.connect(),
    () => this.events.notice("warning", "WhatsApp cannot connect; TET keeps trying"),
  );
  private syncTimer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;

  constructor(
    private readonly process: ContactsProcess,
    private readonly authDir: string,
    private readonly events: WhatsAppEvents,
  ) {}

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
    return fs.existsSync(path.join(this.authDir, "creds.json"));
  }

  /** Connects where a link is kept; nothing starts otherwise. */
  start(): void {
    if (this.keysKept()) {
      this.setStatus({ state: "linked", connected: false });
      void this.connect();
    }
  }

  private async connect(): Promise<void> {
    this.reconnect.cancel();
    try {
      await (await this.process.api()).whatsappConnect();
    } catch (error) {
      logError("could not connect to WhatsApp", error);
      this.connectLater();
    }
  }

  /** Connects again after a wait that grows with each failure in a row. */
  private connectLater(): void {
    if (this.stopped || this.current.state === "unlinked" || this.current.state === "linking") {
      return;
    }
    this.reconnect.later();
  }

  onEvent(event: WhatsAppEvent): void {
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
    }
  }

  /** Connected; right after a scan the phone hands over its chats first. */
  private connected(account: WhatsAppAccount, newLogin: boolean): void {
    this.reconnect.succeeded();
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

  /** The contacts process ended unasked: connected again where linked. */
  onExit(): void {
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
      await (await this.process.api()).whatsappWipe();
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
      const api = await this.process.api();
      await api.whatsappWipe();
      this.setStatus({ state: "linking" });
      await api.whatsappConnect();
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
      const api = await this.process.api();
      await api.whatsappLogout();
      await api.whatsappWipe();
      this.setStatus({ state: "unlinked" });
      return { ok: true };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  /** At quit: nothing connects again. */
  stop(): void {
    this.stopped = true;
    this.reconnect.cancel();
    if (this.syncTimer) {
      clearTimeout(this.syncTimer);
    }
  }
}
