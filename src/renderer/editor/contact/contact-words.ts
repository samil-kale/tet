import {
  addressWords,
  CHANNELS,
  contactName,
  isLinked,
  mediaWords,
  reaches,
  type AddressEdit,
  type Channel,
  type Contact,
  type ContactAddress,
  type ContactMessage,
  type MailAttachment,
  type MailMessage,
  type MailStatus,
  type MessagePreview,
  type NoteMessage,
  type WhatsAppStatus,
} from "../../../shared/types/contacts";
import { dayOf } from "../tracked/tracked-words";

/** What every view shows a contact by: its name, or its company (`useShownBy`). */
export type ContactShownBy = "name" | "company";

export const SHOWN_BY: readonly ContactShownBy[] = ["name", "company"];

/** The name a contact is shown by: its company where contacts are shown by theirs and it has one, else
 *  `contactName`. */
export function shownName(contact: Pick<Contact, "name" | "company" | "addresses">, by: ContactShownBy): string {
  return by === "company" && contact.company ? contact.company : contactName(contact);
}

/** The contact's addresses as Edit Contact opens on them: each on its channel, the email ones first as
 *  in New Contact, or an empty text where the contact has none there, as where WhatsApp hides the
 *  number. */
export function addressEdits(contact: Pick<Contact, "addresses">): AddressEdit[] {
  return (["mail", "whatsapp"] as const).flatMap((channel): AddressEdit[] => {
    const kept = contact.addresses
      .filter((address) => address.channel === channel)
      .map((address) => ({ id: address.id, channel, text: address.channel === "whatsapp" && !address.phone ? "" : addressWords(address) }));
    return kept.length > 0 ? kept : [{ channel, text: "" }];
  });
}

/** A message's time of day, as the timeline shows it under its text. */
export function timeOf(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** A message's day and time in one: "Yesterday, 16:42". */
export function whenOf(at: number): string {
  return `${dayOf(new Date(at).toISOString())}, ${timeOf(at)}`;
}

/** A file's size in words. */
function sizeWords(size: number): string {
  if (size < 1024) {
    return `${size} B`;
  }
  return size < 1024 * 1024 ? `${Math.round(size / 1024)} KB` : `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

/** An attachment in words: its name, and its size where it is known. */
export function attachmentWords({ fileName, size }: Pick<MailAttachment, "fileName" | "size">): string {
  return `${fileName ?? "Attachment"}${size === undefined ? "" : ` · ${sizeWords(size)}`}`;
}

/** Why a contact cannot be written to on a channel, in words; unset where they can. */
export type ChannelRefusals = Record<Channel, string | undefined>;

/** Each channel's reason the contact cannot be written to on it: no address there, or no account of the
 *  user's; a connection only lost for now is none. A status is undefined until main answered. */
export function channelRefusals(
  contact: Pick<Contact, "addresses">,
  whatsapp: WhatsAppStatus | undefined,
  mail: MailStatus | undefined,
): ChannelRefusals {
  const refusals: ChannelRefusals = { whatsapp: undefined, mail: undefined };
  if (!reaches(contact, "whatsapp")) {
    refusals.whatsapp = "The contact has no WhatsApp number.";
  } else if (whatsapp && !isLinked(whatsapp)) {
    refusals.whatsapp = "Link WhatsApp in Settings to send messages.";
  }
  if (!reaches(contact, "mail")) {
    refusals.mail = "The contact has no email address.";
  } else if (mail?.state === "signedOut") {
    refusals.mail = "Sign in to Email in Settings to send emails.";
  } else if (mail?.refused) {
    refusals.mail = "The mail server refused the password; sign in again in Settings.";
  }
  return refusals;
}

/** The channel a message to the contact starts on: the one of its newest message, else of its first
 *  address; the other where that one is refused and the other is not. */
export function startChannel(contact: Pick<Contact, "addresses" | "last">, refusals: ChannelRefusals): Channel {
  const wanted = contact.last?.channel ?? contact.addresses[0].channel;
  return refusals[wanted] === undefined ? wanted : (CHANNELS.find((channel) => refusals[channel] === undefined) ?? wanted);
}

/** The contact's address a message on the channel starts with: the one the newest of `messages` there
 *  came by, else the first. */
export function startAddress(
  contact: Pick<Contact, "addresses">,
  channel: Channel,
  messages: readonly ContactMessage[],
): ContactAddress | undefined {
  const newest = messages.filter((message): message is Exclude<ContactMessage, NoteMessage> => message.channel === channel).at(-1);
  const addresses = contact.addresses.filter((address) => address.channel === channel);
  return addresses.find((address) => address.id === newest?.addressId) ?? addresses.at(0);
}

/** The mail a mail to the contact starts as the answer to: the newest of `messages` the contact wrote. */
export function startReply(messages: readonly ContactMessage[]): MailMessage | undefined {
  return messages.filter((message): message is MailMessage => message.channel === "mail" && !message.fromMe).at(-1);
}

/** The subject a reply to a mail starts with: its own after "Re:", but one that says so already, in
 *  English or in German. */
export function replySubject(subject: string): string {
  return /^(re|aw)\s*:/i.test(subject) ? subject : `Re: ${subject}`.trim();
}

/** A contact's newest message as its row shows it: the user's own marked as theirs, media in words, a
 *  mail by its subject. */
export function previewText(last: MessagePreview): string {
  const text = last.text || (last.media ? mediaWords({ kind: last.media }) : "");
  return last.fromMe ? `You: ${text}` : text;
}

/** What a row's detail says without a message: when there is one, its time and text. */
export function previewLine(last: MessagePreview | undefined): string {
  return last ? `${whenOf(last.at)} · ${previewText(last)}` : "No messages";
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
