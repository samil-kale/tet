import { memo, useState } from "react";
import type { ContactMessage, MailMessage, MailPerson } from "../../../shared/types/contacts";
import type { TrackedSession } from "../../../shared/types/terminals";
import { DownloadIcon } from "../../ui/icons";
import { MessageCard, openMedia, type MediaRef } from "./WhatsAppCard";

/** A text longer than this many lines or characters is shown folded until asked for whole. */
const FOLDED_LINES = 8;
const FOLDED_CHARS = 800;

function personWords(person: MailPerson): string {
  return person.name || person.email;
}

/** An attachment's size in words, as a file's is said. */
function sizeWords(size: number): string {
  if (size < 1024) {
    return `${size} B`;
  }
  return size < 1024 * 1024 ? `${Math.round(size / 1024)} KB` : `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * One mail in a contact's timeline: its subject, who wrote it to whom, its text — a long one folded
 * until "Show all" — and its attachments, each opened in the system's own app once fetched, a right
 * click opening its menu (`onMediaMenu`). In a card of its own (`MessageCard`), offering Send to Agent
 * as a WhatsApp message does.
 */
export const MailCard = memo(function MailCard({
  contactId,
  message,
  session,
  onSend,
  onMediaMenu,
}: {
  contactId: number;
  message: MailMessage;
  session: TrackedSession | undefined;
  onSend: (event: React.MouseEvent, message: ContactMessage) => void;
  onMediaMenu: (event: React.MouseEvent, media: MediaRef) => void;
}) {
  const [unfolded, setUnfolded] = useState(false);
  const long = message.text.split("\n").length > FOLDED_LINES || message.text.length > FOLDED_CHARS;
  const folded = long && !unfolded;
  const to = [...message.to, ...message.cc].map(personWords).join(", ");
  return (
    <MessageCard contactId={contactId} message={message} session={session} onSend={onSend}>
      <span className="mail-subject">{message.subject || "(No subject)"}</span>
      <span className="mail-people">
        {message.fromMe ? "You" : personWords(message.from)}
        {to && ` to ${to}`}
      </span>
      {message.text && <span className={`message-text${folded ? " folded" : ""}`}>{message.text}</span>}
      {long && (
        <button type="button" className="mail-unfold" onClick={() => setUnfolded(!unfolded)}>
          {unfolded ? "Show less" : "Show all"}
        </button>
      )}
      {message.attachments.length > 0 && (
        <div className="mail-attachments">
          {message.attachments.map((attachment) => (
            <button
              key={attachment.part}
              type="button"
              className="message-media-button"
              title="Open"
              onClick={() => void openMedia(contactId, message.id, attachment.part)}
              onContextMenu={(event) => onMediaMenu(event, { messageId: message.id, part: attachment.part })}
            >
              <DownloadIcon className="line-icon" />
              <span className="message-media-words">
                {attachment.fileName ?? "Attachment"}
                {attachment.size !== undefined && ` · ${sizeWords(attachment.size)}`}
              </span>
            </button>
          ))}
        </div>
      )}
    </MessageCard>
  );
});
