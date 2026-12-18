import type { Contact, MailMessage, WhatsAppAccount, WhatsAppMessage } from "../../shared/types/contacts";

/**
 * Why WhatsApp's connection closed, read off Baileys' `DisconnectReason` (never an error's words):
 * logged out on the phone; restarting once a code was scanned; taken by another client; a session the
 * phone no longer knows; anything else, worth connecting again.
 */
export type CloseReason = "loggedOut" | "restartRequired" | "replaced" | "mismatch" | "lost";

/** What the WhatsApp connection tells unasked. */
export type WhatsAppEvent =
  /** A code for the phone to scan; each replaces the one before. */
  | { type: "qr"; qr: string }
  /** Connected as the linked account; `newLogin` right after a scan, while the phone hands over chats. */
  | { type: "open"; account: WhatsAppAccount; newLogin: boolean }
  | { type: "close"; reason: CloseReason }
  /** The phone handed over the chats it hands a new device. */
  | { type: "synced" };

/** What the mail connection tells unasked: it closed, not asked to, or a mail sent has no copy in the
 *  sent mail, as it could not be written there. */
export type MailEvent = { type: "close" } | { type: "copyFailed" };

/** What the contacts process tells the main process unasked (`UtilityOptions.onEvent`). */
export type HostEvent =
  | { type: "whatsapp"; event: WhatsAppEvent }
  | { type: "mail"; event: MailEvent }
  /** The contacts as they now are, and those whose messages changed. */
  | { type: "changed"; contacts: Contact[]; messages: number[] }
  /** Something went wrong beside a call, said without a contact's name or a message's text. */
  | { type: "error"; message: string };

/**
 * A WhatsApp message as the contacts process keeps it, in its address's file: its id WhatsApp's own,
 * `source` holding what downloading its media takes (its key and content, through Baileys'
 * `BufferJSON`), where it has any.
 */
export interface StoredWhatsAppMessage extends Omit<WhatsAppMessage, "addressId"> {
  source?: string;
  /** Its `media` and `source` are its copy's in a higher quality, a message of its own naming it
   *  (`incomingMessage`), which the message's own media never replaces. */
  mediaCopy?: true;
}

/**
 * A mail as the contacts process keeps it, in its address's file: its id its Message-ID (else
 * `<uidValidity>-<uid>`), where it lies on the server, for fetching an attachment, and the
 * Message-IDs it answers (In-Reply-To, References), for its thread.
 */
export interface StoredMailMessage extends Omit<MailMessage, "addressId"> {
  folder: string;
  uid: number;
  uidValidity: string;
  thread: string[];
}

export type StoredMessage = StoredWhatsAppMessage | StoredMailMessage;

/**
 * A contact's message sent to an agent, with what it is read with: a WhatsApp message with the
 * messages of its day before it and the path of its media where it could be fetched; a mail with the
 * mails of its thread before it and the paths of its attachments that could be.
 */
export type AgentMessage =
  | { channel: "whatsapp"; contact: Contact; messages: WhatsAppMessage[]; mediaPath?: string }
  | { channel: "mail"; contact: Contact; messages: MailMessage[]; attachmentPaths: string[] };

/** A WhatsApp address's profile picture as kept: its file and type; none to show; or not asked for yet. */
export type PictureLookup = { kept: { path: string; type: string } } | { none: true } | { unknown: true };

/** What asking WhatsApp for a profile picture came to: its URL, none to show, or not connected to ask. */
export type PictureAsked = { url: string } | { none: true } | { offline: true };

/** A message's media or attachment fetched to a file of its own. */
export interface FetchedMedia {
  path: string;
  size: number;
  mimetype: string;
  /** The sender's name of the file, where it gave one that the file is not kept under. */
  fileName?: string;
}

/** What connecting to the mail server came to: connected, reading the folders named, or not, and
 *  whether the server refused the password (`authenticationFailed`, never its words). */
export type MailConnectResult = { ok: true; folders: string[] } | { ok: false; refused: boolean; error: string };
