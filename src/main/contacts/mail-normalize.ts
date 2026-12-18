import type { MessageAddressObject, MessageStructureObject } from "imapflow";
import type { MailAttachment, MailPerson } from "../../shared/types/contacts";
import type { StoredMailMessage } from "./protocol";

/** The headers a mail is fetched with beside its envelope: those telling a mailing list or an
 *  automatic mail apart, and the ids it answers. */
export const MAIL_HEADERS = ["list-unsubscribe", "list-id", "precedence", "auto-submitted", "references"];

/** The most of a mail's text kept: a pasted log cut there, never an address's whole store. */
export const MAX_MAIL_TEXT = 100 * 1024;

/** A fetched header block, by lower-case name: each value unfolded, the first of a name kept. */
export function headersOf(raw: Buffer | undefined): Map<string, string> {
  const headers = new Map<string, string>();
  const lines = (raw?.toString("utf8") ?? "").split(/\r?\n/);
  let name: string | undefined;
  for (const line of lines) {
    if (/^[ \t]/.test(line) && name !== undefined) {
      headers.set(name, `${headers.get(name) ?? ""} ${line.trim()}`);
      continue;
    }
    const colon = line.indexOf(":");
    if (colon <= 0) {
      name = undefined;
      continue;
    }
    const key = line.slice(0, colon).trim().toLowerCase();
    name = headers.has(key) ? undefined : key;
    if (name !== undefined) {
      headers.set(name, line.slice(colon + 1).trim());
    }
  }
  return headers;
}

/**
 * A mail no person wrote to the user alone: a mailing list's or a newsletter's, which say so in their
 * headers (RFC 2369, 2919, 3834), never told by its words.
 */
export function isBulk(headers: Map<string, string>): boolean {
  if (headers.has("list-unsubscribe") || headers.has("list-id")) {
    return true;
  }
  if (/^(bulk|list|junk)$/i.test(headers.get("precedence") ?? "")) {
    return true;
  }
  const auto = headers.get("auto-submitted");
  return auto !== undefined && auto.toLowerCase() !== "no";
}

/** The Message-IDs a header names, without their angle brackets. */
export function messageIdsOf(value: string | undefined): string[] {
  return [...(value ?? "").matchAll(/<([^<>\s]+)>/g)].map((match) => match[1]);
}

/** The Message-IDs a mail answers: the one it replies to, and those its References name. */
export function threadOf(inReplyTo: string | undefined, headers: Map<string, string>): string[] {
  return [...new Set([...messageIdsOf(headers.get("references")), ...messageIdsOf(inReplyTo)])];
}

/** TET's own id of a mail: its Message-ID, else where it lies on the server. */
export function mailIdOf(messageId: string | undefined, uidValidity: string, uid: number): string {
  return messageIdsOf(messageId)[0] ?? `${uidValidity}-${uid}`;
}

/** The subject a reply to a mail carries: its own after "Re:", but one that says so already, in English
 *  or in German. */
export function replySubject(subject: string): string {
  return /^(re|aw)\s*:/i.test(subject) ? subject : `Re: ${subject}`.trim();
}

/** The headers a reply to a mail names its thread by: the mail and those it answers; none for a mail
 *  without a Message-ID. */
export function replyHeaders({ id, uid, uidValidity, thread }: Pick<StoredMailMessage, "id" | "uid" | "uidValidity" | "thread">): {
  inReplyTo?: string;
  references?: string[];
} {
  if (id === mailIdOf(undefined, uidValidity, uid)) {
    return {};
  }
  return { inReplyTo: `<${id}>`, references: [...thread, id].map((messageId) => `<${messageId}>`) };
}

export function personOf(address: MessageAddressObject | undefined): MailPerson {
  return { name: address?.name?.trim() ?? "", email: address?.address?.trim() ?? "" };
}

/** A mail's text part to read and its attachments, out of its structure. */
export interface MailParts {
  text?: { part: string; html: boolean };
  attachments: MailAttachment[];
}

/**
 * The part read as a mail's text — its first plain text, else its first HTML — and its attachments:
 * every part sent as one, and every other named part, but an image its HTML shows by its Content-ID.
 * A part of a mail without parts is "1".
 */
export function partsOf(structure: MessageStructureObject | undefined): MailParts {
  let plain: string | undefined;
  let html: string | undefined;
  const attachments: MailAttachment[] = [];
  const walk = (node: MessageStructureObject): void => {
    const type = node.type.toLowerCase();
    if (node.childNodes && type.startsWith("multipart/")) {
      node.childNodes.forEach(walk);
      return;
    }
    const part = node.part ?? "1";
    const fileName = node.dispositionParameters?.filename ?? node.parameters?.name;
    const attached = node.disposition?.toLowerCase() === "attachment" || (fileName !== undefined && node.id === undefined);
    if (attached || type === "message/rfc822") {
      const name = fileName ?? (type === "message/rfc822" ? "message.eml" : undefined);
      attachments.push({ part, ...(name && { fileName: name }), mimetype: type, ...(node.size !== undefined && { size: node.size }) });
    } else if (type === "text/plain") {
      plain ??= part;
    } else if (type === "text/html") {
      html ??= part;
    }
  };
  if (structure) {
    walk(structure);
  }
  const text = plain !== undefined ? { part: plain, html: false } : html !== undefined ? { part: html, html: true } : undefined;
  return { ...(text && { text }), attachments };
}

const ENTITIES: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/**
 * An HTML mail as text, never loading anything it names: what is not shown dropped, a line break for
 * every block and `<br>`, a list's items marked, every other tag gone, entities read.
 */
export function htmlToText(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(head|style|script|title)\b[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<\/(p|div|tr|ul|ol|table|blockquote|h[1-6])\s*>/gi, "\n")
    .replace(/<(p|div|tr|table|blockquote|h[1-6])\b[^>]*>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity: string, code: string) => {
      if (code.startsWith("#")) {
        const point = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
        return Number.isFinite(point) && point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : entity;
      }
      return ENTITIES[code.toLowerCase()] ?? entity;
    })
    .replace(/[ \t\u00a0]+\n/g, "\n")
    .replace(/\n[ \t\u00a0]+/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
