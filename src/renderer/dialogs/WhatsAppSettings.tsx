import { useEffect, useState } from "react";
import type { ActionResult } from "../../shared/types/action";
import { useContacts } from "../editor/chat/use-contacts";
import { useWhatsAppStatus } from "../editor/chat/use-whatsapp";
import { confirmed, refusal } from "../ui/Dialog";
import { DialogError, FieldColumn, FieldGroup, FieldRow } from "../ui/Field";
import { QrCode } from "../ui/QrCode";
import { useBusy } from "../ui/use-busy";

interface WhatsAppSettingsProps {
  /** Linking or unlinking runs: the dialog holds its tabs and Cancel until it is done. */
  onBusy: (busy: boolean) => void;
  /** Waiting for WhatsApp, a code or the chats: the dialog's bar runs. */
  onWaiting: (waiting: boolean) => void;
}

/**
 * The Settings' WhatsApp tab: links TET as a device of the user's WhatsApp, as WhatsApp Web is, and
 * unlinks it. Both act at once, as signing in to an account does. Shown unlinked, it asks for a code
 * at once, and leaving the tab before the phone scanned one stops linking.
 */
export function WhatsAppSettings({ onBusy, onWaiting }: WhatsAppSettingsProps) {
  const status = useWhatsAppStatus();
  const contacts = useContacts();
  const { busy, run } = useBusy();
  const [error, setError] = useState<string | undefined>(undefined);

  useEffect(() => {
    onBusy(busy);
    return () => onBusy(false);
  }, [busy, onBusy]);

  const waiting = status?.state === "syncing" || (status?.state === "linking" && status.qr === undefined && !status.expired);
  useEffect(() => {
    onWaiting(waiting);
    return () => onWaiting(false);
  }, [waiting, onWaiting]);

  const act = async (action: () => Promise<ActionResult>): Promise<void> => {
    setError(refusal(await run(action)));
  };
  const link = (): Promise<void> => act(() => window.tet.whatsapp.link());

  // A code at once wherever nothing is linked; asked again only by the user once one was refused.
  useEffect(() => {
    if (status?.state === "unlinked" && !busy && error === undefined) {
      void link();
    }
    // `link` is new every render; what starts it is the state alone.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status?.state, busy, error]);
  useEffect(() => () => window.tet.whatsapp.cancelLink(), []);

  const unlink = async (): Promise<void> => {
    const answer = await confirmed({
      title: "Unlink WhatsApp",
      message: "Unlink WhatsApp from TET?",
      detail: "TET leaves your phone's linked devices and deletes the chats it loaded. Names, notes and projects stay for the next link.",
      confirmLabel: "Unlink",
    });
    if (answer) {
      await act(() => window.tet.whatsapp.unlink());
    }
  };

  if (status === undefined) {
    return null;
  }
  if (status.state === "unlinked" || status.state === "linking") {
    const expired = status.state === "linking" && status.expired === true;
    const qr = status.state === "linking" ? status.qr : undefined;
    return (
      <FieldColumn>
        <p className="dialog-message">
          Shows your chats in the Chats lane, so you can hand a customer's message to an agent. TET only reads: you answer in WhatsApp
          itself.
        </p>
        <FieldGroup label="Link WhatsApp">
          <div className="whatsapp-link">
            <div className="qr-frame">{qr !== undefined && !expired && <QrCode value={qr} label="Code to link WhatsApp" />}</div>
            <div className="whatsapp-steps">
              <span>On your phone:</span>
              <ol>
                <li>Open WhatsApp.</li>
                <li>Go to Settings › Linked devices.</li>
                <li>Tap Link a device and scan this code.</li>
              </ol>
              {expired && <p className="dialog-detail">The code expired.</p>}
              {(expired || error !== undefined) && (
                <FieldRow>
                  <button type="button" className="button secondary" disabled={busy} onClick={() => void link()}>
                    {expired ? "New code" : "Try again"}
                  </button>
                </FieldRow>
              )}
            </div>
          </div>
        </FieldGroup>
        <p className="dialog-detail">
          TET links the way WhatsApp Web does, through Baileys, which WhatsApp does not support: WhatsApp may restrict a number linked this
          way.
        </p>
        <DialogError message={error} />
      </FieldColumn>
    );
  }
  const account = status.account;
  return (
    <FieldColumn>
      <FieldGroup label="WhatsApp">
        <p className="dialog-message">
          {status.state === "syncing"
            ? "Linked. Loading your chats..."
            : status.connected
              ? "Linked. Your chats are in the Chats lane."
              : "Linked. Reconnecting..."}
        </p>
        {account && (
          <>
            <div className="settings-info-row">
              <span>Number</span>
              <span>+{account.phone}</span>
            </div>
            <div className="settings-info-row">
              <span>Linked as</span>
              <span>{account.device}</span>
            </div>
          </>
        )}
        <div className="settings-info-row">
          <span>Contacts</span>
          <span>{contacts.length}</span>
        </div>
      </FieldGroup>
      <FieldGroup label="Unlink">
        <FieldRow>
          <button type="button" className="button secondary" disabled={busy} onClick={() => void unlink()}>
            Unlink
          </button>
        </FieldRow>
        <p className="dialog-detail">
          Removes TET from your phone's linked devices and greys out the Chats lane. Names, notes and projects stay for the next link.
        </p>
      </FieldGroup>
      <DialogError message={error} />
    </FieldColumn>
  );
}
