import * as fs from "node:fs";
import * as path from "node:path";
import {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  isJidBroadcast,
  isJidGroup,
  isJidNewsletter,
  makeWASocket,
  useMultiFileAuthState,
  type BaileysEventMap,
  type SocketConfig,
  type WAMessage,
} from "baileys";
import { errorMessage } from "../../shared/errors";
import type { ChatContact, ChatContactChange, ChatMessages, WhatsAppAccount } from "../../shared/types/chats";
import { ChatStore } from "./chat-store";
import { contactNameOf, incomingMessage, isDirectChat, messageChange, phoneOf, sourceMessage, userJid } from "./normalize";
import type { AgentChat, CloseReason, FetchedMedia, HostEvent } from "./protocol";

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

/** A file name's extension by a media type, where the sender gave no file name. */
const EXTENSIONS: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "video/mp4": ".mp4",
  "video/3gpp": ".3gp",
  "audio/ogg": ".ogg",
  "audio/mpeg": ".mp3",
  "audio/mp4": ".m4a",
  "audio/aac": ".aac",
  "application/pdf": ".pdf",
};

/** Each close Baileys names that is not just a connection lost. */
const CLOSE_REASONS: Partial<Record<number, CloseReason>> = {
  [DisconnectReason.loggedOut]: "loggedOut",
  [DisconnectReason.restartRequired]: "restartRequired",
  [DisconnectReason.connectionReplaced]: "replaced",
  [DisconnectReason.multideviceMismatch]: "mismatch",
};

function closeReasonOf(error: unknown): CloseReason {
  const status = (error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
  return (status !== undefined && CLOSE_REASONS[status]) || "lost";
}

/** Where a message's media is kept once fetched: its id (letters and digits as WhatsApp makes them)
 *  and the extension its file name or type names. */
function mediaFileName(messageId: string, mimetype: string | undefined, fileName: string | undefined): string {
  const fromName = fileName ? path.extname(fileName) : "";
  const extension = /^\.[A-Za-z0-9]{1,8}$/.test(fromName) ? fromName : (EXTENSIONS[(mimetype ?? "").split(";")[0].trim()] ?? ".bin");
  return `${messageId.replace(/[^A-Za-z0-9_-]/g, "_")}${extension}`;
}

/**
 * The linked WhatsApp account, served in the WhatsApp process (whatsapp-host.ts): its connection
 * through Baileys, and its contacts and messages (chat-store.ts). `open` names its folder before any
 * other call. TET only reads: nothing here sends a message, a read receipt or a presence.
 * `makeSocket` stands in for Baileys' in the tests.
 */
export function whatsappModule(emit: (event: HostEvent) => void, makeSocket: typeof makeWASocket = makeWASocket) {
  let dir: string | undefined;
  let store: ChatStore | undefined;
  let socket: ReturnType<typeof makeWASocket> | undefined;
  let unsubscribe: (() => void) | undefined;
  /** Set by the update that pairs a new device, told with the `open` after the restart it asks for. */
  let newLogin = false;
  /** The account's own ids: its chat with itself is none of TET's. */
  let own = new Set<string>();

  const storeOf = (): ChatStore => {
    if (!store) {
      throw new Error("WhatsApp's folder is not open");
    }
    return store;
  };

  const authDir = (): string => path.join(dir ?? "", "auth");

  const fail = (what: string, error: unknown): void => emit({ type: "error", message: `${what}: ${errorMessage(error)}` });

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

  /** A direct chat's id, made at its first sight; none for the account's chat with itself. */
  const contactOf = (jid: string, altJid: string | undefined): number | undefined => {
    if (own.has(jid) || (altJid !== undefined && own.has(altJid))) {
      return undefined;
    }
    return storeOf().ensure(jid, altJid, phoneOf(jid) ?? (altJid === undefined ? undefined : phoneOf(altJid)));
  };

  const takeMessages = (messages: WAMessage[]): void => {
    const store = storeOf();
    for (const message of messages) {
      const incoming = incomingMessage(message);
      const id = incoming && contactOf(incoming.jid, incoming.altJid);
      if (!incoming || id === undefined) {
        continue;
      }
      if (incoming.pushName) {
        store.offerName(id, incoming.pushName);
      }
      store.addMessages(id, [incoming.message]);
    }
  };

  const takeContacts = (contacts: Partial<BaileysEventMap["contacts.upsert"][number]>[]): void => {
    const store = storeOf();
    for (const contact of contacts) {
      const jids = [contact.id, contact.lid, contact.phoneNumber].filter(isDirectChat).map(userJid);
      const name = contactNameOf(contact);
      // Both of a contact's ids found one of them: the other joins it.
      const known = jids.find((jid) => store.idOf(jid) !== undefined);
      if (known && jids.length > 1) {
        contactOf(
          known,
          jids.find((jid) => jid !== known),
        );
      }
      if (name) {
        for (const jid of jids) {
          store.setWhatsAppName(jid, name);
        }
      }
    }
  };

  const takeMapping = ({ pn, lid }: { pn: string; lid: string }): void => {
    const store = storeOf();
    if (isDirectChat(pn) && isDirectChat(lid) && store.idOf(userJid(lid), userJid(pn)) !== undefined) {
      contactOf(userJid(lid), userJid(pn));
    }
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
        const user = socket?.user;
        own = new Set([user?.id, user?.lid].filter(isDirectChat).map(userJid));
        const account = accountOf();
        if (account) {
          emit({ type: "open", account, newLogin });
        }
        newLogin = false;
      } else if (update.connection === "close") {
        unsubscribe?.();
        unsubscribe = undefined;
        socket = undefined;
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
        const id = isDirectChat(jid) ? contactOf(userJid(jid), undefined) : undefined;
        if (id !== undefined) {
          const at = Number(chat.conversationTimestamp ?? 0) * 1000;
          storeOf().addChat(id, at, !chat.unreadCount);
        }
      }
      takeMessages(history.messages);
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
    const upsert = events["messages.upsert"];
    if (upsert) {
      takeMessages(upsert.messages);
    }
    for (const change of (events["messages.update"] ?? []).map(messageChange)) {
      const id = change && storeOf().idOf(change.jid, change.altJid);
      if (change && id !== undefined) {
        storeOf().changeMessage(id, change.id, "deleted" in change ? { deleted: true } : { text: change.text });
      }
    }
    for (const chat of events["chats.update"] ?? []) {
      // Read on the phone: the chat counts nothing unread any more.
      const id = isDirectChat(chat.id) ? storeOf().idOf(userJid(chat.id)) : undefined;
      if (id !== undefined && chat.unreadCount === 0) {
        storeOf().markRead(id, Date.now());
      }
    }
  };

  /** Lets go of the socket without telling of its close: the caller asked for it. */
  const endSocket = async (): Promise<void> => {
    const ending = socket;
    unsubscribe?.();
    unsubscribe = undefined;
    socket = undefined;
    if (ending) {
      try {
        await ending.end(undefined);
      } catch {
        // Already closed.
      }
    }
  };

  /** A message's media, fetched to its own file once; asked of the phone again where WhatsApp's copy
   *  has expired, which takes the phone online. */
  const fetchMedia = async (id: number, messageId: string): Promise<FetchedMedia> => {
    const store = storeOf();
    const message = store.message(id, messageId);
    if (!message?.media || !message.source) {
      throw new Error("The message has no media");
    }
    const { mimetype = "application/octet-stream", fileName } = message.media;
    const file = path.join(store.mediaDir(id), mediaFileName(messageId, mimetype, fileName));
    if (fs.existsSync(file)) {
      return { path: file, size: fs.statSync(file).size, mimetype };
    }
    const connected = socket;
    const content = await downloadMediaMessage(
      sourceMessage(message.source),
      "buffer",
      {},
      {
        logger: SILENT,
        reuploadRequest: (request) =>
          connected ? connected.updateMediaMessage(request) : Promise.reject(new Error("WhatsApp is not connected")),
      },
    );
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const partial = `${file}.part`;
    fs.writeFileSync(partial, content, { mode: 0o600 });
    fs.renameSync(partial, file);
    return { path: file, size: content.length, mimetype };
  };

  return {
    /** Names the folder the account is kept in; its contacts are read from there. */
    open(folder: string): void {
      if (dir === folder) {
        return;
      }
      dir = folder;
      store = new ChatStore(
        folder,
        (chats) => emit({ type: "changed", contacts: storeOf().contacts(), chats }),
        (error) => fail("could not write the WhatsApp chats", error),
      );
    },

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
        // Groups, statuses, broadcasts and channels are none of TET's: never even decrypted.
        shouldIgnoreJid: (jid) => isJidGroup(jid) === true || isJidBroadcast(jid) === true || isJidNewsletter(jid) === true,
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

    /** Closes the connection, the keys kept, and writes what is pending. */
    async disconnect(): Promise<void> {
      await endSocket();
      store?.flush();
    },

    /** Removes this device from the phone's linked devices, where connected. */
    async logout(): Promise<void> {
      const ending = socket;
      unsubscribe?.();
      unsubscribe = undefined;
      socket = undefined;
      try {
        await ending?.logout();
      } catch {
        // Offline or already unlinked: the keys are deleted all the same.
      }
    },

    /** The keys, the messages and the media deleted; the contacts kept with what the user typed. */
    async wipe(): Promise<void> {
      await endSocket();
      fs.rmSync(authDir(), { recursive: true, force: true });
      storeOf().wipe();
    },

    account: (): WhatsAppAccount | undefined => accountOf(),

    contacts: (): ChatContact[] => storeOf().contacts(),

    messages: (id: number, before: number | undefined, limit: number): ChatMessages => storeOf().messages(id, before, limit),

    updateContact(id: number, change: ChatContactChange): void {
      storeOf().update(id, change);
      storeOf().flush();
    },

    markRead(id: number, at: number): void {
      storeOf().markRead(id, at);
      storeOf().flush();
    },

    forgetProject(projectId: string): void {
      storeOf().forgetProject(projectId);
      storeOf().flush();
    },

    fetchMedia,

    /** What an agent is handed of a message: the contact, its day up to it, its media's file. */
    async agentChat(id: number, messageId: string): Promise<AgentChat> {
      const store = storeOf();
      const messages = store.dayUpTo(id, messageId);
      const selected = messages[messages.length - 1];
      let mediaPath: string | undefined;
      if (selected.media) {
        try {
          mediaPath = (await fetchMedia(id, messageId)).path;
        } catch (error) {
          fail("could not fetch a message's media for an agent", error);
        }
      }
      return { contact: store.contact(id), messages, ...(mediaPath && { mediaPath }) };
    },
  };
}

/** What the WhatsApp process serves. */
export type WhatsAppModule = ReturnType<typeof whatsappModule>;
