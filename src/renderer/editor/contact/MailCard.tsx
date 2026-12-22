import { memo, useState } from "react";
import type { MailMessage, MailPerson } from "../../../shared/types/contacts";
import { Attachments, MessageCard, type CardProps } from "./MessageCard";

/** A text longer than this many lines or characters is shown folded until asked for whole. */
const FOLDED_LINES = 8;
const FOLDED_CHARS = 800;

function personWords(person: MailPerson): string {
  return person.name || person.email;
}

/**
 * One mail in a contact's timeline: its subject, who wrote it to whom, its text — a long one folded
 * until "Show all" — and its attachments, each opened in the system's own app once fetched, a right
 * click opening its menu (`onMediaMenu`). In a card of its own (`MessageCard`), offering Send to Agent
 * as a WhatsApp message does.
 */
export const MailCard = memo(function MailCard({ onMediaMenu, ...card }: CardProps<MailMessage>) {
  const { contactId, message } = card;
  const [unfolded, setUnfolded] = useState(false);
  const long = message.text.split("\n").length > FOLDED_LINES || message.text.length > FOLDED_CHARS;
  const folded = long && !unfolded;
  const to = [...message.to, ...message.cc].map(personWords).join(", ");
  return (
    <MessageCard {...card}>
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
      <Attachments contactId={contactId} message={message} onMediaMenu={onMediaMenu} />
    </MessageCard>
  );
});
