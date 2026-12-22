import * as fs from "node:fs";
import * as path from "node:path";
import {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  generateMessageIDV2,
  isJidBroadcast,
  isJidGroup,
  isJidNewsletter,
  makeWASocket,
  useMultiFileAuthState,
  type AnyMessageContent,
  type BaileysEventMap,
  type BinaryNode,
  type SocketConfig,
  type WAMessage,
} from "baileys";
import type { OutgoingFile, PictureSize, WhatsAppAccount } from "../../shared/types/contacts";
import { inTurn, settledWithin } from "../util/async";
import { DAY_MS, messageIdOf, type ContactStore } from "./contact-store";
import { mediaFileName, writeMedia } from "./media-file";
import type { CloseReason, FetchedMedia, PictureAsked, StoredWhatsAppMessage, WhatsAppEvent } from "./protocol";
import {
  contactNameOf,
  incomingMessage,
  isAnnouncements,
  isDirectChat,
  messageChange,
  outgoingContent,
  phoneOf,
  reactionChange,
  sourceMessage,
  userJid,
} from "./whatsapp-normalize";

/** Baileys' own log, kept quiet: what TET needs of it arrives as events. */
const SILENT: SocketConfig["logger"] = {
  level: "silent",
  child: () => SILENT,
  trace: () => undefined,
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

/** The device TET is linked as: "TET", on this machine's system, as the phone lists it. */
const BROWSER = Browsers.appropriate("TET");

/** Each close Baileys names that is not just a connection lost. */
const CLOSE_REASONS: Partial<Record<number, CloseReason>> = {
  [DisconnectReason.loggedOut]: "loggedOut",
  [DisconnectReason.restartRequired]: "restartRequired",
  [DisconnectReason.connectionReplaced]: "replaced",
  [DisconnectReason.multideviceMismatch]: "mismatch",
};

/** What WhatsApp answers a profile picture's query with where there is none to show: hidden from the
 *  user by the contact's privacy (401), or none set (404). Baileys hands the code as its error's `data`. */
const PICTURE_NONE = new Set<unknown>([401, 404]);

/** How long a close waits for WhatsApp to answer it: a connection that no longer answers would hold
 *  it for the WebSocket's close handshake, half a minute. */
const CLOSE_WAIT_MS = 2000;

/** What WhatsApp's media server answers a link past its expiry with. Baileys asks the phone for the
 *  media again only on 404 and 410, so TET asks on this one itself. */
const MEDIA_EXPIRED = 403;

/** What the phone answers when asked for a message's media again and no longer has it
 *  (`MediaRetryNotification`'s NOT_FOUND), as Baileys' error carries it. */
const MEDIA_NOT_ON_PHONE = 404;

/** Why a message's media can be fetched no more, as the user is told. */
const MEDIA_GONE = "WhatsApp's copy has expired and your phone no longer has it";

/** How far back media is fetched unasked: WhatsApp's copy of older media has mostly expired. */
const FETCHED_DAYS = 30;

/** The largest media fetched unasked; a larger one, or a video, waits until asked for. */
const MAX_FETCHED_BYTES = 20 * 1024 * 1024;

/** The answer WhatsApp gives every message sent, as Baileys' socket emits it: refused where it carries an
 *  `error`. `sendMessage` is done before it arrives, and tells of no refusal. */
const MESSAGE_ACK = "CB:ack,class:message";

/** How long a message sent waits for that answer. */
const ACK_WAIT_MS = 20 * 1000;

/** The HTTP status a Baileys error carries, as its Boom's `output.statusCode`. */
function statusOf(error: unknown): number | undefined {
  return (error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
}

function closeReasonOf(error: unknown): CloseReason {
  const status = statusOf(error);
  return (status !== undefined && CLOSE_REASONS[status]) || "lost";
}

/**
 * The linked WhatsApp account's connection, in the contacts process (contacts-module.ts): through
 * Baileys, its keys in `authDir`, what it hands over taken into the store. It sends the messages the
 * user writes (`send`) and their reactions (`react`), never a read receipt or a presence. It fetches the recent media of a project's
 * contacts unasked, before WhatsApp's copy expires (`fetchMediaSoon`). `makeSocket` and `download` stand in
 * for Baileys' in the tests.
 */
export function whatsappConnection(
  store: () => ContactStore,
  authDir: () => string,
  emit: (event: WhatsAppEvent) => void,
  fail: (what: string, error: unknown) => void,
  makeSocket: typeof makeWASocket = makeWASocket,
  download: typeof downloadMediaMessage = downloadMediaMessage,
) {
  let socket: ReturnType<typeof makeWASocket> | undefined;
  let unsubscribe: (() => void) | undefined;
  /** Set by the update that pairs a new device, told with the `open` after the restart it asks for. */
  let newLogin = false;
  /** The account's own ids: its chat with itself is none of TET's. */
  let own = new Set<string>();
  /** The socket is open: only then does WhatsApp answer a query. */
  let open = false;
  /** Each media file being fetched, once at a time: asked for while it is fetched unasked. */
  const fetches = new Map<string, Promise<unknown>>();
  /** The messages whose media could not be fetched unasked, by TET's id: left until asked for, or
   *  connected again. */
  const unfetched = new Set<string>();
  let fetching = false;
  let fetchAgain = false;

  /** Lets go of the socket, its events no longer heard; answers it, for the caller to close. */
  const release = (): ReturnType<typeof makeWASocket> | undefined => {
    const released = socket;
    open = false;
    unsubscribe?.();
    unsubscribe = undefined;
    socket = undefined;
    return released;
  };

  const accountOf = (): WhatsAppAccount | undefined => {
    const user = socket?.user;
    if (!user) {
      return undefined;
    }
    return {
      phone: phoneOf(userJid(user.id)) ?? "",
      name: user.name ?? user.notify ?? user.verifiedName ?? "",
      device: `${BROWSER[1]} (${BROWSER[0]})`,
    };
  };

  /** A direct chat's address, made at its first sight; none for the account's chat with itself. */
  const addressOf = (jid: string, altJid: string | undefined): number | undefined => {
    if (own.has(jid) || (altJid !== undefined && own.has(altJid))) {
      return undefined;
    }
    return store().ensureWhatsApp(jid, altJid, phoneOf(jid) ?? (altJid === undefined ? undefined : phoneOf(altJid)));
  };

  const takeMessages = (messages: WAMessage[]): void => {
    for (const message of messages) {
      const incoming = incomingMessage(message);
      const id = incoming && addressOf(incoming.jid, incoming.altJid);
      if (!incoming || id === undefined) {
        continue;
      }
      if (incoming.pushName) {
        store().offerName(id, incoming.pushName);
      }
      store().addMessages(id, [incoming.message]);
    }
  };

  const takeContacts = (contacts: Partial<BaileysEventMap["contacts.upsert"][number]>[]): void => {
    for (const contact of contacts) {
      const jids = [contact.id, contact.lid, contact.phoneNumber].filter(isDirectChat).map(userJid);
      const name = contactNameOf(contact);
      // Both of an address's ids found one of them: the other joins it.
      const known = jids.find((jid) => store().whatsappAddressOf(jid) !== undefined);
      if (known && jids.length > 1) {
        addressOf(
          known,
          jids.find((jid) => jid !== known),
        );
      }
      if (name) {
        for (const jid of jids) {
          store().setWhatsAppName(jid, name);
        }
      }
    }
  };

  const takeMapping = ({ pn, lid }: { pn: string; lid: string }): void => {
    if (isDirectChat(pn) && isDirectChat(lid) && store().whatsappAddressOf(userJid(lid), userJid(pn)) !== undefined) {
      addressOf(userJid(lid), userJid(pn));
    }
  };

  const mediaFileOf = (addressId: number, { id, media }: StoredWhatsAppMessage): string =>
    path.join(store().mediaDir(addressId), mediaFileName(id, media?.mimetype ?? "application/octet-stream", media?.fileName));

  /** The recent media of the contacts in a project fetched, one after the other. The phone is not asked
   *  for what expired: that waits until the user asks. */
  const fetchRecentMedia = async (): Promise<void> => {
    const connected = socket;
    for (const { addressId, message } of store().recentMedia(Date.now() - FETCHED_DAYS * DAY_MS)) {
      const id = messageIdOf(addressId, message.id);
      const { source, media } = message;
      if (!source || media?.kind === "video" || (media?.size ?? Infinity) > MAX_FETCHED_BYTES || unfetched.has(id)) {
        continue;
      }
      const file = mediaFileOf(addressId, message);
      await inTurn(fetches, file, async () => {
        if (socket !== connected || fs.existsSync(file)) {
          return;
        }
        const content = await download(sourceMessage(source), "buffer", {});
        // Deleted, or given its copy in a higher quality, meanwhile: this is its media no more.
        const kept = store().message(store().ownerOf(addressId), id)?.message;
        if (kept?.channel === "whatsapp" && kept.source === source) {
          await writeMedia(file, content);
        }
      }).catch(() => unfetched.add(id));
      if (socket !== connected) {
        return;
      }
    }
  };

  /** Fetches the recent media not yet fetched (`fetchRecentMedia`), again once done where asked meanwhile. */
  const fetchMediaSoon = (): void => {
    if (!open) {
      return;
    }
    if (fetching) {
      fetchAgain = true;
      return;
    }
    fetching = true;
    void fetchRecentMedia()
      .catch((error: unknown) => fail("could not fetch WhatsApp's recent media", error))
      .finally(() => {
        fetching = false;
        if (fetchAgain) {
          fetchAgain = false;
          fetchMediaSoon();
        }
      });
  };

  const handle = async (events: Partial<BaileysEventMap>, saveCreds: () => Promise<void>): Promise<void> => {
    const update = events["connection.update"];
    if (update) {
      if (update.isNewLogin) {
        newLogin = true;
      }
      if (update.qr) {
        emit({ type: "qr", qr: update.qr });
      }
      if (update.connection === "open") {
        open = true;
        const user = socket?.user;
        own = new Set([user?.id, user?.lid].filter(isDirectChat).map(userJid));
        const account = accountOf();
        if (account) {
          emit({ type: "open", account, newLogin });
        }
        newLogin = false;
        unfetched.clear();
        fetchMediaSoon();
      } else if (update.connection === "close") {
        release();
        emit({ type: "close", reason: closeReasonOf(update.lastDisconnect?.error) });
      }
    }
    if (events["creds.update"]) {
      await saveCreds();
    }
    const history = events["messaging-history.set"];
    if (history) {
      takeContacts(history.contacts);
      for (const mapping of history.lidPnMappings ?? []) {
        takeMapping(mapping);
      }
      for (const chat of history.chats) {
        const jid = chat.id;
        const id = isDirectChat(jid) ? addressOf(userJid(jid), undefined) : undefined;
        // A chat read on the phone counts nothing unread up to its last message.
        if (id !== undefined && !chat.unreadCount) {
          store().markAddressRead(id, Number(chat.conversationTimestamp ?? 0) * 1000);
        }
      }
      takeMessages(history.messages);
      fetchMediaSoon();
      if (history.isLatest) {
        emit({ type: "synced" });
      }
    }
    if (events["messaging-history.status"]?.status === "complete") {
      emit({ type: "synced" });
    }
    const mapping = events["lid-mapping.update"];
    if (mapping) {
      takeMapping(mapping);
    }
    for (const contacts of [events["contacts.upsert"], events["contacts.update"]]) {
      if (contacts) {
        takeContacts(contacts);
      }
    }
    for (const { id, imgUrl } of events["contacts.update"] ?? []) {
      // Baileys tells of a new profile picture, or of none, by these values of `imgUrl`.
      const address =
        (imgUrl === "changed" || imgUrl === "removed") && isDirectChat(id) ? store().whatsappAddressOf(userJid(id)) : undefined;
      if (address !== undefined) {
        store().pictureChanged(address, imgUrl === "removed");
      }
    }
    const upsert = events["messages.upsert"];
    if (upsert) {
      takeMessages(upsert.messages);
      fetchMediaSoon();
    }
    for (const change of (events["messages.update"] ?? []).map(messageChange)) {
      const id = change && store().whatsappAddressOf(change.jid, change.altJid);
      if (change && id !== undefined) {
        store().changeMessage(id, change.id, "deleted" in change ? { deleted: true } : { text: change.text });
      }
    }
    for (const change of (events["messages.reaction"] ?? []).map(reactionChange)) {
      const id = change && store().whatsappAddressOf(change.jid, change.altJid);
      if (change && id !== undefined) {
        store().setReaction(id, change.id, change.by, change.emoji);
      }
    }
    for (const chat of events["chats.update"] ?? []) {
      // Read on the phone: the chat counts nothing unread any more.
      const id = isDirectChat(chat.id) ? store().whatsappAddressOf(userJid(chat.id)) : undefined;
      if (id !== undefined && chat.unreadCount === 0) {
        store().markAddressRead(id, Date.now());
      }
    }
  };

  /** Lets go of the socket without telling of its close: the caller asked for it. */
  const endSocket = async (): Promise<void> => {
    const ending = release();
    if (ending) {
      // Rejected where already closed, which changes nothing.
      await settledWithin(ending.end(undefined), CLOSE_WAIT_MS);
    }
  };

  /** Sends `content` to the chat, `what` naming it in a refusal: answers the message made of it once
   *  WhatsApp took it. */
  const sendConfirmed = async (
    connected: ReturnType<typeof makeWASocket>,
    jid: string,
    content: AnyMessageContent,
    what: "message" | "reaction",
  ): Promise<WAMessage | undefined> => {
    const messageId = generateMessageIDV2(connected.user?.id);
    let answer: (node: BinaryNode) => void = () => undefined;
    const answered = new Promise<BinaryNode>((resolve) => {
      answer = resolve;
    });
    const onAck = (node: BinaryNode): void => {
      if (node.attrs.id === messageId) {
        answer(node);
      }
    };
    connected.ws.on(MESSAGE_ACK, onAck);
    try {
      const sent = await connected.sendMessage(jid, content, { messageId });
      if (!(await settledWithin(answered, ACK_WAIT_MS))) {
        throw new Error(`WhatsApp did not confirm the ${what}; look at the chat on your phone before you send it again`);
      }
      const { error } = (await answered).attrs;
      if (error) {
        throw new Error(`WhatsApp refused the ${what} (error ${error})`);
      }
      return sent;
    } finally {
      connected.ws.off(MESSAGE_ACK, onAck);
    }
  };

  return {
    /** Connects with the keys kept, or shows codes to link a new device where none are. */
    async connect(): Promise<void> {
      await endSocket();
      // The SQLite store Baileys recommends instead takes a native module; this one writes each key
      // atomically, which is enough for the one process that uses it.
      // eslint-disable-next-line @typescript-eslint/no-deprecated
      const { state, saveCreds } = await useMultiFileAuthState(authDir());
      const started = makeSocket({
        auth: state,
        browser: BROWSER,
        logger: SILENT,
        markOnlineOnConnect: false,
        syncFullHistory: false,
        // A message sent is taken into the store once WhatsApp took it (`send`).
        emitOwnEvents: false,
        // Groups, statuses, broadcasts, channels and WhatsApp's own account are none of TET's: never
        // even decrypted.
        shouldIgnoreJid: (jid) =>
          isJidGroup(jid) === true || isJidBroadcast(jid) === true || isJidNewsletter(jid) === true || isAnnouncements(jid),
      });
      socket = started;
      unsubscribe = started.ev.process(async (events) => {
        if (socket !== started) {
          return;
        }
        try {
          await handle(events, saveCreds);
        } catch (error) {
          fail("could not take WhatsApp's events", error);
        }
      });
    },

    /** Closes the connection, the keys kept. */
    disconnect: endSocket,

    /** Removes this device from the phone's linked devices, where connected. */
    async logout(): Promise<void> {
      const ending = release();
      try {
        await ending?.logout();
      } catch {
        // Offline or already unlinked: the keys are deleted all the same.
      }
    },

    /** The keys, the messages and the media deleted; the addresses and contacts kept. */
    async wipe(): Promise<void> {
      await endSocket();
      fs.rmSync(authDir(), { recursive: true, force: true });
      store().wipe("whatsapp");
    },

    account: (): WhatsAppAccount | undefined => accountOf(),

    /** The LID WhatsApp hides the number's chat behind (`jid` the number's id), as the keys kept know it
     *  or WhatsApp answers; none while not connected, or where WhatsApp knows none. */
    async lidOf(jid: string): Promise<string | undefined> {
      const connected = open ? socket : undefined;
      const lid = connected && (await connected.signalRepository.lidMapping.getLIDForPN(jid));
      return isDirectChat(lid) ? userJid(lid) : undefined;
    },

    /**
     * The URL of the address's profile picture: the small one WhatsApp Web shows in its chat list, or
     * the large one it opens; none where the contact hides it or has none, which is kept so it is not
     * asked for again until WhatsApp tells of a new one.
     */
    async pictureUrl(addressId: number, size: PictureSize): Promise<PictureAsked> {
      const jid = store().whatsappJidOf(addressId);
      if (jid === undefined) {
        return { none: true };
      }
      const connected = open ? socket : undefined;
      if (!connected) {
        return { offline: true };
      }
      try {
        const url = await connected.profilePictureUrl(jid, size === "large" ? "image" : "preview");
        if (url) {
          return { url };
        }
      } catch (error) {
        if (!PICTURE_NONE.has((error as { data?: unknown } | undefined)?.data)) {
          throw error;
        }
      }
      store().setPicture(addressId, size, "none");
      return { none: true };
    },

    /** The address's profile picture of `size`, as the main process fetched it, kept in its media folder. */
    async savePicture(addressId: number, size: PictureSize, bytes: Uint8Array, type: string): Promise<void> {
      await writeMedia(store().pictureFile(addressId, size, type), Buffer.from(bytes));
      store().setPicture(addressId, size, { at: Date.now(), type });
    },

    /** Sends the user's message to the address, with `file` its text as the caption, and keeps it once
     *  WhatsApp took it. Refused for a number not on WhatsApp, which would never get it. */
    async send(addressId: number, text: string, file: OutgoingFile | undefined): Promise<void> {
      const connected = open ? socket : undefined;
      const jid = store().whatsappJidOf(addressId);
      if (!connected || jid === undefined) {
        throw new Error("WhatsApp is not connected");
      }
      // A LID is only known of someone on WhatsApp.
      if (phoneOf(jid) !== undefined && !(await connected.onWhatsApp(jid))?.some((found) => found.exists)) {
        throw new Error("The number is not on WhatsApp");
      }
      const sent = await sendConfirmed(connected, jid, outgoingContent(text, file), "message");
      takeMessages(sent ? [sent] : []);
    },

    /** Sends the user's reaction to the address's message, "" taking it back, and keeps it once WhatsApp
     *  took it. */
    async react(addressId: number, message: StoredWhatsAppMessage, emoji: string): Promise<void> {
      const connected = open ? socket : undefined;
      const jid = store().whatsappJidOf(addressId);
      if (!connected || jid === undefined) {
        throw new Error("WhatsApp is not connected");
      }
      const key = { remoteJid: jid, id: message.id, fromMe: message.fromMe };
      await sendConfirmed(connected, jid, { react: { text: emoji, key } }, "reaction");
      store().setReaction(addressId, message.id, "own", emoji);
    },

    fetchMediaSoon,

    /** A message's media, fetched to its own file once; asked of the phone again where WhatsApp's copy
     *  or its link has expired, which takes the phone online. One the phone no longer has either is
     *  kept as gone (`mediaGone`), and not asked for again. */
    async fetchMedia(addressId: number, message: StoredWhatsAppMessage): Promise<FetchedMedia> {
      if (!message.media || !message.source) {
        throw new Error("The message has no media");
      }
      const { mimetype = "application/octet-stream", fileName } = message.media;
      const source = sourceMessage(message.source);
      const file = mediaFileOf(addressId, message);
      // One being fetched unasked is waited for, then found.
      await fetches.get(file)?.catch(() => undefined);
      if (fs.existsSync(file)) {
        return { path: file, size: fs.statSync(file).size, mimetype, ...(fileName && { fileName }) };
      }
      if (message.mediaGone) {
        throw new Error(MEDIA_GONE);
      }
      const connected = socket;
      const reupload = async (request: WAMessage): Promise<WAMessage> => {
        if (!connected) {
          throw new Error("WhatsApp is not connected");
        }
        try {
          return await connected.updateMediaMessage(request);
        } catch (error) {
          if (statusOf(error) !== MEDIA_NOT_ON_PHONE) {
            throw error;
          }
          store().setMediaGone(addressId, message.id);
          throw new Error(MEDIA_GONE, { cause: error });
        }
      };
      const downloaded = (from: WAMessage): Promise<Buffer> => download(from, "buffer", {}, { logger: SILENT, reuploadRequest: reupload });
      const size = await inTurn(fetches, file, async () => {
        const content = await downloaded(source).catch(async (error: unknown) => {
          if (statusOf(error) !== MEDIA_EXPIRED) {
            throw error;
          }
          return downloaded(await reupload(source));
        });
        await writeMedia(file, content);
        return content.length;
      });
      return { path: file, size, mimetype, ...(fileName && { fileName }) };
    },
  };
}

export type WhatsAppConnection = ReturnType<typeof whatsappConnection>;
