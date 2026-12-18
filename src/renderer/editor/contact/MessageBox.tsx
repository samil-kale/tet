import { useCallback, useImperativeHandle, useRef, useState, type Ref } from "react";
import { addressWords, CHANNELS, type Channel, type Contact, type ContactMessage, type MailMessage } from "../../../shared/types/contacts";
import { Dropdown } from "../../ui/Dropdown";
import { IconButton } from "../../ui/IconButton";
import { CloseIcon, PaperclipIcon, ReplyIcon } from "../../ui/icons";
import { SwitchTabs } from "../../ui/SwitchTabs";
import { useTextContextMenu } from "../../ui/use-text-context-menu";
import { setTrackedDraft } from "../editor-views";
import { AttachButton, fileIntake } from "../tracked/TextBox";
import { useDraft } from "../tracked/ThreadCards";
import { attachmentWords, startAddress, startChannel, whenOf, type ChannelRefusals } from "./contact-words";
import { sendDraft, type MessageDraft } from "./send-message";

/** What each channel's box says. */
const CHANNEL_WORDS: Record<Channel, { label: string; placeholder: string; send: string }> = {
  whatsapp: { label: "WhatsApp", placeholder: "Write a WhatsApp message", send: "Send WhatsApp Message" },
  mail: { label: "Email", placeholder: "Write an email", send: "Send Email" },
};

/** A channel's draft as the box holds it. Where it goes is held from its first change on, so a message
 *  arriving meanwhile redirects nothing; until then it follows the newest (`startAddress`). */
interface BoxDraft extends MessageDraft {
  addressId?: number;
}

const EMPTY: BoxDraft = { text: "", files: [], subject: "" };

/** The file under a name: a pasted image comes without one of its own. */
function namedFile(file: File): File {
  return file.name ? file : new File([file], `pasted-${Date.now()}.${file.type.split("/")[1] ?? "bin"}`, { type: file.type });
}

/** What the contact's view asks of its message box. */
export interface MessageBoxHandle {
  /** Turns the box to a reply to the contact's mail. */
  reply: (message: MailMessage) => void;
}

/**
 * The box a message to the contact is written in, at the end of its timeline as an issue's comment box
 * stands (`CommentBox`): over WhatsApp or email, picked on its tabs, to the address picked beside them
 * where the contact has several there. Each channel keeps what was written for it until it is sent.
 * `refusals` names why a channel cannot be sent on; `messages` is the timeline the box starts from.
 */
export function MessageBox({
  ref,
  tabId,
  contact,
  messages,
  refusals,
}: {
  ref: Ref<MessageBoxHandle>;
  tabId: string;
  contact: Contact;
  messages: readonly ContactMessage[];
  refusals: ChannelRefusals;
}) {
  const [picked, setPicked] = useState<Channel>();
  const [drafts, setDrafts] = useState<Record<Channel, BoxDraft>>({ whatsapp: EMPTY, mail: EMPTY });
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const channel = picked ?? startChannel(contact, refusals);
  const draft = drafts[channel];
  const addresses = contact.addresses.filter((entry) => entry.channel === channel);
  const address = addresses.find((entry) => entry.id === draft.addressId) ?? startAddress(contact, channel, messages);
  const disabled = busy || refusals[channel] !== undefined;
  const words = CHANNEL_WORDS[channel];

  const put = (of: Channel, next: BoxDraft): void => setDrafts((current) => ({ ...current, [of]: next }));
  /** A change of what is shown, which holds its channel and address from then on. */
  const change = (edit: Partial<BoxDraft>): void => {
    setPicked(channel);
    put(channel, { ...draft, addressId: address?.id, ...edit });
  };

  useImperativeHandle(ref, () => ({
    reply: (message) => {
      if (!busy) {
        setPicked("mail");
        put("mail", { ...drafts.mail, replyTo: message, addressId: message.addressId });
        field.current?.focus();
      }
    },
  }));

  const onDraft = useCallback((key: string, drafting: boolean) => setTrackedDraft(tabId, key, drafting), [tabId]);
  useDraft(
    onDraft,
    CHANNELS.some((entry) => drafts[entry].text.trim() !== "" || drafts[entry].subject.trim() !== "" || drafts[entry].files.length > 0),
  );

  const textMenu = useTextContextMenu((text) => change({ text }));
  const subjectMenu = useTextContextMenu((subject) => change({ subject }));
  const attach = (files: File[]): void => change({ files: [...draft.files, ...files.map(namedFile)] });
  const intake = fileIntake(disabled ? undefined : attach);

  const send = async (): Promise<void> => {
    if (!address) {
      return;
    }
    setBusy(true);
    const to = { channel, addressId: address.id };
    if (await sendDraft(tabId, contact.id, to, draft, (left) => put(channel, { ...left, addressId: address.id }))) {
      put(channel, EMPTY);
    }
    setBusy(false);
  };

  return (
    <div className="tracked-comment">
      <div className="tracked-card">
        <div className="tracked-card-edit" {...intake.drop}>
          <div className="text-box-tabs">
            <SwitchTabs
              tabs={CHANNELS.map((id) => ({ id, label: CHANNEL_WORDS[id].label, disabled: refusals[id] }))}
              active={channel}
              onSelect={setPicked}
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
            {channel === "mail" &&
              (draft.replyTo ? (
                <div className="message-box-reply">
                  <ReplyIcon className="line-icon" />
                  <span className="message-box-reply-text">
                    Reply to <span className="mail-subject">{draft.replyTo.subject || "(No subject)"}</span> · {whenOf(draft.replyTo.at)}
                  </span>
                  <IconButton title="Write a New Email" disabled={busy} onClick={() => change({ replyTo: undefined })}>
                    <CloseIcon />
                  </IconButton>
                </div>
              ) : (
                <input
                  type="text"
                  aria-label="Subject"
                  placeholder="Subject"
                  value={draft.subject}
                  disabled={disabled}
                  onChange={(event) => change({ subject: event.target.value })}
                  onContextMenu={subjectMenu.onContextMenu}
                />
              ))}
            <textarea
              ref={field}
              aria-label="Message"
              placeholder={words.placeholder}
              value={draft.text}
              disabled={disabled}
              onChange={(event) => change({ text: event.target.value })}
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
        <button
          type="button"
          className="button"
          disabled={disabled || !address || (draft.text.trim() === "" && draft.files.length === 0)}
          onClick={() => void send()}
        >
          {words.send}
        </button>
      </div>
    </div>
  );
}
