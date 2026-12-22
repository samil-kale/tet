import {
  BufferJSON,
  getContentType,
  isLidUser,
  isPnUser,
  jidEncode,
  jidNormalizedUser,
  normalizeMessageContent,
  proto,
  PSA_WID,
  toNumber,
  WAMessageStubType,
  type AnyMessageContent,
  type BaileysEventMap,
  type Contact,
  type WAMessage,
  type WAMessageUpdate,
} from "baileys";
import type { MessageMedia, MessageReactions, OutgoingFile } from "../../shared/types/contacts";
import { UNKNOWN_TYPE } from "./media-file";
import type { StoredWhatsAppMessage } from "./protocol";

/** The most of a message's text kept: a pasted log cut there, never an address's whole store. */
const MAX_TEXT = 32 * 1024;

/** WhatsApp's own account, telling of its service in a chat of its own: no one, and WhatsApp answers
 *  no query about it, not even for its profile picture. */
const ANNOUNCEMENTS = jidNormalizedUser(PSA_WID);

/** Whether the id is WhatsApp's own account (`ANNOUNCEMENTS`). */
export function isAnnouncements(jid: string): boolean {
  return jidNormalizedUser(jid) === ANNOUNCEMENTS;
}

/** One person's chat: a phone number's, or the LID WhatsApp hides it behind. A group, a status, a
 *  broadcast, a channel, a bot or WhatsApp's own account is none. */
export function isDirectChat(jid: string | null | undefined): jid is string {
  return !!jid && (isPnUser(jid) === true || isLidUser(jid) === true) && !isAnnouncements(jid);
}

/** A user's id without its device, as every chat of theirs names them. */
export function userJid(jid: string): string {
  return jidNormalizedUser(jid);
}

/** The number a phone-number id holds; none for a LID. */
export function phoneOf(jid: string): string | undefined {
  return isPnUser(jid) ? jid.slice(0, jid.indexOf("@")).split(":")[0] : undefined;
}

/** The id WhatsApp names a number's chat by, `phoneOf`'s other way round. */
export function phoneJidOf(phone: string): string {
  return jidEncode(phone, "s.whatsapp.net");
}

/** A message of a direct chat, as the store takes it: whose chat (and its other id, the LID or the
 *  number WhatsApp sends beside it), the name its sender gives, and the message. */
export interface IncomingMessage {
  jid: string;
  altJid?: string;
  pushName?: string;
  message: StoredWhatsAppMessage;
}

/** What changes a kept message: a new text, or deleted for everyone. */
export type MessageChange = { jid: string; altJid?: string; id: string } & ({ text: string } | { deleted: true });

/** A reaction to a kept message: whose it is, and its emoji, "" for one taken back. */
export interface ReactionChange {
  jid: string;
  altJid?: string;
  id: string;
  by: keyof MessageReactions;
  emoji: string;
}

/** Content types that only carry what another message does (a reaction, an edit, keys): no message. */
const SKIPPED = new Set<string>([
  "protocolMessage",
  "reactionMessage",
  "encReactionMessage",
  "senderKeyDistributionMessage",
  "pollUpdateMessage",
  "keepInChatMessage",
  "pinInChatMessage",
  "messageContextInfo",
  "encEventResponseMessage",
  "secretEncryptedMessage",
]);

/** How a message names another whose picture or video it carries again in a higher quality (an HD
 *  photo's second upload): the phone shows the two as one, with this one's media. */
const COPIES = new Set<proto.MessageAssociation.AssociationType | null | undefined>([
  proto.MessageAssociation.AssociationType.HD_IMAGE_DUAL_UPLOAD,
  proto.MessageAssociation.AssociationType.HD_VIDEO_DUAL_UPLOAD,
  proto.MessageAssociation.AssociationType.ORIGINAL_IMAGE_DUAL_UPLOAD,
  proto.MessageAssociation.AssociationType.ORIGINAL_VIDEO_DUAL_UPLOAD,
]);

/** A protobuf number, as Baileys hands it: a number, or a Long. */
type Long = Parameters<typeof toNumber>[0];

function textOf(text: string | null | undefined): string {
  return (text ?? "").slice(0, MAX_TEXT);
}

function lengthOf(value: number | Long | null | undefined): number | undefined {
  const number = value === null || value === undefined ? 0 : toNumber(value);
  return number > 0 ? number : undefined;
}

function media(
  kind: MessageMedia["kind"],
  content: { mimetype?: string | null; fileLength?: number | Long | null },
  extra: Partial<MessageMedia> = {},
): MessageMedia {
  return {
    kind,
    ...(content.mimetype && { mimetype: content.mimetype }),
    ...(lengthOf(content.fileLength) !== undefined && { size: lengthOf(content.fileLength) }),
    ...extra,
  };
}

/** A message's text and media. */
interface Content {
  text: string;
  media?: MessageMedia;
}

/** How each kind of content TET shows reads, by its type; any other is a "[Message]". */
const READERS: Partial<Record<keyof proto.IMessage, (content: proto.IMessage) => Content>> = {
  conversation: (content) => ({ text: textOf(content.conversation) }),
  extendedTextMessage: (content) => ({ text: textOf(content.extendedTextMessage?.text) }),
  imageMessage: ({ imageMessage: image = {} }) => ({ text: textOf(image?.caption), media: media("image", image ?? {}) }),
  videoMessage: ({ videoMessage: video = {} }) => ({
    text: textOf(video?.caption),
    media: media("video", video ?? {}, secondsOf(video?.seconds)),
  }),
  ptvMessage: ({ ptvMessage: video = {} }) => ({
    text: textOf(video?.caption),
    media: media("video", video ?? {}, secondsOf(video?.seconds)),
  }),
  audioMessage: ({ audioMessage: audio = {} }) => ({
    text: "",
    media: media(audio?.ptt ? "voice" : "audio", audio ?? {}, secondsOf(audio?.seconds)),
  }),
  documentMessage: ({ documentMessage: document = {} }) => ({
    text: textOf(document?.caption),
    media: media("document", document ?? {}, document?.fileName ? { fileName: document.fileName } : {}),
  }),
  stickerMessage: ({ stickerMessage: sticker = {} }) => ({ text: "", media: media("sticker", sticker ?? {}) }),
  locationMessage: () => ({ text: "[Location]" }),
  liveLocationMessage: () => ({ text: "[Location]" }),
  contactMessage: () => ({ text: "[Contact]" }),
  contactsArrayMessage: () => ({ text: "[Contact]" }),
  pollCreationMessage: ({ pollCreationMessage: poll }) => ({ text: textOf(`[Poll] ${poll?.name ?? ""}`.trim()) }),
  pollCreationMessageV2: ({ pollCreationMessageV2: poll }) => ({ text: textOf(`[Poll] ${poll?.name ?? ""}`.trim()) }),
  pollCreationMessageV3: ({ pollCreationMessageV3: poll }) => ({ text: textOf(`[Poll] ${poll?.name ?? ""}`.trim()) }),
};

function secondsOf(value: number | null | undefined): Partial<MessageMedia> {
  const seconds = lengthOf(value);
  return seconds === undefined ? {} : { seconds };
}

/** A message's text and media, from its content; undefined for one that is no message of its own. */
export function contentOf(message: proto.IMessage | null | undefined): Content | undefined {
  const content = normalizeMessageContent(message);
  const type = getContentType(content);
  if (!content || !type || SKIPPED.has(type)) {
    return undefined;
  }
  return READERS[type]?.(content) ?? { text: "[Message]" };
}

/** The id of the message whose media `message` carries again in a higher quality (`COPIES`); none
 *  for any other. */
function copyOf(message: proto.IMessage | null | undefined): string | undefined {
  const association = message?.messageContextInfo?.messageAssociation;
  return (COPIES.has(association?.associationType) && association?.parentMessageKey?.id) || undefined;
}

/** The reactions a message of a direct chat is handed with (a new device's history); undefined for none. */
function reactionsOf(reactions: proto.IReaction[] | null | undefined): MessageReactions | undefined {
  const given: MessageReactions = {};
  for (const { key, text } of reactions ?? []) {
    if (text) {
      given[key?.fromMe ? "own" : "contact"] = text;
    }
  }
  return given.own || given.contact ? given : undefined;
}

/** A message of a direct chat as kept; undefined for anything else (a group's, a system notice, a
 *  reaction, which `reactionChange` reads, an edit or deletion, which `messageChange` does). A copy of another's media in a higher
 *  quality (`COPIES`) is kept as that one, by its id (`mediaCopy`). */
export function incomingMessage(message: WAMessage): IncomingMessage | undefined {
  const { key } = message;
  if (!isDirectChat(key.remoteJid) || !key.id || message.messageStubType) {
    return undefined;
  }
  const content = contentOf(message.message);
  if (!content) {
    return undefined;
  }
  const copied = copyOf(message.message);
  const reactions = reactionsOf(message.reactions);
  const stored: StoredWhatsAppMessage = {
    channel: "whatsapp",
    id: copied ?? key.id,
    at: toNumber(message.messageTimestamp ?? 0) * 1000,
    fromMe: key.fromMe === true,
    text: content.text,
    ...(reactions && { reactions }),
    ...(content.media && {
      media: content.media,
      source: JSON.stringify({ key, message: message.message }, BufferJSON.replacer),
      ...(copied && { mediaCopy: true }),
    }),
  };
  return {
    jid: userJid(key.remoteJid),
    ...(isDirectChat(key.remoteJidAlt) && { altJid: userJid(key.remoteJidAlt) }),
    ...(message.pushName && !stored.fromMe && { pushName: message.pushName }),
    message: stored,
  };
}

/** What a message the user writes is sent as: its text, no preview of a link in it fetched; or its file,
 *  the text its caption. A picture and a video every phone shows are sent as such, any other file as a
 *  document under its name. */
export function outgoingContent(text: string, file: OutgoingFile | undefined): AnyMessageContent {
  if (!file) {
    return { text, linkPreview: null };
  }
  const { name, mimetype } = file;
  const content = Buffer.from(file.dataBase64, "base64");
  const caption = text === "" ? undefined : text;
  switch (mimetype) {
    case "image/jpeg":
    case "image/png":
      return { image: content, mimetype, caption };
    case "video/mp4":
      return { video: content, mimetype, caption };
    default:
      return { document: content, mimetype: mimetype || UNKNOWN_TYPE, fileName: name, caption };
  }
}

/** An edit or a deletion of a direct chat's message, as Baileys tells of them; undefined for any
 *  other update (a receipt, a status). */
export function messageChange({ key, update }: WAMessageUpdate): MessageChange | undefined {
  if (!isDirectChat(key.remoteJid) || !key.id) {
    return undefined;
  }
  const at = { jid: userJid(key.remoteJid), ...(isDirectChat(key.remoteJidAlt) && { altJid: userJid(key.remoteJidAlt) }), id: key.id };
  if (update.message === null && update.messageStubType === WAMessageStubType.REVOKE) {
    return { ...at, deleted: true };
  }
  const edited = update.message?.editedMessage?.message;
  const content = edited ? contentOf(edited) : undefined;
  return content ? { ...at, text: content.text } : undefined;
}

/** A reaction in a direct chat, as Baileys tells of it: `key` the message it is to, the reaction's own
 *  key its chat and whose it is; undefined for one in any other chat. */
export function reactionChange({ key, reaction }: BaileysEventMap["messages.reaction"][number]): ReactionChange | undefined {
  const chat = reaction.key;
  if (!isDirectChat(chat?.remoteJid) || !key.id) {
    return undefined;
  }
  // Baileys keeps the chat's other id on the key, which the protobuf's type does not name.
  const { remoteJidAlt } = chat as WAMessage["key"];
  return {
    jid: userJid(chat.remoteJid),
    ...(isDirectChat(remoteJidAlt) && { altJid: userJid(remoteJidAlt) }),
    id: key.id,
    by: chat.fromMe ? "own" : "contact",
    emoji: reaction.text ?? "",
  };
}

/** The name the user's phone gives a contact, else the one it gives itself. */
export function contactNameOf(contact: Partial<Contact>): string | undefined {
  return contact.name || contact.notify || contact.verifiedName || undefined;
}

/** A stored message's key and content again, for Baileys to fetch its media. */
export function sourceMessage(source: string): WAMessage {
  return JSON.parse(source, BufferJSON.reviver) as WAMessage;
}
