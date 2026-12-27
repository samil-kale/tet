import * as fs from "node:fs";
import {
  ImapFlow,
  type FetchMessageObject,
  type ImapFlowError,
  type ImapFlowOptions,
  type MailboxObject,
  type SearchObject,
} from "imapflow";
import { createTransport, type SMTPTransportOptions } from "nodemailer";
import MailComposer from "nodemailer/lib/mail-composer";
import { errorMessage } from "../../shared/errors";
import type { MailSignIn, OutgoingFile } from "../../shared/types/contacts";
import { coalesced, settledWithin } from "../util/async";
import { DAY_MS, MAX_MAILS, type ContactStore } from "./contact-store";
import {
  MAIL_HEADERS,
  MAX_MAIL_TEXT,
  headersOf,
  htmlToText,
  isBulk,
  mailIdOf,
  partsOf,
  personOf,
  replyHeaders,
  threadOf,
} from "./mail-normalize";
import { attachmentFile, UNKNOWN_TYPE, writeMedia } from "./media-file";
import type { FetchedMedia, MailConnectResult, MailEvent, StoredMailMessage } from "./protocol";

/** How often the folders not idled on are read for new mail. */
const SYNC_EVERY_MS = 5 * 60 * 1000;

/** How long a close waits for the server to answer its LOGOUT: one that no longer answers would hold
 *  it for minutes, until ImapFlow's socket timeout. */
const CLOSE_WAIT_MS = 2000;

/** How many kept mails one search asks after: a longer command line is one a server may refuse. */
const CHECK_UIDS = 500;

/** What every search leaves out: a mail marked deleted, and a draft, which nobody sent. */
const SHOWN = { deleted: false, draft: false };

/** The port IMAP takes over TLS from the start; on any other, it is turned on before the login. */
const IMAPS_PORT = 993;

/** As IMAPS_PORT, for SMTP. */
const SMTPS_PORT = 465;

/** How long the SMTP server has to answer: someone waits on it in a dialog or a contact's tab. */
const SMTP_WAIT_MS = 30 * 1000;

/** The account's SMTP server, never logged in to unencrypted. */
function smtpOf({ email, password, smtpHost, smtpPort }: MailSignIn): SMTPTransportOptions {
  return {
    host: smtpHost,
    port: smtpPort,
    secure: smtpPort === SMTPS_PORT,
    requireTLS: true,
    auth: { user: email, pass: password },
    connectionTimeout: SMTP_WAIT_MS,
  };
}

/** A mail the user sends to one address: a new one, or the answer to a kept one (`answers`). */
interface MailToSend {
  to: string;
  subject: string;
  text: string;
  files: OutgoingFile[];
  answers?: StoredMailMessage;
}

async function textOf(content: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of content) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * The folders a mailbox's mail lies in: Gmail's All Mail alone where the server has it, else the
 * inbox, the sent mail (`sent`) and the archive. The first is the one idled on.
 */
async function foldersOf(client: ImapFlow): Promise<{ folders: string[]; sent: string | undefined }> {
  const list = await client.list();
  const all = list.find((folder) => folder.specialUse === "\\All");
  if (all) {
    return { folders: [all.path], sent: undefined };
  }
  const inbox = list.find((folder) => folder.specialUse === "\\Inbox")?.path ?? "INBOX";
  const sent = list.find((folder) => folder.specialUse === "\\Sent")?.path;
  const archive = list.find((folder) => folder.specialUse === "\\Archive")?.path;
  return { folders: [inbox, ...[sent, archive].flatMap((path) => path ?? [])], sent };
}

/** What `read` answers on the folder, selected read-only (EXAMINE) until it is done; undefined where
 *  the server selected none. */
async function inFolder<T>(connected: ImapFlow, folder: string, read: (mailbox: MailboxObject) => Promise<T>): Promise<T | undefined> {
  const lock = await connected.getMailboxLock(folder, { readOnly: true });
  try {
    const mailbox = connected.mailbox;
    return mailbox ? await read(mailbox) : undefined;
  } finally {
    lock.release();
  }
}

/** What sending asks of nodemailer's transport. */
type MailTransport = Pick<ReturnType<typeof createTransport>, "sendMail" | "verify">;

/**
 * The mail account's connection, in the contacts process (contacts-module.ts): read over IMAP, every
 * folder opened read-only (EXAMINE), so the server marks nothing seen and nothing is moved or changed;
 * sent from over SMTP, only what the user wrote (`send`), whose copy in the sent mail is all it writes
 * over IMAP. The store takes the mails of every known address, and those of new senders in the inbox
 * for the last `newSenderDays`, but a mailing list's or an automatic mail; one marked deleted and a
 * draft are none (`SHOWN`), and a kept mail gone from its folder or marked deleted there leaves the
 * store again. Idles on the inbox for new mail, and reads the other folders every few minutes.
 * `makeClient` and `makeTransport` stand in for ImapFlow and nodemailer in the tests.
 */
export function mailConnection(
  store: () => ContactStore,
  emit: (event: MailEvent) => void,
  fail: (what: string, error: unknown) => void,
  makeClient: (options: ImapFlowOptions) => ImapFlow = (options) => new ImapFlow(options),
  makeTransport: (options: SMTPTransportOptions) => MailTransport = (options) => createTransport(options),
) {
  let client: ImapFlow | undefined;
  let account: MailSignIn | undefined;
  let days = 30;
  let folders: string[] = [];
  /** The sent mail, where it is one of `folders`. */
  let sent: string | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  /** Counts each connect and disconnect: a connect overtaken by a later one keeps no connection. */
  let attempt = 0;

  const stopTimer = (): void => {
    if (timer) {
      clearInterval(timer);
      timer = undefined;
    }
  };

  const isOwn = (email: string): boolean => email.toLowerCase() === account?.email.toLowerCase() || store().isOwnEmail(email);

  /** Whether the account sent the mail: it lies in the sent mail, or carries Gmail's Sent label. */
  const isSent = (folder: string, message: FetchMessageObject): boolean => folder === sent || message.labels?.has("\\Sent") === true;

  /** A fetched mail as kept; its text read from its text part, HTML read as text. */
  const storedMail = async (
    connected: ImapFlow,
    folder: string,
    uidValidity: string,
    message: FetchMessageObject,
  ): Promise<StoredMailMessage | undefined> => {
    const envelope = message.envelope;
    if (!envelope) {
      return undefined;
    }
    const headers = headersOf(message.headers);
    const parts = partsOf(message.bodyStructure);
    let text = "";
    if (parts.text) {
      const { content } = await connected.download(String(message.uid), parts.text.part, { uid: true, maxBytes: MAX_MAIL_TEXT });
      const read = content ? await textOf(content) : "";
      text = (parts.text.html ? htmlToText(read) : read.trim()).slice(0, MAX_MAIL_TEXT);
    }
    const from = personOf(envelope.from?.[0]);
    // The sender writes the date: one after the mail arrived would keep it the newest, and seen, for
    // good.
    const times = [envelope.date, message.internalDate].flatMap((date) => (date === undefined ? [] : [new Date(date).getTime()]));
    const at = Math.min(...times.filter(Number.isFinite));
    return {
      channel: "mail",
      id: mailIdOf(envelope.messageId, uidValidity, message.uid),
      at: Number.isFinite(at) ? at : Date.now(),
      fromMe: isOwn(from.email),
      text,
      subject: envelope.subject ?? "",
      from,
      to: (envelope.to ?? []).map(personOf),
      cc: (envelope.cc ?? []).map(personOf),
      attachments: parts.attachments,
      folder,
      uid: message.uid,
      uidValidity,
      thread: threadOf(envelope.inReplyTo, headers),
    };
  };

  /**
   * The mails of `uids` in the selected folder, each to every known address it names; where it names
   * none, from a new sender to a folder that takes them (`newSenders`), its sender made one. Those up
   * to the uid `readUpTo` are marked seen in TET, as what a first look finds. The sender of a mail the account sent is one
   * of its own addresses (`isOwn`), never a contact's; answers whether one was new.
   */
  const take = async (
    connected: ImapFlow,
    folder: string,
    uidValidity: string,
    uids: number[],
    { newSenders, readUpTo }: { newSenders: boolean; readUpTo: number },
  ): Promise<boolean> => {
    if (uids.length === 0) {
      return false;
    }
    const fetched: FetchMessageObject[] = [];
    // Collected first: ImapFlow runs no other command while a fetch streams.
    for await (const message of connected.fetch(
      uids,
      { uid: true, envelope: true, bodyStructure: true, internalDate: true, headers: MAIL_HEADERS, labels: true },
      { uid: true },
    )) {
      fetched.push(message);
    }
    // Learned before any is taken: a mail among them may be to one of them.
    let learned = false;
    for (const message of fetched) {
      const sender = personOf(message.envelope?.from?.[0]).email;
      if (sender !== "" && isSent(folder, message) && !isOwn(sender)) {
        store().addOwnEmail(sender);
        learned = true;
      }
    }
    for (const message of fetched) {
      const envelope = message.envelope;
      if (!envelope) {
        continue;
      }
      const from = personOf(envelope.from?.[0]);
      const people = [...(envelope.from ?? []), ...(envelope.to ?? []), ...(envelope.cc ?? [])]
        .map(personOf)
        .filter((person) => person.email !== "" && !isOwn(person.email));
      const addresses = new Set(people.flatMap((person) => store().mailAddressOf(person.email) ?? []));
      if (addresses.size === 0) {
        if (!newSenders || from.email === "" || isOwn(from.email) || isBulk(headersOf(message.headers))) {
          continue;
        }
        addresses.add(store().ensureMail(from.email, from.name));
      }
      const stored = await storedMail(connected, folder, uidValidity, message);
      if (stored) {
        addresses.forEach((id) => store().addMessages(id, [stored], message.uid <= readUpTo));
      }
    }
    return learned;
  };

  /** The uids a search finds in the open folder; undefined, and logged, where the server refused it,
   *  which says nothing of what lies there. */
  const searchUids = async (connected: ImapFlow, query: SearchObject): Promise<number[] | undefined> => {
    const found = await connected.search(query, { uid: true });
    if (!found) {
      fail("could not search a mail folder", new Error("the server refused"));
      return undefined;
    }
    return found;
  };

  /**
   * Each folder's mails since it was last read; a folder read the first time, or anew, or less far back
   * than `days` now asks for, from the last `days` on. `reread` reads every folder from there, marking
   * none of it read: what it finds now went unseen. Answers whether an own address was new.
   */
  const readFolders = async (connected: ImapFlow, reread: boolean): Promise<boolean> => {
    let learned = false;
    // The sent mail first, naming the account's own addresses before the rest is taken; the folder
    // idled on last, so its selection stays.
    const rest = folders.filter((folder) => folder !== sent).reverse();
    for (const folder of sent === undefined ? rest : [sent, ...rest]) {
      await inFolder(connected, folder, async (mailbox) => {
        const uidValidity = String(mailbox.uidValidity);
        const stored = store().folderState(folder);
        // Where the server numbered its mails anew, nothing read before counts.
        const known = !reread && stored?.uidValidity === uidValidity ? stored : undefined;
        const since = known && days <= (known.days ?? days) ? known.lastUid : undefined;
        // Always asked: a folder that stays selected tells no new `uidNext`.
        const found = await searchUids(
          connected,
          since === undefined ? { since: new Date(Date.now() - days * DAY_MS), ...SHOWN } : { uid: `${since + 1}:*`, ...SHOWN },
        );
        if (!found) {
          return;
        }
        // `n:*` names the newest mail even where it is older than `n`.
        const uids = found.filter((uid) => since === undefined || uid > since);
        const readUpTo = reread || since !== undefined ? 0 : (known?.lastUid ?? Infinity);
        if (await take(connected, folder, uidValidity, uids, { newSenders: folder === folders[0], readUpTo })) {
          learned = true;
        }
        const lastUid = uids.reduce((newest, uid) => Math.max(newest, uid), Math.max(mailbox.uidNext - 1, known?.lastUid ?? 0));
        store().setFolderState(folder, { uidValidity, lastUid, days });
      });
    }
    return learned;
  };

  /**
   * Removes the kept mails no longer in the folder they were last read in, or marked deleted there,
   * with their fetched attachments. One whose folder is no longer read, or was numbered anew since
   * (UIDVALIDITY), stays: where it lies now is unknown.
   */
  const dropGone = async (connected: ImapFlow): Promise<void> => {
    const kept = store().keptMails();
    for (const folder of folders) {
      const inFolderKept = kept.filter((mail) => mail.folder === folder);
      if (inFolderKept.length === 0) {
        continue;
      }
      await inFolder(connected, folder, async (mailbox) => {
        const checked = inFolderKept.filter((mail) => mail.uidValidity === String(mailbox.uidValidity));
        const uids = [...new Set(checked.map((mail) => mail.uid))];
        const present = new Set<number>();
        for (let at = 0; at < uids.length; at += CHECK_UIDS) {
          const found = await searchUids(connected, { uid: uids.slice(at, at + CHECK_UIDS).join(","), ...SHOWN });
          if (!found) {
            return;
          }
          found.forEach((uid) => present.add(uid));
        }
        for (const mail of checked.filter((entry) => !present.has(entry.uid))) {
          store().removeMail(mail.addressId, mail.id);
        }
      });
    }
  };

  /** The older mails of every address whose contact the user touched, searched for once; but not of
   *  the account's own, whose mails are all of them. */
  const readHistory = async (connected: ImapFlow): Promise<void> => {
    for (const address of store().mailAddresses()) {
      if (!address.kept || address.history || isOwn(address.email)) {
        continue;
      }
      let searched = true;
      for (const folder of folders) {
        await inFolder(connected, folder, async (mailbox) => {
          const email = address.email;
          const found = await searchUids(connected, { or: [{ from: email }, { to: email }, { cc: email }], ...SHOWN });
          if (!found) {
            searched = false;
            return;
          }
          // The newest of each folder: the store keeps the newest of them all.
          const uids = found.sort((a, b) => a - b).slice(-MAX_MAILS);
          await take(connected, folder, String(mailbox.uidValidity), uids, { newSenders: false, readUpTo: Infinity });
        });
      }
      if (searched) {
        store().setHistory(address.id);
      }
    }
    // Back on the folder idled on.
    if (folders.length > 0) {
      (await connected.getMailboxLock(folders[0], { readOnly: true })).release();
    }
  };

  const readAccount = async (connected: ImapFlow): Promise<void> => {
    const readBefore = folders.some((folder) => store().folderState(folder) !== undefined);
    if ((await readFolders(connected, false)) && readBefore) {
      // Mails read before to an own address learned now were taken as to someone else.
      await readFolders(connected, true);
    }
    await dropGone(connected);
    // Last, as it ends back on the folder idled on.
    await readHistory(connected);
    store().prune(days, Date.now());
  };

  const sync = coalesced(async () => {
    const connected = client;
    if (connected) {
      await readAccount(connected).catch((error: unknown) => fail("could not read the mail account", error));
    }
  });
  /** Reads the account again now, or right after the read under way. */
  const syncSoon = sync.start;

  /** Keeps a copy of a mail sent in the sent mail, unless the server keeps what it sends itself, all
   *  of it (Gmail, whose one folder leaves `sent` unset) or this one already. Told where it could not
   *  be, as the mail is sent all the same. */
  const keepCopy = async (connected: ImapFlow, messageId: string, raw: Buffer): Promise<void> => {
    const folder = sent;
    try {
      if (folder !== undefined) {
        const found = await inFolder(connected, folder, () =>
          connected.search({ header: { "message-id": messageId }, ...SHOWN }, { uid: true }),
        );
        if (!found || found.length === 0) {
          await connected.append(folder, raw, ["\\Seen"]);
        }
      }
    } catch (error) {
      fail("could not save a sent mail to the sent mail", error);
      emit({ type: "copyFailed" });
    }
    syncSoon();
  };

  const disconnect = async (): Promise<void> => {
    attempt++;
    stopTimer();
    const ending = client;
    client = undefined;
    if (ending) {
      await settledWithin(ending.logout(), CLOSE_WAIT_MS);
      // A LOGOUT refused or never answered leaves the socket open; after one taken this changes nothing.
      ending.close();
    }
    await sync.running();
  };

  return {
    /** Signs in and reads the account, then keeps it read; answers whether the server took the login. One
     *  overtaken by another, or by signing out, is closed again. */
    async connect(signIn: MailSignIn, newSenderDays: number): Promise<MailConnectResult> {
      const closing = disconnect();
      const own = attempt;
      await closing;
      const secure = signIn.port === IMAPS_PORT;
      const started = makeClient({
        host: signIn.host,
        port: signIn.port,
        secure,
        // Never logged in to unencrypted, as over SMTP.
        ...(!secure && { doSTARTTLS: true }),
        auth: { user: signIn.email, pass: signIn.password },
        logger: false,
        clientInfo: { name: "TET" },
      });
      // ImapFlow tells of a failing socket as an event: unheard, it would end the process.
      started.on("error", (error: unknown) => fail("the mail connection failed", error));
      try {
        await started.connect();
      } catch (error) {
        const failed = error as ImapFlowError;
        return { ok: false, refused: failed.authenticationFailed === true, error: failed.responseText || errorMessage(error) };
      }
      try {
        ({ folders, sent } = await foldersOf(started));
      } catch (error) {
        started.close();
        return { ok: false, refused: false, error: errorMessage(error) };
      }
      if (own !== attempt) {
        started.close();
        return { ok: false, refused: false, error: "The connection was given up for another" };
      }
      client = started;
      account = signIn;
      days = newSenderDays;
      started.on("close", () => {
        if (client === started) {
          client = undefined;
          stopTimer();
          emit({ type: "close" });
        }
      });
      started.on("exists", () => syncSoon());
      timer = setInterval(syncSoon, SYNC_EVERY_MS);
      syncSoon();
      return { ok: true, folders };
    },

    disconnect,

    /** Whether the SMTP server takes the login; throws its words where it does not. */
    async checkSending(signIn: MailSignIn): Promise<void> {
      try {
        await makeTransport(smtpOf(signIn)).verify();
      } catch (error) {
        throw new Error(`The SMTP server did not take the sign-in: ${errorMessage(error)}`, { cause: error });
      }
    },

    /** Sends the mail to its one address, in the thread of the mail it answers. Done once the SMTP
     *  server took it: its copy in the sent mail, which the timeline shows, follows (`keepCopy`). */
    async send(mail: MailToSend): Promise<void> {
      const connected = client;
      if (!connected || !account) {
        throw new Error("The mail account is not connected");
      }
      const message = new MailComposer({
        from: account.email,
        to: mail.to,
        text: mail.text,
        attachments: mail.files.map((file) => ({
          filename: file.name,
          contentType: file.mimetype || undefined,
          content: Buffer.from(file.dataBase64, "base64"),
        })),
        subject: mail.subject,
        ...(mail.answers && replyHeaders(mail.answers)),
      }).compile();
      const raw = await message.build();
      await makeTransport(smtpOf(account)).sendMail({ envelope: message.getEnvelope(), raw });
      void keepCopy(connected, message.messageId(), raw);
    },

    /** Signed out: deletes the mails and attachments, keeps the addresses and contacts. */
    async wipe(): Promise<void> {
      await disconnect();
      account = undefined;
      store().wipe("mail");
    },

    /** How far back a new sender's mails are taken, read again now. */
    setNewSenderDays(newSenderDays: number): void {
      days = newSenderDays;
      syncSoon();
    },

    syncSoon,

    /** A mail's attachment, fetched to its own file once. */
    async fetchAttachment(addressId: number, message: StoredMailMessage, part: string): Promise<FetchedMedia> {
      const attachment = message.attachments.find((entry) => entry.part === part);
      if (!attachment) {
        throw new Error("The mail has no such attachment");
      }
      const mimetype = attachment.mimetype ?? UNKNOWN_TYPE;
      const file = attachmentFile(store().attachmentsDir(addressId, message.id), attachment);
      if (fs.existsSync(file)) {
        return { path: file, size: fs.statSync(file).size, mimetype };
      }
      const connected = client;
      if (!connected) {
        throw new Error("The mail account is not connected");
      }
      const written = await inFolder(connected, message.folder, async (mailbox) => {
        // Fetched by another call while this one waited for the folder.
        if (fs.existsSync(file)) {
          return true;
        }
        if (String(mailbox.uidValidity) !== message.uidValidity) {
          return false;
        }
        const { content } = await connected.download(String(message.uid), part, { uid: true, decodeText: false });
        if (!content) {
          return false;
        }
        await writeMedia(file, content);
        return true;
      });
      if (!written) {
        throw new Error("The mail is no longer on the server");
      }
      return { path: file, size: fs.statSync(file).size, mimetype };
    },
  };
}
