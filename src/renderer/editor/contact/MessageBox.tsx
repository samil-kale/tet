import { useCallback, useState } from "react";
import {
  addressWords,
  CHANNELS,
  type Contact,
  type ContactMessage,
  type MailMessage,
  type TimelineKind,
} from "../../../shared/types/contacts";
import { isModifierHeld } from "../../platform";
import { Dropdown } from "../../ui/Dropdown";
import { Checkbox } from "../../ui/Field";
import { IconButton } from "../../ui/IconButton";
import { CloseIcon, PaperclipIcon } from "../../ui/icons";
import { SwitchTabs } from "../../ui/SwitchTabs";
import { useTextContextMenu } from "../../ui/use-text-context-menu";
import { setTrackedDraft } from "../editor-views";
import { AttachButton, fileIntake } from "../tracked/TextBox";
import { useDraft } from "../tracked/ThreadCards";
import { attachmentWords, replySubject, startAddress, startChannel, startReply, type ChannelRefusals } from "./contact-words";
import { sendDraft, type MessageDraft } from "./send-message";

/** The box's tabs: the channels, and the note, which goes to nobody. */
const BOX_KINDS: readonly TimelineKind[] = [...CHANNELS, "note"];

/** What each tab's box says. */
const KIND_WORDS: Record<TimelineKind, { label: string; placeholder: string; send: string }> = {
  whatsapp: { label: "WhatsApp", placeholder: "Write a WhatsApp message", send: "Send Message" },
  mail: { label: "Email", placeholder: "Write an email", send: "Send Email" },
  note: { label: "Note", placeholder: "Write an internal note, which the contact never sees", send: "Add Note" },
};

/** A channel's draft as the box holds it, from its first change on: until then the box shows the one it
 *  starts with, which follows the newest messages (`startAddress`, `startReply`), and from then on a
 *  message arriving meanwhile redirects nothing. */
interface BoxDraft extends MessageDraft {
  addressId?: number;
}

/** The file under a name: a pasted image comes without one of its own. */
function namedFile(file: File): File {
  return file.name ? file : new File([file], `pasted-${Date.now()}.${file.type.split("/")[1] ?? "bin"}`, { type: file.type });
}

/** The subject a mail starts with: the reply's to the mail it answers, none for a new one. */
function startSubject(replyTo: MailMessage | undefined): string {
  return replyTo ? replySubject(replyTo.subject) : "";
}

/** Whether the user wrote anything of the draft: a text, a file, a subject other than the one it starts
 *  with. */
function written(draft: BoxDraft | undefined): boolean {
  return (
    draft !== undefined &&
    (draft.text.trim() !== "" || draft.files.length > 0 || draft.subject.trim() !== startSubject(draft.replyTo).trim())
  );
}

/**
 * The box a message to the contact is written in, at the end of its timeline as an issue's comment box
 * stands (`CommentBox`): over WhatsApp or email, picked on its tabs, to the address picked beside them
 * where the contact has several there, or a note kept among the messages and sent to nobody. It stands on the channel of the contact's newest message, but on
 * the one picked or written on until a newer comes, never leaving what is written. An email answers the
 * contact's newest mail, at the address it came by, unless its checkbox turns it to a new one. Each
 * channel keeps what was written for it until it is sent. `refusals` names why a channel cannot be sent
 * on; `messages` is the timeline the box starts from.
 */
export function MessageBox({
  tabId,
  contact,
  messages,
  refusals,
}: {
  tabId: string;
  contact: Contact;
  messages: readonly ContactMessage[];
  refusals: ChannelRefusals;
}) {
  // The channel picked or written on, and the time of the contact's newest message then.
  const [picked, setPicked] = useState<{ channel: TimelineKind; lastAt: number | undefined }>();
  const [drafts, setDrafts] = useState<Partial<Record<TimelineKind, BoxDraft>>>({});
  const [busy, setBusy] = useState(false);
  const lastAt = contact.last?.at;
  // Held until a newer message comes, and past it while something is written there or on its way.
  const held = picked && (busy || picked.lastAt === lastAt || written(drafts[picked.channel]));
  const channel = held ? picked.channel : startChannel(contact, refusals);
  const newestMail = startReply(messages);
  const started = channel === "mail" ? newestMail : undefined;
  const draft = drafts[channel] ?? {
    text: "",
    files: [],
    subject: startSubject(started),
    ...(started && { replyTo: started, addressId: started.addressId }),
  };
  const addresses = contact.addresses.filter((entry) => entry.channel === channel);
  const address =
    channel === "note" ? undefined : (addresses.find((entry) => entry.id === draft.addressId) ?? startAddress(contact, channel, messages));
  const refusal = (kind: TimelineKind): string | undefined => (kind === "note" ? undefined : refusals[kind]);
  const disabled = busy || refusal(channel) !== undefined;
  const sendable = !disabled && (channel === "note" || address !== undefined) && (draft.text.trim() !== "" || draft.files.length > 0);
  const words = KIND_WORDS[channel];

  const put = (of: TimelineKind, next: BoxDraft | undefined): void => setDrafts((current) => ({ ...current, [of]: next }));
  /** A change of what is shown, which holds its channel, address and the mail it answers from then on. */
  const change = (edit: Partial<BoxDraft>): void => {
    setPicked({ channel, lastAt });
    put(channel, { ...draft, addressId: address?.id, ...edit });
  };
  /** Turns the email to the answer to the contact's newest mail, at its address, or to a new one. */
  const answer = (replying: boolean): void => {
    const replyTo = replying ? newestMail : undefined;
    change({ replyTo, subject: startSubject(replyTo), ...(replyTo && { addressId: replyTo.addressId }) });
  };

  const onDraft = useCallback((key: string, drafting: boolean) => setTrackedDraft(tabId, key, drafting), [tabId]);
  useDraft(
    onDraft,
    BOX_KINDS.some((entry) => written(drafts[entry])),
  );

  const textMenu = useTextContextMenu((text) => change({ text }));
  const subjectMenu = useTextContextMenu((subject) => change({ subject }));
  const attach = (files: File[]): void => change({ files: [...draft.files, ...files.map(namedFile)] });
  const intake = fileIntake(disabled ? undefined : attach);

  const send = async (): Promise<void> => {
    const to = channel === "note" ? { channel } : address && { channel, addressId: address.id };
    if (!to) {
      return;
    }
    setBusy(true);
    if (await sendDraft(tabId, contact.id, to, draft, (left) => put(channel, { ...left, addressId: address?.id }))) {
      put(channel, undefined);
    }
    setBusy(false);
  };

  /** Ctrl+Enter (Cmd+Enter) sends, as the button does. */
  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (event.key === "Enter" && isModifierHeld(event)) {
      event.preventDefault();
      if (sendable) {
        void send();
      }
    }
  };

  return (
    <div className="tracked-comment">
      <div className="tracked-card">
        <div className="tracked-card-edit" {...intake.drop}>
          <div className="text-box-tabs">
            <SwitchTabs
              tabs={BOX_KINDS.map((id) => ({ id, label: KIND_WORDS[id].label, disabled: refusal(id) }))}
              active={channel}
              onSelect={(id) => setPicked({ channel: id, lastAt })}
              locked={busy}
            />
            {address && addresses.length > 1 && (
              <div className="message-box-to">
                <Dropdown
                  fit
                  value={String(address.id)}
                  options={addresses.map((entry) => ({ value: String(entry.id), label: addressWords(entry) }))}
                  onChange={(id) => change({ addressId: Number(id) })}
                  disabled={disabled}
                />
              </div>
            )}
          </div>
          <div className="message-box-fields">
            {channel === "mail" && (
              <div className="message-box-subject">
                <input
                  type="text"
                  aria-label="Subject"
                  placeholder="Subject"
                  value={draft.subject}
                  disabled={disabled}
                  onChange={(event) => change({ subject: event.target.value })}
                  onKeyDown={onKeyDown}
                  onContextMenu={subjectMenu.onContextMenu}
                />
                {(draft.replyTo ?? newestMail) && (
                  <Checkbox label="Reply" checked={draft.replyTo !== undefined} onChange={answer} disabled={disabled} />
                )}
              </div>
            )}
            <textarea
              aria-label="Message"
              placeholder={words.placeholder}
              value={draft.text}
              disabled={disabled}
              onChange={(event) => change({ text: event.target.value })}
              onKeyDown={onKeyDown}
              onContextMenu={textMenu.onContextMenu}
              onPaste={intake.onPaste}
            />
            {draft.files.length > 0 && (
              <div className="mail-attachments">
                {draft.files.map((file, index) => (
                  <span key={index} className="message-box-file">
                    <PaperclipIcon className="line-icon" />
                    <span className="message-box-file-words">{attachmentWords({ fileName: file.name, size: file.size })}</span>
                    <IconButton
                      title="Remove"
                      disabled={busy}
                      onClick={() => change({ files: draft.files.filter((_file, other) => other !== index) })}
                    >
                      <CloseIcon />
                    </IconButton>
                  </span>
                ))}
              </div>
            )}
          </div>
          {textMenu.menu}
          {subjectMenu.menu}
          <AttachButton disabled={disabled} onFiles={attach} />
        </div>
      </div>
      <div className="tracked-line">
        <button type="button" className="button" disabled={!sendable} onClick={() => void send()}>
          {words.send}
        </button>
      </div>
    </div>
  );
}
