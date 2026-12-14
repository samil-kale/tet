import { useState } from "react";
import type { Channel, MailStatus, WhatsAppStatus } from "../../shared/types/contacts";
import { useMailStatus } from "../editor/contact/use-mail";
import { useWhatsAppStatus } from "../editor/contact/use-whatsapp";
import { MailIcon, WhatsAppIcon } from "../ui/icons";
import { RowMark } from "../ui/RowSection";
import { MailSettings } from "./MailSettings";
import { WhatsAppSettings } from "./WhatsAppSettings";

interface ContactSettingsProps {
  newSenderDays: number;
  onNewSenderDays: (days: number) => void;
  /** What a field of the tab refuses, for the dialog's tab and Save. */
  onMark: (mark: string | undefined) => void;
  /** Signing in or out, linking or unlinking runs: the dialog holds its tabs and Cancel. */
  onBusy: (busy: boolean) => void;
  /** Waiting for WhatsApp, a code or the chats: the dialog's bar runs. */
  onWaiting: (waiting: boolean) => void;
}

function mailDetail(status: MailStatus | undefined): string {
  if (status === undefined || status.state === "signedOut") {
    return "Not signed in";
  }
  if (status.refused) {
    return "Password refused";
  }
  return status.connected ? `Signed in · ${status.account.email}` : "Reconnecting...";
}

function whatsappDetail(status: WhatsAppStatus | undefined): string {
  if (status?.state === "linked") {
    return status.connected ? `Linked${status.account ? ` · +${status.account.phone}` : ""}` : "Reconnecting...";
  }
  return status?.state === "syncing" ? "Loading your chats..." : "Not linked";
}

/**
 * Settings' Contacts tab: the channels the contacts write on in a list, Email and WhatsApp, and beside
 * it the one picked (`MailSettings`, `WhatsAppSettings`). Signing in and linking act at once; the days
 * a new sender counts are written on Save.
 */
export function ContactSettings({ newSenderDays, onNewSenderDays, onMark, onBusy, onWaiting }: ContactSettingsProps) {
  const [shown, setShown] = useState<Channel>("mail");
  const mail = useMailStatus();
  const whatsapp = useWhatsAppStatus();
  const rows: { channel: Channel; label: string; detail: string; mark?: string; Icon: typeof MailIcon }[] = [
    {
      channel: "mail",
      label: "Email",
      detail: mailDetail(mail),
      ...(mail?.state === "signedIn" && mail.refused && { mark: "The mail server refused the password" }),
      Icon: MailIcon,
    },
    { channel: "whatsapp", label: "WhatsApp", detail: whatsappDetail(whatsapp), Icon: WhatsAppIcon },
  ];
  return (
    <div className="master-detail">
      <div className="master-list">
        {rows.map(({ channel, label, detail, mark, Icon }) => (
          <div
            key={channel}
            className={`list-row master-row two-line${channel === shown ? " active" : ""}`}
            onClick={() => setShown(channel)}
          >
            <Icon className="line-icon" />
            <span className="list-main">
              <span className="list-label">{label}</span>
              <span className="list-detail">{detail}</span>
            </span>
            <RowMark title={mark} />
          </div>
        ))}
      </div>
      {shown === "mail" && mail !== undefined && (
        <MailSettings status={mail} newSenderDays={newSenderDays} onNewSenderDays={onNewSenderDays} onMark={onMark} onBusy={onBusy} />
      )}
      {shown === "whatsapp" && <WhatsAppSettings onBusy={onBusy} onWaiting={onWaiting} />}
    </div>
  );
}
