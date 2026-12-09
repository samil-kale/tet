import type { ChatContact, ChatMessage, WhatsAppAccount } from "../../shared/types/chats";

/**
 * Why the connection closed, read off Baileys' `DisconnectReason` (never an error's words): logged out
 * on the phone; restarting once a code was scanned; taken by another client; a session the phone no
 * longer knows; anything else, worth connecting again.
 */
export type CloseReason = "loggedOut" | "restartRequired" | "replaced" | "mismatch" | "lost";

/** What the WhatsApp process tells the main process unasked (`UtilityOptions.onEvent`). */
export type HostEvent =
  /** A code for the phone to scan; each replaces the one before. */
  | { type: "qr"; qr: string }
  /** Connected as the linked account; `newLogin` right after a scan, while the phone hands over chats. */
  | { type: "open"; account: WhatsAppAccount; newLogin: boolean }
  | { type: "close"; reason: CloseReason }
  /** The phone handed over the chats it hands a new device. */
  | { type: "synced" }
  /** The contacts as they now are, and those whose chats changed. */
  | { type: "changed"; contacts: ChatContact[]; chats: number[] }
  /** Something went wrong beside a call, said without a contact's name or a message's text. */
  | { type: "error"; message: string };

/**
 * A message as the WhatsApp process keeps it: `source` holds what downloading its media takes (its
 * key and content, through Baileys' `BufferJSON`), where it has any.
 */
export interface StoredMessage extends ChatMessage {
  source?: string;
}

/** A contact's message sent to an agent: the contact, the messages of its day up to it, and the path
 *  of its media where it has any that could be fetched. */
export interface AgentChat {
  contact: ChatContact;
  messages: ChatMessage[];
  mediaPath?: string;
}

/** A message's media fetched to a file of its own. */
export interface FetchedMedia {
  path: string;
  size: number;
  mimetype: string;
}
