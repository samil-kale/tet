import { useEffect, useState } from "react";
import type { MailAccount, MailStatus } from "../../shared/types/contacts";
import { NEW_SENDER_DAYS } from "../../shared/types/settings";
import { confirmed, refusal } from "../ui/Dialog";
import { DialogError, FieldColumn, FieldGroup, FieldRow, TextField } from "../ui/Field";
import { useBusy } from "../ui/use-busy";

/** The port IMAP takes over TLS, which TET signs in on unless told otherwise. */
const IMAP_PORT = 993;

interface MailSettingsProps {
  status: MailStatus;
  /** How far back a new sender makes a contact, as the dialog holds it until Save. */
  newSenderDays: number;
  onNewSenderDays: (days: number) => void;
  /** What the typed days are refused for, for the dialog's tab and Save; undefined once they are taken. */
  onMark: (mark: string | undefined) => void;
  /** Signing in or out runs: the dialog holds its tabs and Cancel until it is done. */
  onBusy: (busy: boolean) => void;
}

/** A count of days within `NEW_SENDER_DAYS`, else what refuses it. */
function daysOf(text: string): number | string {
  const days = Number(text.trim());
  return /^\d+$/.test(text.trim()) && days >= NEW_SENDER_DAYS.min && days <= NEW_SENDER_DAYS.max
    ? days
    : `Enter a number of days from ${NEW_SENDER_DAYS.min} to ${NEW_SENDER_DAYS.max}.`;
}

/** The fields signing in asks for, filled with the account where one was refused. */
function SignInForm({ account, onBusy }: { account: MailAccount | undefined; onBusy: (busy: boolean) => void }) {
  const [host, setHost] = useState(account?.host ?? "");
  const [port, setPort] = useState(String(account?.port ?? IMAP_PORT));
  const [email, setEmail] = useState(account?.email ?? "");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | undefined>(undefined);
  const { busy, run } = useBusy();

  useEffect(() => {
    onBusy(busy);
    return () => onBusy(false);
  }, [busy, onBusy]);

  const ready = host.trim() !== "" && port.trim() !== "" && email.trim() !== "" && password !== "" && !busy;
  const signIn = async (): Promise<void> => {
    if (!ready) {
      return;
    }
    const refused = refusal(await run(() => window.tet.mail.signIn({ host, port: Number(port.trim()), email, password })));
    setError(refused);
    if (refused === undefined) {
      setPassword("");
    }
  };
  return (
    <>
      <FieldGroup label="Sign in to Email">
        <TextField label="IMAP server" value={host} onChange={setHost} disabled={busy} onEnter={() => void signIn()} />
        <TextField label="Port" value={port} onChange={setPort} disabled={busy} onEnter={() => void signIn()} />
        <TextField label="Email address" value={email} onChange={setEmail} disabled={busy} onEnter={() => void signIn()} />
        <TextField
          label="App password"
          type="password"
          value={password}
          placeholder="Required"
          onChange={setPassword}
          disabled={busy}
          onEnter={() => void signIn()}
        />
      </FieldGroup>
      <FieldRow>
        <button type="button" className="button secondary" disabled={!ready} onClick={() => void signIn()}>
          Sign In
        </button>
      </FieldRow>
      <DialogError message={error} />
    </>
  );
}

/**
 * Settings' Email under Contacts: signs in to the mail account over IMAP and out of it, both at once,
 * as a host's account does; signed in, what is read and how far back a new sender counts, written on
 * Save. A password the server refused later asks to sign in again here.
 */
export function MailSettings({ status, newSenderDays, onNewSenderDays, onMark, onBusy }: MailSettingsProps) {
  const [days, setDays] = useState(String(newSenderDays));
  const [daysError, setDaysError] = useState<string | undefined>(undefined);
  const { busy, run } = useBusy();
  const [error, setError] = useState<string | undefined>(undefined);

  useEffect(() => {
    onBusy(busy);
    return () => onBusy(false);
  }, [busy, onBusy]);
  useEffect(() => () => onMark(undefined), [onMark]);

  const typeDays = (text: string): void => {
    setDays(text);
    const parsed = daysOf(text);
    const refused = typeof parsed === "string" ? parsed : undefined;
    setDaysError(refused);
    onMark(refused);
    if (typeof parsed === "number") {
      onNewSenderDays(parsed);
    }
  };

  const signOut = async (): Promise<void> => {
    const answer = await confirmed({
      title: "Sign out of Email",
      message: "Sign out of the mail account?",
      detail: "TET forgets the account and drops the mails it loaded. Names, metadata, notes and projects stay.",
      confirmLabel: "Sign out",
    });
    if (answer) {
      setError(refusal(await run(() => window.tet.mail.signOut())));
    }
  };

  if (status.state === "signedOut") {
    return (
      <FieldColumn fill>
        <SignInForm account={undefined} onBusy={onBusy} />
      </FieldColumn>
    );
  }
  const { account } = status;
  if (status.refused) {
    return (
      <FieldColumn fill>
        <p className="dialog-message">The mail server refused the password; sign in again.</p>
        <SignInForm account={account} onBusy={onBusy} />
      </FieldColumn>
    );
  }
  return (
    <FieldColumn fill>
      <FieldGroup label="Email">
        <FieldRow className="account-status">
          <span>{status.connected ? "Signed in. Mails show in your contacts' tabs." : "Signed in. Reconnecting..."}</span>
          <button type="button" className="button secondary" disabled={busy} onClick={() => void signOut()}>
            Sign out
          </button>
        </FieldRow>
        <div className="settings-info-row">
          <span>Account</span>
          <span>{account.email}</span>
        </div>
        <div className="settings-info-row">
          <span>Server</span>
          <span>
            {account.host}:{account.port}
          </span>
        </div>
        <div className="settings-info-row">
          <span>Folders read</span>
          <span>{status.folders.length > 0 ? status.folders.join(", ") : "None yet"}</span>
        </div>
      </FieldGroup>
      <FieldGroup label="New senders">
        <TextField label="Under All Contacts, list who wrote in the last days" value={days} onChange={typeDays} error={daysError} />
      </FieldGroup>
      <DialogError message={error} />
    </FieldColumn>
  );
}
