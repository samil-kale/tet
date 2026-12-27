import { failure } from "../../shared/errors";
import type { ActionResult } from "../../shared/types/action";
import type { NoticeSeverity } from "../../shared/types/app";
import { isEmailAddress, type MailAccount, type MailSignIn, type MailStatus } from "../../shared/types/contacts";
import { logError } from "../util/error-log";
import type { ContactsProcess } from "./contacts-client";
import { accountOf, type MailAccountStore } from "./mail-accounts";
import type { MailEvent } from "./protocol";
import { Reconnect } from "./reconnect";

export interface MailEvents {
  status: (status: MailStatus) => void;
  notice: (severity: NoticeSeverity, message: string) => void;
}

/** What signing in checks of each field before asking the server. */
function signInRefusal({ email, host, port, smtpHost, smtpPort, password }: MailSignIn): string | undefined {
  if (!isEmailAddress(email.trim())) {
    return "Enter the email address.";
  }
  if (!host.trim()) {
    return "Enter the IMAP server.";
  }
  if (!smtpHost.trim()) {
    return "Enter the SMTP server.";
  }
  if ([port, smtpPort].some((entry) => !Number.isInteger(entry) || entry < 1 || entry > 65535)) {
    return "Enter a port between 1 and 65535.";
  }
  return password === "" ? "Enter the app password." : undefined;
}

/**
 * The mail account, read and sent from in the contacts process (mail-connection.ts), kept in
 * `accounts`. Connected at start where an account is kept, and again after every connection lost or a
 * process gone, waiting longer each time; never after the server refused the password, until the user
 * signs in again. What the user is told names no contact and no mail.
 */
export class Mail {
  private current: MailStatus = { state: "signedOut" };
  private readonly reconnect = new Reconnect(
    () => void this.connect(),
    () => this.events.notice("warning", "Email cannot connect; TET keeps trying"),
  );
  private stopped = false;

  constructor(
    private readonly process: ContactsProcess,
    private readonly accounts: Pick<MailAccountStore, "get" | "password" | "set" | "remove">,
    /** How far back a new sender's mails are taken (`ContactsSettings`). */
    private readonly newSenderDays: () => number,
    private readonly events: MailEvents,
  ) {}

  status(): MailStatus {
    return this.current;
  }

  private setStatus(status: MailStatus): void {
    this.current = status;
    this.events.status(status);
  }

  private signedIn(account: MailAccount, fields: { connected: boolean; folders?: string[]; refused?: true }): void {
    const folders = fields.folders ?? (this.current.state === "signedIn" ? this.current.folders : []);
    this.setStatus({ state: "signedIn", account, connected: fields.connected, folders, ...(fields.refused && { refused: true }) });
  }

  /** Connects where an account is kept. */
  start(): void {
    const account = this.accounts.get();
    if (account) {
      this.signedIn(account, { connected: false });
      void this.connect();
    }
  }

  private async connect(): Promise<void> {
    this.reconnect.cancel();
    const account = this.accounts.get();
    if (!account || this.stopped) {
      return;
    }
    const password = await this.accounts.password();
    if (password === undefined) {
      this.refused(account, "TET can no longer read the mail password; sign in again");
      return;
    }
    try {
      const result = await (await this.process.api()).mailConnect({ ...account, password }, this.newSenderDays());
      if (result.ok) {
        this.reconnect.succeeded();
        this.signedIn(account, { connected: true, folders: result.folders });
      } else if (result.refused) {
        this.refused(account, "The mail server refused the password; sign in again");
      } else {
        logError(`could not connect to the mail server: ${result.error}`);
        this.connectLater();
      }
    } catch (error) {
      logError("could not connect to the mail server", error);
      this.connectLater();
    }
  }

  /** Refused for good, told once: nothing connects again until the user signs in. */
  private refused(account: MailAccount, told: string): void {
    this.signedIn(account, { connected: false, refused: true });
    this.events.notice("warning", told);
  }

  /** Connects again after a wait that grows with each failure in a row. */
  private connectLater(): void {
    if (this.stopped || this.current.state !== "signedIn" || this.current.refused) {
      return;
    }
    this.reconnect.later();
  }

  onEvent(event: MailEvent): void {
    if (event.type === "copyFailed") {
      this.events.notice("warning", "The email was sent, but could not be saved to the sent mail");
    } else if (this.current.state === "signedIn") {
      this.signedIn(this.current.account, { connected: false });
      this.connectLater();
    }
  }

  /** The contacts process ended unasked. */
  onExit(): void {
    if (!this.stopped && this.current.state === "signedIn" && !this.current.refused) {
      this.signedIn(this.current.account, { connected: false });
      this.connectLater();
    }
  }

  /** Signs in at once, as a host's account does: kept once both servers took the login, refused with
   *  the server's own words where one did not; the one that sends is asked first, so nothing is read
   *  of an account refused. */
  async signIn(signIn: MailSignIn): Promise<ActionResult> {
    const fields = { ...signIn, email: signIn.email.trim(), host: signIn.host.trim(), smtpHost: signIn.smtpHost.trim() };
    const refusal = signInRefusal(fields);
    if (refusal) {
      return { ok: false, error: refusal };
    }
    try {
      const api = await this.process.api();
      await api.mailCheckSending(fields);
      const before = this.accounts.get();
      if (before && (before.email.toLowerCase() !== fields.email.toLowerCase() || before.host !== fields.host)) {
        // Another account's mails, and how far its folders were read, count for nothing in this one.
        await api.mailWipe();
      }
      const result = await api.mailConnect(fields, this.newSenderDays());
      if (!result.ok) {
        return { ok: false, error: result.error };
      }
      const account = accountOf(fields);
      try {
        await this.accounts.set(account, fields.password);
      } catch (error) {
        await api.mailWipe();
        return failure(error);
      }
      this.reconnect.succeeded();
      this.signedIn(account, { connected: true, folders: result.folders });
      return { ok: true };
    } catch (error) {
      return failure(error);
    }
  }

  /** Signs out at once: the account forgotten, its mails deleted; the contacts stay. */
  async signOut(): Promise<ActionResult> {
    try {
      this.reconnect.cancel();
      await (await this.process.api()).mailWipe();
      this.accounts.remove();
      this.setStatus({ state: "signedOut" });
      return { ok: true };
    } catch (error) {
      return failure(error);
    }
  }

  /** New senders are taken that far back, now or as it connects again. */
  newSenderDaysChanged(): void {
    if (this.current.state === "signedIn" && this.current.connected) {
      void this.process
        .api()
        .then((api) => api.mailSetNewSenderDays(this.newSenderDays()))
        .catch((error: unknown) => logError("could not hand the mail account its setting", error));
    }
  }

  /** At quit: nothing connects again. */
  stop(): void {
    this.stopped = true;
    this.reconnect.cancel();
  }
}
