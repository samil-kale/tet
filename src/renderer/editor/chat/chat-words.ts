import { mediaWords, type ChatMessage, type ChatPreview } from "../../../shared/types/chats";
import { dayOf } from "../tracked/tracked-words";

/** A message's time of day, as the chat shows it under its text. */
export function timeOf(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** A contact's newest message as its row shows it: the user's own marked as theirs, media in words. */
export function previewText(last: ChatPreview): string {
  const text = last.text || (last.media ? mediaWords({ kind: last.media }) : "");
  return last.fromMe ? `You: ${text}` : text;
}

/** What a row's detail says without a message: when there is one, its time and text. */
export function previewLine(last: ChatPreview | undefined): string {
  return last ? `${dayOf(new Date(last.at).toISOString())}, ${timeOf(last.at)} · ${previewText(last)}` : "No messages";
}

/** A chat's messages with each day's name before its first: "Today", "Yesterday", a date. */
export type ChatItem = { day: string; at: number } | { message: ChatMessage };

export function withDays(messages: readonly ChatMessage[]): ChatItem[] {
  const items: ChatItem[] = [];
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

/** The two letters a contact's row shows in its circle: the first of its first and last word; "#" for
 *  a name without a letter, as a number is. */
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
