import { contactName, mediaWords, type Contact, type ContactMessage, type MessagePreview } from "../../../shared/types/contacts";
import { dayOf } from "../tracked/tracked-words";

/** What every view shows a contact by: its name, or its company (`useShownBy`). */
export type ContactShownBy = "name" | "company";

export const SHOWN_BY: readonly ContactShownBy[] = ["name", "company"];

/** The name a contact is shown by: its company where contacts are shown by theirs and it has one, else
 *  `contactName`. */
export function shownName(contact: Pick<Contact, "name" | "company" | "addresses">, by: ContactShownBy): string {
  return by === "company" && contact.company ? contact.company : contactName(contact);
}

/** A message's time of day, as the timeline shows it under its text. */
export function timeOf(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** A contact's newest message as its row shows it: the user's own marked as theirs, media in words, a
 *  mail by its subject. */
export function previewText(last: MessagePreview): string {
  const text = last.text || (last.media ? mediaWords({ kind: last.media }) : "");
  return last.fromMe ? `You: ${text}` : text;
}

/** What a row's detail says without a message: when there is one, its time and text. */
export function previewLine(last: MessagePreview | undefined): string {
  return last ? `${dayOf(new Date(last.at).toISOString())}, ${timeOf(last.at)} · ${previewText(last)}` : "No messages";
}

/** A contact's messages with each day's name before its first: "Today", "Yesterday", a date. */
export type TimelineItem = { day: string; at: number } | { message: ContactMessage };

export function withDays(messages: readonly ContactMessage[]): TimelineItem[] {
  const items: TimelineItem[] = [];
  let day: string | undefined;
  for (const message of messages) {
    const name = dayOf(new Date(message.at).toISOString());
    if (name !== day) {
      day = name;
      items.push({ day: name, at: message.at });
    }
    items.push({ message });
  }
  return items;
}

/** The two letters a contact's avatar shows: the first of its first and last word; "#" for a name
 *  without a letter, as a number is. */
export function initialsOf(name: string): string {
  const words = name
    .replace(/[^\p{L}\s]/gu, "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) {
    return "#";
  }
  const first = words[0][0];
  const last = words.length > 1 ? words[words.length - 1][0] : "";
  return (first + last).toUpperCase();
}
