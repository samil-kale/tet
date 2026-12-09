import type { ActionDone, ActionRefused } from "./action";

/** What a message carries besides text: a voice message is a recorded audio, apart from a sent file. */
export type ChatMediaKind = "image" | "video" | "audio" | "voice" | "document" | "sticker";

/** A message's media, as WhatsApp describes it: fetched only once asked for (`whatsapp.media`). */
export interface ChatMedia {
  kind: ChatMediaKind;
  mimetype?: string;
  fileName?: string;
  /** A recording's length. */
  seconds?: number;
  /** Bytes, as the sender's phone said. */
  size?: number;
}

/** One message of a chat: the contact's, or the user's own (`fromMe`), written on the phone. */
export interface ChatMessage {
  /** WhatsApp's id of it, unique within its chat. */
  id: string;
  /** When it was sent, in ms. */
  at: number;
  fromMe: boolean;
  /** Its text, or its media's caption; "" for neither. Something TET shows no other way (a location,
   *  a contact card, a poll) is a word in brackets. */
  text: string;
  media?: ChatMedia;
  edited?: true;
  /** Deleted for everyone: no text and no media is left. */
  deleted?: true;
}

/** A contact's newest message, as its row shows it. */
export interface ChatPreview {
  at: number;
  fromMe: boolean;
  text: string;
  media?: ChatMediaKind;
}

/**
 * A WhatsApp contact: one person's chat with the user. Its id is TET's own, given at its first sight
 * and kept, so a project's files hold a number, never a phone number or a name.
 */
export interface ChatContact {
  id: number;
  /** TET's name for it, "" for none (`contactName`). */
  name: string;
  /** The name the phone's address book or the contact gives it, "" for none. */
  whatsappName: string;
  /** Digits with the country code; none where WhatsApp hides the number. */
  phone?: string;
  company: string;
  notes: string;
  /** The ids of the projects it is assigned to. */
  projects: string[];
  last?: ChatPreview;
  /** Whether a message of the contact came after the user last saw the chat. */
  unread: boolean;
}

/** What the user changes of a contact; a field left out stays. */
export interface ChatContactChange {
  /** "" gives the WhatsApp name back. */
  name?: string;
  company?: string;
  notes?: string;
  projects?: string[];
}

/** A page of a chat, oldest first, and whether older ones are kept. */
export interface ChatMessages {
  messages: ChatMessage[];
  more: boolean;
}

/** A message's media, fetched: shown from its data URL, or too large for one and opened by the
 *  system's own app (`whatsapp.openMedia`). */
export type ChatMediaResult = (ActionDone & ({ dataUrl: string } | { tooLarge: true })) | ActionRefused;

/** The linked account: its number, the name it shows, the device TET is linked as on the phone. */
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

/** The name a contact is shown by: TET's, else WhatsApp's, else its number. */
export function contactName(contact: Pick<ChatContact, "name" | "whatsappName" | "phone">): string {
  return contact.name || contact.whatsappName || (contact.phone ? `+${contact.phone}` : "Hidden number");
}

/** A message's media in words, where it is not shown itself: "[Image]", "[Voice message 0:12]". */
export function mediaWords(media: Pick<ChatMedia, "kind" | "fileName" | "seconds">): string {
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
