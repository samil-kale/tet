import * as fs from "node:fs";
import * as path from "node:path";
import {
  PICTURE_SIZES,
  type Channel,
  type Contact,
  type ContactAddress,
  type ContactChange,
  type ContactField,
  type ContactMessage,
  type ContactMessages,
  type MailMessage,
  type MessageCursor,
  type MessagePreview,
  type MessageReactions,
  type NoteMessage,
  type PictureSize,
  type WhatsAppMessage,
} from "../../shared/types/contacts";
import { hasStrings, isRecord, logFailure, readJson, writeJson } from "../util/json-file";
import { mediaFileName, safeFileName } from "./media-file";
import type { PictureLookup, StoredMailMessage, StoredMessage, StoredWhatsAppMessage } from "./protocol";
import { isDirectChat } from "./whatsapp-normalize";

/** The most messages kept of one WhatsApp address: the newest. */
export const MAX_MESSAGES = 5000;

/** The most mails kept of one mail address: the newest. */
export const MAX_MAILS = 10;

/** How long a change waits for others before it is written, so a history sync writes each address once. */
const WRITE_DELAY_MS = 1000;

/** How many addresses' messages stay read: those of the open tabs and the newest written. */
const CACHED_ADDRESSES = 30;

export const DAY_MS = 24 * 60 * 60 * 1000;

/** A contact as `contacts.json` keeps it: what TET knows of it, and its addresses by id. */
interface ContactRecord {
  name: string;
  company: string;
  notes: string;
  fields: ContactField[];
  projects: string[];
  addresses: number[];
  /** The user created it (New Contact), typed an address of it (Edit Contact) or detached one, rather than
   *  a message at its first sight. */
  created?: true;
  /** How many notes its file holds, and how many of them are not done; unset without one. */
  posted?: { notes: number; open: number };
}

/** What every address keeps: the name its channel gives it, when the user last saw its messages (a
 *  message of the contact's after it is unread), and its newest message. */
interface AddressBase {
  label: string;
  readAt: number;
  last?: MessagePreview;
}

/** A WhatsApp profile picture kept in its address's media folder: when it was fetched, and its type. */
interface KeptPicture {
  at: number;
  type: string;
}

/** A WhatsApp address: every id WhatsApp names it by, the number either holds, and its profile
 *  picture, kept or none to show (unset until asked for), the large one kept beside once asked for. */
interface WhatsAppRecord extends AddressBase {
  channel: "whatsapp";
  jids: string[];
  phone?: string;
  picture?: KeptPicture | "none";
  largePicture?: KeptPicture;
}

/** An email address: `history` once its older mails were searched for. */
interface MailRecord extends AddressBase {
  channel: "mail";
  email: string;
  history?: true;
}

type AddressRecord = WhatsAppRecord | MailRecord;

/** An address as the user typed it: a mail address, or a WhatsApp number by its ids (the number's, and
 *  its LID where known). */
export type TypedAddress = { channel: "mail"; email: string } | { channel: "whatsapp"; jids: string[]; phone: string };

/** Where reading a mail folder stopped: its UIDVALIDITY, the newest uid read, and how many days back it was
 *  read for new senders, unset where that was not noted. */
export interface FolderState {
  uidValidity: string;
  lastUid: number;
  days?: number;
}

/** A kept mail as the mail connection checks it is still on the server: where it was last read. */
export interface KeptMail {
  addressId: number;
  id: string;
  folder: string;
  uid: number;
  uidValidity: string;
}

/** A kept WhatsApp message with media, as the WhatsApp connection fetches it unasked. */
export interface KeptMedia {
  addressId: number;
  message: StoredWhatsAppMessage;
}

/** A mail address as the mail connection asks after it: whether its contact is one the user touched,
 *  whose history is then searched for. */
export interface MailAddressState {
  id: number;
  email: string;
  history: boolean;
  kept: boolean;
}

interface ContactsFile {
  nextId: number;
  nextAddressId: number;
  contacts: Record<string, ContactRecord>;
  addresses: Record<string, AddressRecord>;
  /** The names the phone's address book gives, by WhatsApp's id: an address first seen later takes its own. */
  names: Record<string, string>;
  /** Each mail folder read, by its path. */
  folders: Record<string, FolderState>;
  /** The mail account's addresses besides the one signed in with, lower case: each it sent mail from. */
  ownEmails: string[];
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

function fieldsOf(value: unknown): ContactField[] {
  return Array.isArray(value) ? value.filter((entry): entry is ContactField => hasStrings(entry, "key", "value")) : [];
}

function previewOf(value: unknown): MessagePreview | undefined {
  if (!isRecord(value) || typeof value.at !== "number" || typeof value.text !== "string") {
    return undefined;
  }
  return {
    channel: value.channel === "mail" ? "mail" : "whatsapp",
    at: value.at,
    fromMe: value.fromMe === true,
    text: value.text,
    ...(typeof value.media === "string" && { media: value.media as MessagePreview["media"] }),
  };
}

function keptPictureOf(value: unknown): KeptPicture | undefined {
  return isRecord(value) && typeof value.at === "number" && typeof value.type === "string" ? { at: value.at, type: value.type } : undefined;
}

function pictureOf(value: unknown): WhatsAppRecord["picture"] {
  return value === "none" ? "none" : keptPictureOf(value);
}

/** The address's picture of `size` as kept, if it is. */
function keptPicture(record: WhatsAppRecord, size: PictureSize): KeptPicture | undefined {
  if (size === "large") {
    return record.largePicture;
  }
  return record.picture === "none" ? undefined : record.picture;
}

function addressRecordOf(value: unknown): AddressRecord | undefined {
  if (!hasStrings(value, "label")) {
    return undefined;
  }
  const last = previewOf(value.last);
  const base = { label: value.label as string, readAt: typeof value.readAt === "number" ? value.readAt : 0, ...(last && { last }) };
  if (value.channel === "mail" && typeof value.email === "string") {
    return { channel: "mail", email: value.email, ...base, ...(value.history === true && { history: true }) };
  }
  if (value.channel === "whatsapp") {
    const jids = strings(value.jids);
    // A WhatsApp address is a person's chat alone (`isDirectChat`): one of WhatsApp's own account is none.
    if (!jids.every(isDirectChat)) {
      return undefined;
    }
    const picture = pictureOf(value.picture);
    const largePicture = keptPictureOf(value.largePicture);
    return {
      channel: "whatsapp",
      jids,
      ...(typeof value.phone === "string" && { phone: value.phone }),
      ...base,
      ...(picture && { picture }),
      ...(largePicture && { largePicture }),
    };
  }
  return undefined;
}

function contactRecordOf(value: unknown): ContactRecord | undefined {
  if (!hasStrings(value, "name", "company", "notes") || !Array.isArray(value.addresses)) {
    return undefined;
  }
  return {
    name: value.name as string,
    company: value.company as string,
    notes: value.notes as string,
    fields: fieldsOf(value.fields),
    projects: strings(value.projects),
    addresses: value.addresses.filter((id): id is number => Number.isInteger(id)),
    ...(value.created === true && { created: true }),
    ...(isRecord(value.posted) &&
      typeof value.posted.notes === "number" &&
      typeof value.posted.open === "number" && { posted: { notes: value.posted.notes, open: value.posted.open } }),
  };
}

function messageOf(value: unknown): StoredMessage | undefined {
  if (!hasStrings(value, "id", "text") || typeof value.at !== "number" || (value.channel !== "whatsapp" && value.channel !== "mail")) {
    return undefined;
  }
  return value as unknown as StoredMessage;
}

function noteOf(value: unknown): NoteMessage | undefined {
  if (!hasStrings(value, "id", "text") || typeof value.at !== "number" || value.channel !== "note" || !Array.isArray(value.attachments)) {
    return undefined;
  }
  return value as unknown as NoteMessage;
}

/** Whether the user touched the contact: created it, named it, kept something of it, posted a note, put it in a
 *  project or merged two of them. One untouched is only someone who wrote. */
function isKept(record: ContactRecord): boolean {
  return (
    record.created === true ||
    record.posted !== undefined ||
    record.name !== "" ||
    record.company !== "" ||
    record.notes !== "" ||
    record.fields.length > 0 ||
    record.projects.length > 0 ||
    record.addresses.length > 1
  );
}

function previewOfMessage(message: StoredMessage): MessagePreview {
  if (message.channel === "mail") {
    return { channel: "mail", at: message.at, fromMe: message.fromMe, text: message.subject || message.text.split("\n", 1)[0] };
  }
  if (message.deleted) {
    return { channel: "whatsapp", at: message.at, fromMe: message.fromMe, text: "[Deleted]" };
  }
  return {
    channel: "whatsapp",
    at: message.at,
    fromMe: message.fromMe,
    text: message.text,
    ...(message.media && { media: message.media.kind }),
  };
}

/** The order of a contact's messages: by time, then by id. */
function compare(a: { at: number; id: string }, b: { at: number; id: string }): number {
  return a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** TET's id of a message (`MessageBase.id`): its address and its channel's own id. */
export function messageIdOf(addressId: number, ownId: string): string {
  return `${addressId}:${ownId}`;
}

/** The address and the channel's own id `messageIdOf` made into one; undefined for anything else. */
export function parseMessageId(id: string): { addressId: number; ownId: string } | undefined {
  const at = id.indexOf(":");
  const addressId = Number(id.slice(0, at));
  return at > 0 && Number.isInteger(addressId) ? { addressId, ownId: id.slice(at + 1) } : undefined;
}

/** What a note's id starts with, in place of an address: `parseMessageId` reads none in it. */
const NOTE_ID_PREFIX = "note:";

/** The id of a new note, `ownId` unique among all notes. */
export function noteIdOf(ownId: string): string {
  return `${NOTE_ID_PREFIX}${ownId}`;
}

/** Whether the id is a note's, not a channel's message's. */
export function isNoteId(id: string): boolean {
  return id.startsWith(NOTE_ID_PREFIX);
}

/** A message as the window gets it: its address named, without what fetching its media takes or
 *  where it lies on the server. */
function shown(addressId: number, message: StoredMessage): ContactMessage {
  const id = messageIdOf(addressId, message.id);
  if (message.channel === "mail") {
    const copy: Partial<StoredMailMessage> & MailMessage = { ...message, id, addressId };
    delete copy.folder;
    delete copy.uid;
    delete copy.uidValidity;
    delete copy.thread;
    return copy;
  }
  const copy: Partial<StoredWhatsAppMessage> & WhatsAppMessage = { ...message, id, addressId };
  delete copy.source;
  delete copy.mediaCopy;
  return copy;
}

/** What a contact waits on the user for, most pressing first: a message unread, then a note not done. */
function listRank(contact: Contact): number {
  return contact.unread ? 0 : contact.openNotes ? 1 : 2;
}

/**
 * The contacts and their messages, under `~/.tet/contacts/`: `contacts.json`, and a file of messages
 * per address (`messages/<address id>.json`, oldest first, the newest `MAX_MESSAGES` or `MAX_MAILS` kept), so moving
 * an address to another contact moves no message. The user's notes are the contact's, not an address's:
 * a file of them per contact (`notes/<contact id>.json`, oldest first, all kept). Run in the contacts process alone, which writes them
 * a moment after they change (`flush` writes at once). A file that cannot be read starts empty.
 */
export class ContactStore {
  private readonly file: ContactsFile;
  /** Each WhatsApp address's id by every id WhatsApp names it by. */
  private readonly jids = new Map<string, number>();
  /** Each mail address's id by its address, lower case. */
  private readonly emails = new Map<string, number>();
  /** Each address's contact. */
  private readonly owners = new Map<number, number>();
  /** Each address's messages as read, newest used last. */
  private readonly cache = new Map<number, StoredMessage[]>();
  private readonly dirtyAddresses = new Set<number>();
  /** The contacts whose messages changed since the last write. */
  private readonly messagesChanged = new Set<number>();
  private contactsDirty = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly dir: string,
    /** Told once changes are written: the contacts whose messages changed among them. */
    private readonly changed: (contactIds: number[]) => void = () => undefined,
    /** Told of a write that failed a moment after its change, nobody waiting on it. */
    private readonly failed: (error: unknown) => void = () => undefined,
  ) {
    const parsed = readJson(this.contactsFile());
    const file: ContactsFile = { nextId: 1, nextAddressId: 1, contacts: {}, addresses: {}, names: {}, folders: {}, ownEmails: [] };
    if (isRecord(parsed)) {
      for (const [id, value] of Object.entries(isRecord(parsed.addresses) ? parsed.addresses : {})) {
        const record = addressRecordOf(value);
        if (/^[1-9]\d*$/.test(id) && record) {
          file.addresses[id] = record;
          file.nextAddressId = Math.max(file.nextAddressId, Number(id) + 1);
        }
      }
      for (const [id, value] of Object.entries(isRecord(parsed.contacts) ? parsed.contacts : {})) {
        const record = contactRecordOf(value);
        if (/^[1-9]\d*$/.test(id) && record) {
          // An address belongs to one contact: the first naming it.
          record.addresses = record.addresses.filter((address) => file.addresses[address] && !this.owners.has(address));
          if (record.addresses.length > 0) {
            file.contacts[id] = record;
            file.nextId = Math.max(file.nextId, Number(id) + 1);
            record.addresses.forEach((address) => this.owners.set(address, Number(id)));
          }
        }
      }
      for (const key of ["nextId", "nextAddressId"] as const) {
        const stored = parsed[key];
        if (typeof stored === "number" && stored > file[key]) {
          file[key] = stored;
        }
      }
      for (const [jid, name] of Object.entries(isRecord(parsed.names) ? parsed.names : {})) {
        if (typeof name === "string") {
          file.names[jid] = name;
        }
      }
      for (const [folder, state] of Object.entries(isRecord(parsed.folders) ? parsed.folders : {})) {
        if (hasStrings(state, "uidValidity") && typeof state.lastUid === "number") {
          file.folders[folder] = {
            uidValidity: state.uidValidity as string,
            lastUid: state.lastUid,
            ...(typeof state.days === "number" && { days: state.days }),
          };
        }
      }
      file.ownEmails = strings(parsed.ownEmails).map((email) => email.toLowerCase());
    }
    this.file = file;
    for (const [id, record] of Object.entries(file.addresses)) {
      if (!this.owners.has(Number(id))) {
        // An address no contact names is a contact of its own.
        this.newContact([Number(id)]);
      }
      this.index(Number(id), record);
    }
  }

  /** The address found again by each id WhatsApp names it by, or by its email address. */
  private index(id: number, record: AddressRecord): void {
    if (record.channel === "whatsapp") {
      record.jids.forEach((jid) => this.jids.set(jid, id));
    } else {
      this.emails.set(record.email.toLowerCase(), id);
    }
  }

  private contactsFile(): string {
    return path.join(this.dir, "contacts.json");
  }

  private messagesDir(): string {
    return path.join(this.dir, "messages");
  }

  private messagesFile(addressId: number): string {
    return path.join(this.messagesDir(), `${addressId}.json`);
  }

  private notesFile(contactId: number): string {
    return path.join(this.dir, "notes", `${contactId}.json`);
  }

  /** Where a note's files lie, apart from any contact, so a merge moves none. */
  noteDir(noteId: string): string {
    return path.join(this.dir, "media", "notes", safeFileName(noteId));
  }

  /** Where an address's fetched media and attachments lie. */
  mediaDir(addressId: number): string {
    return path.join(this.dir, "media", String(addressId));
  }

  /** Where a WhatsApp message's media is kept once fetched. */
  mediaFile(addressId: number, { id, media }: StoredWhatsAppMessage): string {
    return path.join(this.mediaDir(addressId), mediaFileName(id, media?.mimetype, media?.fileName));
  }

  /** Where a mail's fetched attachments lie (`attachmentFile`). */
  attachmentsDir(addressId: number, messageId: string): string {
    return path.join(this.mediaDir(addressId), safeFileName(messageId));
  }

  /** What was fetched of a message deleted, as it no longer shows it. One a program holds open stays. */
  private dropFiles(addressId: number, message: StoredMessage): void {
    const fetched = message.channel === "mail" ? this.attachmentsDir(addressId, message.id) : this.mediaFile(addressId, message);
    logFailure("delete a message's media", () => fs.rmSync(fetched, { recursive: true, force: true }));
  }

  private record(id: number): ContactRecord {
    const record = this.file.contacts[id];
    if (!record) {
      throw new Error("No such contact");
    }
    return record;
  }

  private address(id: number): AddressRecord {
    const record = this.file.addresses[id];
    if (!record) {
      throw new Error("No such address");
    }
    return record;
  }

  private newContact(addresses: number[]): number {
    const id = this.file.nextId++;
    this.file.contacts[id] = { name: "", company: "", notes: "", fields: [], projects: [], addresses };
    addresses.forEach((address) => this.owners.set(address, id));
    this.touchContacts();
    return id;
  }

  /** A new address, `contactId`'s where given, else a contact of its own. */
  private newAddress(record: AddressRecord, contactId?: number): number {
    const id = this.file.nextAddressId++;
    this.file.addresses[id] = record;
    this.index(id, record);
    if (contactId === undefined) {
      this.newContact([id]);
    } else {
      this.record(contactId).addresses.push(id);
      this.owners.set(id, contactId);
      this.touchContacts();
    }
    return id;
  }

  private contactOf(id: number, record: ContactRecord): Contact {
    const addresses = record.addresses.map((addressId) => [addressId, this.address(addressId)] as const);
    const last = addresses
      .flatMap(([, address]) => address.last ?? [])
      .reduce<MessagePreview | undefined>((newest, preview) => (!newest || preview.at > newest.at ? preview : newest), undefined);
    return {
      id,
      name: record.name,
      company: record.company,
      notes: record.notes,
      fields: record.fields.map((field) => ({ ...field })),
      projects: [...record.projects],
      addresses: addresses.map(([addressId, address]): ContactAddress =>
        address.channel === "mail"
          ? { id: addressId, channel: "mail", email: address.email, label: address.label }
          : {
              id: addressId,
              channel: "whatsapp",
              ...(address.phone && { phone: address.phone }),
              label: address.label,
              ...(address.picture && { picture: address.picture === "none" ? "none" : address.picture.at }),
            },
      ),
      ...(last && { last }),
      unread: addresses.some(([, address]) => address.last !== undefined && !address.last.fromMe && address.last.at > address.readAt),
      ...(record.posted && record.posted.open > 0 && { openNotes: record.posted.open }),
    };
  }

  /** Every contact: the unread first, then those with a note not done, then the rest, each newest message first. */
  contacts(): Contact[] {
    return Object.entries(this.file.contacts)
      .map(([id, record]) => this.contactOf(Number(id), record))
      .sort((a, b) => listRank(a) - listRank(b) || (b.last?.at ?? 0) - (a.last?.at ?? 0) || a.id - b.id);
  }

  contact(id: number): Contact {
    return this.contactOf(id, this.record(id));
  }

  /** The contact with the id; undefined for one not kept (merged into another, pruned). */
  find(id: number): Contact | undefined {
    const record = this.file.contacts[id];
    return record && this.contactOf(id, record);
  }

  /** The contact an address belongs to. */
  ownerOf(addressId: number): number {
    const owner = this.owners.get(addressId);
    if (owner === undefined) {
      throw new Error("No such address");
    }
    return owner;
  }

  /** The id WhatsApp first named the address by, which its profile picture is asked for by; none for
   *  a mail address. */
  whatsappJidOf(addressId: number): string | undefined {
    const record = this.address(addressId);
    return record.channel === "whatsapp" ? record.jids[0] : undefined;
  }

  /** Where the address's profile picture of `size` and `type` is kept. */
  pictureFile(addressId: number, size: PictureSize, type: string): string {
    return path.join(this.mediaDir(addressId), mediaFileName(size === "large" ? "picture-large" : "picture", type, undefined));
  }

  /** The address's profile picture of `size`: kept, with its file; none to show; or not asked for yet
   *  (a mail address has none). */
  picture(addressId: number, size: PictureSize): PictureLookup {
    const record = this.address(addressId);
    if (record.channel !== "whatsapp" || record.picture === "none") {
      return { none: true };
    }
    const picture = keptPicture(record, size);
    if (picture) {
      const file = this.pictureFile(addressId, size, picture.type);
      if (fs.existsSync(file)) {
        return { kept: { path: file, type: picture.type } };
      }
    }
    return { unknown: true };
  }

  /** The address's profile picture of `size` as WhatsApp answered: fetched and kept now, or none to
   *  show, which goes for both sizes. */
  setPicture(addressId: number, size: PictureSize, picture: KeptPicture | "none"): void {
    const record = this.address(addressId);
    if (record.channel !== "whatsapp") {
      return;
    }
    if (picture === "none") {
      this.dropPictures(addressId, record);
      record.picture = "none";
    } else {
      this.dropPicture(addressId, record, size, picture.type);
      if (size === "large") {
        record.largePicture = picture;
      } else {
        record.picture = picture;
      }
    }
    this.touchContacts();
  }

  /** WhatsApp told of a new profile picture, or that there is none: the ones kept go, and a new one is
   *  asked for once the address is shown again. */
  pictureChanged(addressId: number, removed: boolean): void {
    const record = this.address(addressId);
    if (record.channel !== "whatsapp") {
      return;
    }
    this.dropPictures(addressId, record);
    if (removed) {
      record.picture = "none";
    } else {
      delete record.picture;
    }
    this.touchContacts();
  }

  /** The kept picture's file of `size` deleted, but where it is of the type about to be written over it. */
  private dropPicture(addressId: number, record: WhatsAppRecord, size: PictureSize, keptType: string | undefined): void {
    const picture = keptPicture(record, size);
    if (picture && picture.type !== keptType) {
      fs.rmSync(this.pictureFile(addressId, size, picture.type), { force: true });
    }
  }

  /** Both sizes' files deleted, and the large one forgotten: neither shows the picture now named. */
  private dropPictures(addressId: number, record: WhatsAppRecord): void {
    for (const size of PICTURE_SIZES) {
      this.dropPicture(addressId, record, size, undefined);
    }
    delete record.largePicture;
  }

  /** The id of the address WhatsApp names by `jid` (or `altJid`), none where it is not yet one. */
  whatsappAddressOf(jid: string, altJid?: string): number | undefined {
    return this.jids.get(jid) ?? (altJid === undefined ? undefined : this.jids.get(altJid));
  }

  /**
   * The WhatsApp address named by `jid` (and `altJid`, its other id), made at its first sight with a
   * contact of its own: each id it is named by is noted, so either finds it again. `phone` is the
   * number either id holds.
   */
  ensureWhatsApp(jid: string, altJid: string | undefined, phone: string | undefined): number {
    const ids = altJid === undefined ? [jid] : [jid, altJid];
    let id = this.whatsappAddressOf(jid, altJid);
    if (id === undefined) {
      id = this.newAddress({ channel: "whatsapp", jids: [], label: this.nameOf(ids), readAt: 0 });
    }
    const record = this.address(id);
    if (record.channel !== "whatsapp") {
      throw new Error("Not a WhatsApp address");
    }
    for (const known of ids) {
      if (!this.jids.has(known)) {
        this.jids.set(known, id);
        record.jids.push(known);
        this.touchContacts();
      }
    }
    if (phone && !record.phone) {
      record.phone = phone;
      this.touchContacts();
    }
    return id;
  }

  /** The name kept of the first of WhatsApp's ids that has one (`setWhatsAppName`), "" for none. */
  private nameOf(jids: readonly string[]): string {
    return jids.map((jid) => this.file.names[jid]).find(Boolean) ?? "";
  }

  /** The name the phone's address book (or the contact) gives `jid`, kept for an address seen later. */
  setWhatsAppName(jid: string, name: string): void {
    if (this.file.names[jid] !== name) {
      this.file.names[jid] = name;
      this.touchContacts();
    }
    const id = this.jids.get(jid);
    if (id !== undefined && this.address(id).label !== name) {
      this.address(id).label = name;
      this.touchContacts();
    }
  }

  /** A name the address's owner gives itself, taken where none is known. */
  offerName(addressId: number, name: string): void {
    const record = this.address(addressId);
    if (!record.label) {
      record.label = name;
      this.touchContacts();
    }
  }

  /** The id of the mail address, none where it is not yet one. */
  mailAddressOf(email: string): number | undefined {
    return this.emails.get(email.toLowerCase());
  }

  /** The mail address, made at its first sight with a contact of its own; `name` as its mails give it. */
  ensureMail(email: string, name: string): number {
    const known = this.mailAddressOf(email);
    if (known !== undefined) {
      this.offerName(known, name);
      return known;
    }
    return this.newAddress({ channel: "mail", email, label: name, readAt: 0 });
  }

  /** Every mail address, and whether its contact is one the user touched (`isKept`). */
  mailAddresses(): MailAddressState[] {
    return Object.entries(this.file.addresses).flatMap(([id, record]) =>
      record.channel === "mail"
        ? [{ id: Number(id), email: record.email, history: record.history === true, kept: isKept(this.record(this.ownerOf(Number(id)))) }]
        : [],
    );
  }

  /** The mail address's older mails were searched for. One replaced meanwhile (`edit`) is left. */
  setHistory(addressId: number): void {
    const record: AddressRecord | undefined = this.file.addresses[addressId];
    if (record?.channel === "mail" && !record.history) {
      record.history = true;
      this.touchContacts();
    }
  }

  folderState(folder: string): FolderState | undefined {
    return this.file.folders[folder];
  }

  setFolderState(folder: string, state: FolderState): void {
    const before = this.folderState(folder);
    if (before?.uidValidity !== state.uidValidity || before.lastUid !== state.lastUid || before.days !== state.days) {
      this.file.folders[folder] = state;
      this.touchContacts();
    }
  }

  /** Whether the mail account sent mail from the address (`addOwnEmail`). */
  isOwnEmail(email: string): boolean {
    return this.file.ownEmails.includes(email.toLowerCase());
  }

  /** An address the mail account sent mail from: a mail naming it names the user, never a contact. */
  addOwnEmail(email: string): void {
    if (!this.isOwnEmail(email)) {
      this.file.ownEmails.push(email.toLowerCase());
      this.touchContacts();
    }
  }

  /** How many of the address's messages are kept: `MAX_MAILS` of a mail address, `MAX_MESSAGES` else. */
  private maxMessagesOf(addressId: number): number {
    return this.address(addressId).channel === "mail" ? MAX_MAILS : MAX_MESSAGES;
  }

  /** The address's messages as its file holds them. */
  private readMessages(addressId: number): StoredMessage[] {
    const parsed = readJson(this.messagesFile(addressId));
    return Array.isArray(parsed) ? parsed.flatMap((entry) => messageOf(entry) ?? []).slice(-this.maxMessagesOf(addressId)) : [];
  }

  /** The same for a look at many addresses, past the cache: it would push out those in use. */
  private peekMessages(addressId: number): StoredMessage[] {
    return this.cache.get(addressId) ?? this.readMessages(addressId);
  }

  /** The address's messages, kept read. The caller may change them in place, then calls `touchAddress`. */
  private messagesOf(addressId: number): StoredMessage[] {
    let messages = this.cache.get(addressId);
    if (messages) {
      this.cache.delete(addressId);
    } else {
      messages = this.readMessages(addressId);
    }
    this.cache.set(addressId, messages);
    for (const [cached] of this.cache) {
      if (this.cache.size <= CACHED_ADDRESSES) {
        break;
      }
      // Never the one asked for: a change of it would be lost.
      if (cached !== addressId && !this.dirtyAddresses.has(cached)) {
        this.cache.delete(cached);
      }
    }
    return messages;
  }

  /**
   * Messages of the address, new or newer than those kept, merged in by id (`merged`), oldest first.
   * Its preview follows its newest; one of the user's own marks it read up to it, and so does, with `read`,
   * one not kept yet, for what a first look at an address finds. What no longer fits goes with its files.
   */
  addMessages(addressId: number, added: StoredMessage[], read = false): void {
    if (added.length === 0) {
      return;
    }
    const before = new Map(this.messagesOf(addressId).map((message) => [message.id, message]));
    const byId = new Map(before);
    for (const message of added) {
      byId.set(message.id, this.merged(addressId, byId.get(message.id), message));
    }
    const sorted = [...byId.values()].sort(compare);
    const messages = sorted.slice(-this.maxMessagesOf(addressId));
    for (const message of sorted.slice(0, sorted.length - messages.length)) {
      if (before.has(message.id)) {
        this.dropFiles(addressId, message);
      }
    }
    this.cache.set(addressId, messages);
    this.touchAddress(addressId);
    const record = this.address(addressId);
    const newest = messages[messages.length - 1];
    if (!record.last || newest.at >= record.last.at) {
      record.last = previewOfMessage(newest);
    }
    const seen = added.filter((message) => message.fromMe || (read && !before.has(message.id)));
    const readUpTo = seen.reduce((at, message) => Math.max(at, message.at), 0);
    if (readUpTo > record.readAt) {
      record.readAt = readUpTo;
    }
    this.touchContacts();
  }

  /**
   * `message` merged into the one kept under its id. A WhatsApp message's copy in a higher quality
   * (`mediaCopy`) gives it its media alone, arriving before or after it: the message's own media
   * replaces no copy's, and is deleted where it was fetched already.
   */
  private merged(addressId: number, kept: StoredMessage | undefined, message: StoredMessage): StoredMessage {
    if (kept?.channel !== "whatsapp" || message.channel !== "whatsapp") {
      return { ...kept, ...message };
    }
    if (!message.mediaCopy) {
      return kept.mediaCopy ? { ...kept, ...message, media: kept.media, source: kept.source, mediaCopy: true } : { ...kept, ...message };
    }
    const replaced: StoredWhatsAppMessage = { ...kept, media: message.media, source: message.source, mediaCopy: true };
    if (!kept.mediaCopy) {
      if (kept.media) {
        this.dropFiles(addressId, kept);
      }
      // Gone was the message's own media, not its copy's.
      delete replaced.mediaGone;
    }
    return replaced;
  }

  /** Every kept mail. */
  keptMails(): KeptMail[] {
    return Object.entries(this.file.addresses).flatMap(([id, record]) => {
      if (record.channel !== "mail") {
        return [];
      }
      const addressId = Number(id);
      return this.peekMessages(addressId).flatMap((message) =>
        message.channel === "mail"
          ? [{ addressId, id: message.id, folder: message.folder, uid: message.uid, uidValidity: message.uidValidity }]
          : [],
      );
    });
  }

  /** The WhatsApp messages with media still to be had, sent since `since`, of the contacts in a project,
   *  newest first. */
  recentMedia(since: number): KeptMedia[] {
    return Object.values(this.file.contacts)
      .filter((record) => record.projects.length > 0)
      .flatMap((record) => record.addresses)
      .filter((addressId) => this.address(addressId).channel === "whatsapp" && (this.address(addressId).last?.at ?? 0) >= since)
      .flatMap((addressId) =>
        this.peekMessages(addressId).flatMap((message) =>
          message.channel === "whatsapp" && message.at >= since && message.media && message.source && !message.mediaGone
            ? [{ addressId, message }]
            : [],
        ),
      )
      .sort((a, b) => compare(b.message, a.message));
  }

  /** A kept mail gone from the server, its fetched attachments with it; its address's preview follows the newest left, or goes with
   *  the last. One not kept is left. */
  removeMail(addressId: number, messageId: string): void {
    const messages = this.messagesOf(addressId);
    const index = messages.findIndex((message) => message.id === messageId);
    if (index < 0) {
      return;
    }
    const [gone] = messages.splice(index, 1);
    this.dropFiles(addressId, gone);
    this.touchAddress(addressId);
    if (index === messages.length) {
      const record = this.address(addressId);
      const newest = messages[messages.length - 1];
      if (newest) {
        record.last = previewOfMessage(newest);
      } else {
        delete record.last;
      }
      this.touchContacts();
    }
  }

  /** A kept WhatsApp message changed: edited to `text`, or deleted for everyone, its fetched media with it.
   *  One not kept is left. */
  changeMessage(addressId: number, messageId: string, change: { text: string } | { deleted: true }): void {
    const messages = this.messagesOf(addressId);
    const index = messages.findIndex((message) => message.id === messageId);
    const message = messages[index];
    if (message?.channel !== "whatsapp") {
      return;
    }
    if ("deleted" in change) {
      this.dropFiles(addressId, message);
    }
    messages[index] =
      "deleted" in change
        ? { channel: "whatsapp", id: message.id, at: message.at, fromMe: message.fromMe, text: "", deleted: true }
        : { ...message, text: change.text, edited: true };
    this.touchAddress(addressId);
    if (index === messages.length - 1) {
      this.address(addressId).last = previewOfMessage(messages[index]);
      this.touchContacts();
    }
  }

  /** A kept WhatsApp message by WhatsApp's own id; undefined for one not kept. */
  private whatsappMessage(addressId: number, messageId: string): StoredWhatsAppMessage | undefined {
    const message = this.messagesOf(addressId).find((kept) => kept.id === messageId);
    return message?.channel === "whatsapp" ? message : undefined;
  }

  /** What `by` reacted to a kept WhatsApp message with, "" for a reaction taken back. One not kept, or
   *  deleted, is left. */
  setReaction(addressId: number, messageId: string, by: keyof MessageReactions, emoji: string): void {
    const message = this.whatsappMessage(addressId, messageId);
    if (!message || message.deleted) {
      return;
    }
    const reactions = { ...message.reactions };
    if (emoji) {
      reactions[by] = emoji;
    } else {
      delete reactions[by];
    }
    if (reactions.own || reactions.contact) {
      message.reactions = reactions;
    } else {
      delete message.reactions;
    }
    this.touchAddress(addressId);
  }

  /** A kept WhatsApp message's media can be fetched no more. One not kept is left. */
  setMediaGone(addressId: number, messageId: string): void {
    const message = this.whatsappMessage(addressId, messageId);
    if (!message) {
      return;
    }
    message.mediaGone = true;
    this.touchAddress(addressId);
  }

  /** The user saw the address's messages up to `at`, here or on the phone. */
  markAddressRead(addressId: number, at: number): void {
    const record = this.address(addressId);
    if (at > record.readAt) {
      record.readAt = at;
      this.touchContacts();
    }
  }

  /** The user saw the contact's messages up to `at`. */
  markRead(contactId: number, at: number): void {
    this.record(contactId).addresses.forEach((address) => this.markAddressRead(address, at));
  }

  /**
   * The newest `limit` of the contact's messages before `before` (the newest without), of every
   * address and its notes among them, or of `channel`'s alone, oldest first. A mail kept under two of its addresses shows once.
   */
  messages(contactId: number, before: MessageCursor | undefined, limit: number, channel?: Channel): ContactMessages {
    const mails = new Set<string>();
    const sent = this.record(contactId)
      .addresses.filter((addressId) => channel === undefined || this.address(addressId).channel === channel)
      .flatMap((addressId) => this.messagesOf(addressId).map((message) => shown(addressId, message)));
    const all = [...sent, ...(channel === undefined ? this.notesOf(contactId) : [])].sort(compare).filter((message) => {
      if (message.channel !== "mail") {
        return true;
      }
      const own = parseMessageId(message.id)?.ownId ?? message.id;
      if (mails.has(own)) {
        return false;
      }
      mails.add(own);
      return true;
    });
    const end = before === undefined ? -1 : all.findIndex((message) => compare(message, before) >= 0);
    const until = end === -1 ? all.length : end;
    const start = Math.max(0, until - limit);
    return { messages: all.slice(start, until), more: start > 0 };
  }

  /** One of the contact's messages as kept, with its address; undefined for one no longer kept. */
  message(contactId: number, messageId: string): { addressId: number; message: StoredMessage } | undefined {
    const parsed = parseMessageId(messageId);
    if (!parsed || !this.record(contactId).addresses.includes(parsed.addressId)) {
      return undefined;
    }
    const message = this.messagesOf(parsed.addressId).find((kept) => kept.id === parsed.ownId);
    return message && { addressId: parsed.addressId, message };
  }

  /** One of the contact's messages or notes marked done, or no longer. */
  setDone(contactId: number, messageId: string, done: boolean): void {
    const mark = (message: StoredMessage | NoteMessage): void => {
      if (done) {
        message.done = true;
      } else {
        delete message.done;
      }
    };
    if (isNoteId(messageId)) {
      this.changeNote(contactId, messageId, mark);
      return;
    }
    const found = this.message(contactId, messageId);
    if (!found) {
      throw new Error("The message is no longer kept");
    }
    mark(found.message);
    this.touchAddress(found.addressId);
  }

  /** The contact's notes as its file holds them. */
  private notesOf(contactId: number): NoteMessage[] {
    const parsed = readJson(this.notesFile(contactId));
    return Array.isArray(parsed) ? parsed.flatMap((entry) => noteOf(entry) ?? []) : [];
  }

  /** The contact's notes, written at once: only the user changes them, one at a time. */
  private writeNotes(contactId: number, notes: NoteMessage[]): void {
    const record = this.record(contactId);
    const file = this.notesFile(contactId);
    if (notes.length > 0) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      writeJson(file, notes);
      record.posted = { notes: notes.length, open: notes.filter((note) => !note.done).length };
    } else {
      fs.rmSync(file, { force: true });
      delete record.posted;
    }
    this.messagesChanged.add(contactId);
    this.touchContacts();
  }

  /** One of the contact's notes; undefined for one no longer kept. */
  note(contactId: number, noteId: string): NoteMessage | undefined {
    this.record(contactId);
    return this.notesOf(contactId).find((note) => note.id === noteId);
  }

  /** A note the user posted, its files in `noteDir` already. */
  addNote(contactId: number, note: NoteMessage): void {
    this.record(contactId);
    this.writeNotes(contactId, [...this.notesOf(contactId), note].sort(compare));
  }

  private changeNote(contactId: number, noteId: string, change: (note: NoteMessage) => void): void {
    this.record(contactId);
    const notes = this.notesOf(contactId);
    const note = notes.find((kept) => kept.id === noteId);
    if (!note) {
      throw new Error("The note is no longer kept");
    }
    change(note);
    this.writeNotes(contactId, notes);
  }

  editNote(contactId: number, noteId: string, text: string): void {
    this.changeNote(contactId, noteId, (note) => {
      note.text = text;
    });
  }

  /** The note gone with its files; one no longer kept is left. */
  removeNote(contactId: number, noteId: string): void {
    if (!this.note(contactId, noteId)) {
      return;
    }
    this.writeNotes(
      contactId,
      this.notesOf(contactId).filter((note) => note.id !== noteId),
    );
    fs.rmSync(this.noteDir(noteId), { recursive: true, force: true });
  }

  /** The WhatsApp messages of the day `messageId` was sent on, up to it, of its address. */
  dayUpTo(contactId: number, messageId: string): WhatsAppMessage[] {
    const found = this.message(contactId, messageId);
    if (found?.message.channel !== "whatsapp") {
      throw new Error("The message is no longer kept");
    }
    const messages = this.messagesOf(found.addressId);
    const index = messages.indexOf(found.message);
    const day = new Date(found.message.at).toDateString();
    let start = index;
    while (start > 0 && new Date(messages[start - 1].at).toDateString() === day) {
      start--;
    }
    return messages.slice(start, index + 1).flatMap((message) => {
      const kept = shown(found.addressId, message);
      return kept.channel === "whatsapp" ? [kept] : [];
    });
  }

  /** The mails of the contact `messageId` answers (In-Reply-To, References), oldest first, it last. */
  threadUpTo(contactId: number, messageId: string): MailMessage[] {
    const found = this.message(contactId, messageId);
    if (found?.message.channel !== "mail") {
      throw new Error("The mail is no longer kept");
    }
    const selected = found.message;
    const answered = new Set(selected.thread);
    const before = new Map<string, MailMessage>();
    for (const addressId of this.record(contactId).addresses) {
      for (const message of this.messagesOf(addressId)) {
        if (message.channel === "mail" && answered.has(message.id) && message.at <= selected.at && !before.has(message.id)) {
          before.set(message.id, shown(addressId, message) as MailMessage);
        }
      }
    }
    return [...[...before.values()].sort(compare), shown(found.addressId, selected) as MailMessage];
  }

  update(contactId: number, change: ContactChange): void {
    const record = this.record(contactId);
    if (change.name !== undefined) {
      record.name = change.name.trim();
    }
    if (change.company !== undefined) {
      record.company = change.company.trim();
    }
    if (change.notes !== undefined) {
      record.notes = change.notes;
    }
    if (change.fields !== undefined) {
      const keys = new Set<string>();
      record.fields = [];
      for (const { key, value } of change.fields) {
        const trimmed = key.trim();
        if (trimmed && !keys.has(trimmed.toLowerCase())) {
          keys.add(trimmed.toLowerCase());
          record.fields.push({ key: trimmed, value: value.trim() });
        }
      }
    }
    if (change.projects !== undefined) {
      record.projects = [...new Set(change.projects)];
    }
    this.touchContacts();
  }

  /**
   * `fromId` taken into `intoId`, and gone: its addresses, projects and posted notes join, a name or company the
   * other lacks fills it, both notes are kept, and its fields join where the other has none of the name.
   */
  merge(fromId: number, intoId: number): void {
    if (fromId === intoId) {
      throw new Error("A contact cannot be merged into itself");
    }
    const from = this.record(fromId);
    const into = this.record(intoId);
    into.addresses.push(...from.addresses);
    from.addresses.forEach((address) => this.owners.set(address, intoId));
    into.name ||= from.name;
    into.company ||= from.company;
    into.notes = [into.notes, from.notes].filter(Boolean).join("\n\n");
    const keys = new Set(into.fields.map((field) => field.key.toLowerCase()));
    into.fields.push(...from.fields.filter((field) => !keys.has(field.key.toLowerCase())));
    into.projects = [...new Set([...into.projects, ...from.projects])];
    if (from.posted) {
      this.writeNotes(intoId, [...this.notesOf(intoId), ...this.notesOf(fromId)].sort(compare));
      fs.rmSync(this.notesFile(fromId), { force: true });
    }
    delete this.file.contacts[fromId];
    this.messagesChanged.add(intoId);
    this.touchContacts();
  }

  /** The address taken off the contact into one of its own, its messages with it; answers that
   *  contact's id. The notes stay. A contact keeps one address at least. Both are then ones the user
   *  touched: neither goes as an old sender (`prune`). */
  detach(contactId: number, addressId: number): number {
    const record = this.record(contactId);
    if (!record.addresses.includes(addressId)) {
      throw new Error("The address is not the contact's");
    }
    if (record.addresses.length === 1) {
      throw new Error("A contact keeps one address at least");
    }
    record.addresses = record.addresses.filter((address) => address !== addressId);
    const detached = this.newContact([addressId]);
    record.created = true;
    this.record(detached).created = true;
    this.messagesChanged.add(contactId);
    this.messagesChanged.add(detached);
    return detached;
  }

  /**
   * The mail address added to the contact: made where it is none yet; taken from the contact holding
   * it, which is merged in, answered as `merged`. Nothing changes where it is the contact's already.
   */
  addMailAddress(contactId: number, email: string): { merged?: number } {
    this.record(contactId);
    const known = this.mailAddressOf(email);
    if (known === undefined) {
      this.newTyped({ channel: "mail", email }, contactId);
      return {};
    }
    const owner = this.ownerOf(known);
    if (owner === contactId) {
      return {};
    }
    this.merge(owner, contactId);
    return { merged: owner };
  }

  /**
   * A contact the user created (`ContactRecord.created`), named `name` ("" for the one its channels
   * give), in `projects`, of the addresses typed, each one no contact has yet. Answers its id.
   */
  create(contact: { name: string; projects: string[]; addresses: TypedAddress[] }): number {
    if (contact.addresses.length === 0) {
      throw new Error("A contact keeps one address at least");
    }
    if (contact.addresses.some((typed) => this.typedAddressOf(typed) !== undefined)) {
      throw new Error("The address is another contact's already");
    }
    const id = this.newContact([]);
    this.record(id).created = true;
    this.update(id, { name: contact.name, projects: contact.projects });
    contact.addresses.forEach((typed) => this.newTyped(typed, id));
    return id;
  }

  /** The id of the address typed, none where no contact has it. */
  typedAddressOf(typed: TypedAddress): number | undefined {
    return typed.channel === "mail" ? this.mailAddressOf(typed.email) : this.whatsappAddressOf(typed.jids[0], typed.jids[1]);
  }

  /** The address typed, made the contact's. */
  private newTyped(typed: TypedAddress, contactId: number): number {
    if (typed.channel === "mail") {
      return this.newAddress({ channel: "mail", email: typed.email, label: "", readAt: 0 }, contactId);
    }
    const { jids, phone } = typed;
    return this.newAddress({ channel: "whatsapp", jids: [...jids], phone, label: this.nameOf(jids), readAt: 0 }, contactId);
  }

  /**
   * The contact as the user edited it: `change` taken, and each address typed, one no contact has yet,
   * made the contact's. It takes the place of `over`, the address it was typed over, where that has no
   * message; else it joins beside it, as a message stays under the address it came by. The number of
   * `over` itself, which WhatsApp hid until now, is noted there.
   */
  edit(contactId: number, change: ContactChange, addresses: { over?: number; typed: TypedAddress }[]): void {
    const record = this.record(contactId);
    for (const { over, typed } of addresses) {
      if (over !== undefined && !record.addresses.includes(over)) {
        throw new Error("The contact no longer has this address");
      }
      const known = this.typedAddressOf(typed);
      if (known !== undefined && known !== over) {
        throw new Error("The address is another contact's already");
      }
    }
    this.update(contactId, change);
    for (const { over, typed } of addresses) {
      if (this.typedAddressOf(typed) !== undefined) {
        if (typed.channel === "whatsapp") {
          this.ensureWhatsApp(typed.jids[0], typed.jids[1], typed.phone);
        }
        continue;
      }
      const id = this.newTyped(typed, contactId);
      record.created = true;
      if (over !== undefined && this.messagesOf(over).length === 0) {
        record.addresses = record.addresses.filter((address) => address !== id).map((address) => (address === over ? id : address));
        this.dropAddress(over);
      }
    }
  }

  /** A removed project, taken off every contact. */
  forgetProject(projectId: string): void {
    for (const record of Object.values(this.file.contacts)) {
      if (record.projects.includes(projectId)) {
        record.projects = record.projects.filter((project) => project !== projectId);
        this.touchContacts();
      }
    }
  }

  /** An address's messages and media gone; the address stays. */
  private dropMessages(addressId: number): void {
    this.cache.delete(addressId);
    this.dirtyAddresses.delete(addressId);
    fs.rmSync(this.messagesFile(addressId), { force: true });
    fs.rmSync(this.mediaDir(addressId), { recursive: true, force: true });
    const record = this.address(addressId);
    delete record.last;
    record.readAt = 0;
    if (record.channel === "mail") {
      delete record.history;
    } else {
      delete record.picture;
      delete record.largePicture;
    }
    this.messagesChanged.add(this.ownerOf(addressId));
  }

  /** An address gone with its messages and media; its contact's list is the caller's to change. */
  private dropAddress(addressId: number): void {
    this.dropMessages(addressId);
    const record = this.address(addressId);
    if (record.channel === "whatsapp") {
      record.jids.forEach((jid) => this.jids.delete(jid));
    } else {
      this.emails.delete(record.email.toLowerCase());
    }
    this.owners.delete(addressId);
    delete this.file.addresses[addressId];
  }

  /**
   * A contact the user never touched (`isKept`), known by one mail address alone, whose newest mail is
   * older than `days`: gone with its mails, as someone who wrote once and was let be. Answers how
   * many went.
   */
  prune(days: number, now: number): number {
    const limit = now - days * DAY_MS;
    let pruned = 0;
    for (const [id, record] of Object.entries(this.file.contacts)) {
      const address = record.addresses.length === 1 ? this.address(record.addresses[0]) : undefined;
      if (address?.channel !== "mail" || isKept(record) || (address.last?.at ?? 0) >= limit) {
        continue;
      }
      this.dropAddress(record.addresses[0]);
      this.messagesChanged.delete(Number(id));
      delete this.file.contacts[id];
      pruned++;
    }
    if (pruned > 0) {
      this.touchContacts();
    }
    return pruned;
  }

  /** Every message and media of the channel gone, as unlinking WhatsApp or signing out of mail leaves
   *  it: the addresses and contacts stay, with what the user typed of them. */
  wipe(channel: Channel): void {
    for (const [id, record] of Object.entries(this.file.addresses)) {
      if (record.channel === channel) {
        this.dropMessages(Number(id));
      }
    }
    if (channel === "mail") {
      this.file.folders = {};
      this.file.ownEmails = [];
    }
    this.contactsDirty = true;
    this.flush();
  }

  private touchAddress(addressId: number): void {
    this.dirtyAddresses.add(addressId);
    this.messagesChanged.add(this.ownerOf(addressId));
    this.schedule();
  }

  private touchContacts(): void {
    this.contactsDirty = true;
    this.schedule();
  }

  private schedule(): void {
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      try {
        this.flush();
      } catch (error) {
        this.failed(error);
      }
    }, WRITE_DELAY_MS);
  }

  /** Writes what changed now; throws when a file cannot be written, the rest kept for the next try. */
  flush(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    const addresses = [...this.dirtyAddresses];
    if (addresses.length > 0) {
      fs.mkdirSync(this.messagesDir(), { recursive: true });
    }
    for (const id of addresses) {
      writeJson(this.messagesFile(id), this.cache.get(id) ?? []);
      this.dirtyAddresses.delete(id);
    }
    const contacts = this.contactsDirty;
    if (contacts) {
      fs.mkdirSync(this.dir, { recursive: true });
      writeJson(this.contactsFile(), this.file);
      this.contactsDirty = false;
    }
    const changed = [...this.messagesChanged].filter((id) => this.file.contacts[id] !== undefined);
    this.messagesChanged.clear();
    if (addresses.length > 0 || contacts || changed.length > 0) {
      this.changed(changed);
    }
  }
}
