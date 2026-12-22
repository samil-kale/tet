import type { ActionDone, ActionRefused } from "./action";

/** The channels a contact writes on: WhatsApp, and email. */
export const CHANNELS = ["whatsapp", "mail"] as const;

export type Channel = (typeof CHANNELS)[number];

/** What a contact's timeline holds: messages of a channel, and the user's notes among them. */
export type TimelineKind = Channel | "note";

/** What a WhatsApp message carries besides text: a voice message is a recorded audio, apart from a sent file. */
export type MediaKind = "image" | "video" | "audio" | "voice" | "document" | "sticker";

/** A WhatsApp message's media, as WhatsApp describes it: fetched once asked for (`contacts.media`), a
 *  project's contact's recent one by TET itself (`whatsappConnection`'s `fetchMediaSoon`). */
export interface MessageMedia {
  kind: MediaKind;
  mimetype?: string;
  fileName?: string;
  /** A recording's length. */
  seconds?: number;
  /** Bytes, as the sender's phone said. */
  size?: number;
}

/** A mail's attachment, as its structure names it: fetched only once opened (`contacts.openMedia`). Or a
 *  note's file, which TET keeps from the start. */
export interface MailAttachment {
  /** Its part of the mail, as IMAP numbers them ("2", "1.2"); a note's file by its place, from "1". */
  part: string;
  fileName?: string;
  mimetype?: string;
  /** Bytes, as the mail's structure says, encoded. */
  size?: number;
}

/** Someone a mail names: their name as written there, "" for none, and their address. */
export interface MailPerson {
  name: string;
  email: string;
}

/** What every message and note has: TET's id of it, unique within its contact (`<address id>:<the
 *  channel's own id>`, a note's `note:<uuid>`), when it was sent in ms, and whether the user wrote it. */
interface MessageBase {
  id: string;
  at: number;
  fromMe: boolean;
  /** Its text; for WhatsApp, its media's caption, "" for neither. */
  text: string;
  /** The user marked it done in its tab. */
  done?: true;
}

/** A message of a channel, with the address it came by. */
interface ChannelMessageBase extends MessageBase {
  addressId: number;
}

/** The emoji each side reacted to a WhatsApp message with; a side without a reaction is left out. */
export interface MessageReactions {
  own?: string;
  contact?: string;
}

/** One WhatsApp message: the contact's, or the user's own, written on the phone. */
export interface WhatsAppMessage extends ChannelMessageBase {
  channel: "whatsapp";
  /** Something TET shows no other way (a location, a contact card, a poll) is a word in brackets in
   *  `text`. */
  media?: MessageMedia;
  /** Its media can be fetched no more: WhatsApp's copy expired and the phone no longer has it. */
  mediaGone?: true;
  edited?: true;
  reactions?: MessageReactions;
  /** Deleted for everyone: no text, no media and no reaction is left. */
  deleted?: true;
}

/** One mail of the contact's, or the user's own to them: its text alone, any HTML read as text. */
export interface MailMessage extends ChannelMessageBase {
  channel: "mail";
  subject: string;
  from: MailPerson;
  to: MailPerson[];
  cc: MailPerson[];
  attachments: MailAttachment[];
}

/** A note the user posted among the contact's messages: kept in TET alone, never sent to the contact. */
export interface NoteMessage extends MessageBase {
  channel: "note";
  fromMe: true;
  attachments: MailAttachment[];
}

export type ContactMessage = WhatsAppMessage | MailMessage | NoteMessage;

/** A contact's newest message, as its row shows it: a mail by its subject. */
export interface MessagePreview {
  channel: Channel;
  at: number;
  fromMe: boolean;
  text: string;
  media?: MediaKind;
}

/** A WhatsApp address's profile picture in either size: the small one its contact's row shows, and the
 *  large one shown while the pointer rests on it. */
export const PICTURE_SIZES = ["small", "large"] as const;

export type PictureSize = (typeof PICTURE_SIZES)[number];

/**
 * One way a contact writes: a WhatsApp number (none where WhatsApp hides it) or an email address,
 * with the name the channel gives it — the phone's address book, a mail's sender — "" for none. Its id
 * is TET's own and stays with it when it moves to another contact. A WhatsApp address's `picture` is
 * when its small profile picture was fetched and kept (`contacts.picture`), "none" where there is none
 * to show, and unset until it was asked for.
 */
export type ContactAddress =
  | { id: number; channel: "whatsapp"; phone?: string; label: string; picture?: number | "none" }
  | { id: number; channel: "mail"; email: string; label: string };

/** A value the user keeps of a contact, named by them: a user id, a customer number. */
export interface ContactField {
  key: string;
  value: string;
}

/**
 * A person writing to the user, on one channel or several: their addresses, and what TET keeps of
 * them. Its id is TET's own, given at its first sight and kept, so a project's files hold a number,
 * never an address or a name.
 */
export interface Contact {
  id: number;
  /** TET's name for it, "" for none (`contactName`). */
  name: string;
  company: string;
  notes: string;
  fields: ContactField[];
  /** The ids of the projects it is assigned to. */
  projects: string[];
  /** Never empty. */
  addresses: ContactAddress[];
  /** Never a note. */
  last?: MessagePreview;
  /** Whether a message of the contact came after the user last saw it. */
  unread: boolean;
  /** How many of its notes (`NoteMessage`) are not marked done; unset for none. */
  openNotes?: number;
}

/** A contact the user creates before they wrote (New Contact): TET's name for it, "" for the one its
 *  channels give, its mail address and its WhatsApp number as typed, "" for none and one of them at
 *  least, and the projects it is assigned to. */
export interface NewContact {
  name: string;
  email: string;
  phone: string;
  projects: string[];
}

/** The field of New Contact a refusal is about. */
export type NewContactField = "email" | "phone";

/** What creating a contact came to: the contact made, or refused, at the field to blame where there is
 *  one. */
export type ContactCreated = (ActionDone & { contactId: number }) | (ActionRefused & { field?: NewContactField });

/** What the user changes of a contact; a field left out stays. */
export interface ContactChange {
  /** "" gives the channel's name back. */
  name?: string;
  company?: string;
  notes?: string;
  fields?: ContactField[];
  projects?: string[];
}

/** An address typed in Edit Contact: the text typed over the contact's address `id`, or, without one,
 *  the first on its channel. */
export interface AddressEdit {
  id?: number;
  channel: Channel;
  text: string;
}

/** What Edit Contact changes of a contact at once: TET's name for it, "" for the one its channels give,
 *  its company, its notes, and the addresses typed anew. Such an address takes the place of the one it
 *  was typed over where that has no message, else joins the contact beside it. */
export interface ContactEdit {
  name: string;
  company: string;
  notes: string;
  addresses: AddressEdit[];
}

/** What editing a contact came to: done, or refused with nothing changed, naming the address to blame
 *  by its place in `ContactEdit.addresses` where there is one. */
export type ContactEdited = ActionDone | (ActionRefused & { address?: number });

/** Where a page of a contact's messages ends: before this message, as they are ordered. */
export interface MessageCursor {
  at: number;
  id: string;
}

/** A page of a contact's messages, oldest first, and whether older ones are kept. */
export interface ContactMessages {
  messages: ContactMessage[];
  more: boolean;
}

/** A file the user sends with a message, its content base64-encoded. */
export interface OutgoingFile {
  name: string;
  /** "" where the system knows no type for it. */
  mimetype: string;
  dataBase64: string;
}

/**
 * A message the user writes to one of the contact's addresses in its tab, its text "" for a file
 * alone: a WhatsApp message carries one file at most, its text the caption; a mail any number and its
 * `subject`, a new one, or the answer to the contact's mail with the id `replyTo`.
 */
export type OutgoingMessage =
  | { channel: "whatsapp"; addressId: number; text: string; file?: OutgoingFile }
  | { channel: "mail"; addressId: number; text: string; files: OutgoingFile[]; subject: string; replyTo?: string };

/** A note the user posts among the contact's messages, its text "" for files alone. */
export interface NewNote {
  text: string;
  files: OutgoingFile[];
}

/** A WhatsApp message's media, fetched: shown from its data URL, or too large for one and opened by
 *  the system's own app (`contacts.openMedia`). */
export type MediaResult = (ActionDone & ({ dataUrl: string } | { tooLarge: true })) | ActionRefused;

/** What saving a copy of a message's media or a mail's attachment came to: saved under the file name
 *  `saved`, none where the user cancelled the dialog, or refused. */
export type MediaSaveResult = (ActionDone & { saved?: string }) | ActionRefused;

/** What adding a mail address to a contact came to: done, naming the contact merged in where the address
 *  was another's (its tabs to close), or refused. */
export type AddressAdded = (ActionDone & { merged?: number }) | ActionRefused;

/** The linked WhatsApp account: its number, the name it shows, the device TET is linked as on the phone. */
export interface WhatsAppAccount {
  phone: string;
  name: string;
  device: string;
}

/**
 * Where linking WhatsApp stands: nothing linked; linking, showing the phone a code that expires
 * (a new one asked for by linking again); linked and loading the chats the phone hands over; linked,
 * connected or reconnecting (its account known once connected).
 */
export type WhatsAppStatus =
  | { state: "unlinked" }
  | { state: "linking"; qr?: string; expired?: boolean }
  | { state: "syncing"; account: WhatsAppAccount }
  | { state: "linked"; account?: WhatsAppAccount; connected: boolean };

/** Whether WhatsApp is linked: its chats are there, loaded or loading. */
export function isLinked(status: WhatsAppStatus): boolean {
  return status.state === "linked" || status.state === "syncing";
}

/** The mail account, signed in as its address: read over IMAP (`host`, `port`), sent from over SMTP. */
export interface MailAccount {
  email: string;
  host: string;
  port: number;
  smtpHost: string;
  smtpPort: number;
}

/** What signing in takes: the account and its password, an app password where the host asks for one. */
export interface MailSignIn extends MailAccount {
  password: string;
}

/**
 * Where the mail account stands: none signed in; signed in, connected or reconnecting, reading the
 * folders named once connected; or refused, the server no longer taking the password, until the user
 * signs in again.
 */
export type MailStatus =
  { state: "signedOut" } | { state: "signedIn"; account: MailAccount; connected: boolean; folders: string[]; refused?: true };

/** What a contact is called as a file, as an issue is (`trackedFileName`): in its tab, in the layout
 *  that brings it back, where `tet-ctl contacts-open` opens it, and the file a tab opened on one of its
 *  messages reads. */
export function contactFileName(contactId: number): string {
  return `contact-${contactId}.md`;
}

/** Whether the text is an email address, as far as TET checks one before the server: a name, an @,
 *  a domain, no space. */
export function isEmailAddress(text: string): boolean {
  return /^[^\s@]+@[^\s@]+$/.test(text);
}

/** A WhatsApp number as typed with its country code — after a plus or 00, written with spaces, dashes,
 *  dots, slashes or brackets — as its digits alone, as `ContactAddress.phone` holds them; undefined for
 *  anything else, a number without its country code too. */
export function whatsappNumberOf(text: string): string | undefined {
  const typed = text.replace(/[\s\-./()]/g, "");
  const digits = typed.startsWith("+") ? typed.slice(1) : typed.startsWith("00") ? typed.slice(2) : undefined;
  // E.164: at most 15 digits, the country code never starting with 0.
  return digits !== undefined && /^[1-9]\d{6,14}$/.test(digits) ? digits : undefined;
}

/** An address in words: a number with its plus, an email address as it is. */
export function addressWords(address: ContactAddress): string {
  if (address.channel === "mail") {
    return address.email;
  }
  return address.phone ? `+${address.phone}` : "Hidden number";
}

/** The name a contact is shown by: TET's, else the one its first named address gives, else its first
 *  address. */
export function contactName(contact: Pick<Contact, "name" | "addresses">): string {
  if (contact.name) {
    return contact.name;
  }
  const labelled = contact.addresses.find((address) => address.label);
  if (labelled) {
    return labelled.label;
  }
  return contact.addresses.length > 0 ? addressWords(contact.addresses[0]) : "Unknown";
}

/** Whether the contact writes on the channel. */
export function reaches(contact: Pick<Contact, "addresses">, channel: Channel): boolean {
  return contact.addresses.some((address) => address.channel === channel);
}

/** A WhatsApp message's media in words, where it is not shown itself: "[Image]", "[Voice message 0:12]". */
export function mediaWords(media: Pick<MessageMedia, "kind" | "fileName" | "seconds">): string {
  const length = media.seconds ? ` ${Math.floor(media.seconds / 60)}:${String(media.seconds % 60).padStart(2, "0")}` : "";
  switch (media.kind) {
    case "image":
      return "[Image]";
    case "video":
      return `[Video${length}]`;
    case "audio":
      return `[Audio${length}]`;
    case "voice":
      return `[Voice message${length}]`;
    case "document":
      return media.fileName ? `[Document: ${media.fileName}]` : "[Document]";
    case "sticker":
      return "[Sticker]";
  }
}
