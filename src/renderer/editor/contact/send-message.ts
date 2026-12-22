import { errorMessage } from "../../../shared/errors";
import type { Channel, MailMessage, OutgoingFile, OutgoingMessage, TimelineKind } from "../../../shared/types/contacts";
import { toBase64 } from "../../ui/base64";
import { notify } from "../../ui/Notices";
import { viewOf } from "../editor-views";
import { underTrackedBar } from "../tracked/tracked-views";

/** What was written for a channel, or as a note, and not sent yet. */
export interface MessageDraft {
  text: string;
  files: File[];
  /** A mail's alone. */
  subject: string;
  /** The contact's mail it answers; none for a new mail. */
  replyTo?: MailMessage;
}

async function outgoingFile(file: File): Promise<OutgoingFile> {
  return { name: file.name, mimetype: file.type, dataBase64: toBase64(await file.arrayBuffer()) };
}

async function deliver(contactId: number, message: OutgoingMessage): Promise<void> {
  const result = await window.tet.contacts.send(contactId, message);
  if (!result.ok) {
    throw new Error(result.error);
  }
}

/** A WhatsApp message takes one file: the text goes with the first, each other is a message of its own,
 *  and `onLeft` is told what is left to send after each. */
async function deliverWhatsApp(
  contactId: number,
  addressId: number,
  draft: MessageDraft,
  onLeft: (left: MessageDraft) => void,
): Promise<void> {
  let left = draft;
  do {
    const file = left.files.at(0);
    await deliver(contactId, { channel: "whatsapp", addressId, text: left.text.trim(), ...(file && { file: await outgoingFile(file) }) });
    left = { ...left, text: "", files: left.files.slice(1) };
    onLeft(left);
  } while (left.files.length > 0);
}

async function deliverMail(contactId: number, addressId: number, { text, files, subject, replyTo }: MessageDraft): Promise<void> {
  await deliver(contactId, {
    channel: "mail",
    addressId,
    text: text.trim(),
    files: await Promise.all(files.map(outgoingFile)),
    subject: subject.trim(),
    ...(replyTo && { replyTo: replyTo.id }),
  });
}

async function deliverNote(contactId: number, { text, files }: MessageDraft): Promise<void> {
  const result = await window.tet.contacts.addNote(contactId, { text: text.trim(), files: await Promise.all(files.map(outgoingFile)) });
  if (!result.ok) {
    throw new Error(result.error);
  }
}

const REFUSED: Record<TimelineKind, string> = {
  whatsapp: "Could not send the WhatsApp message",
  mail: "Could not send the email",
  note: "Could not add the note",
};

/** Sends what was written to the contact's address, or posts it as a note, under the tab's progress bar; false, with a notice,
 *  when it was refused: then `onLeft` was told of what did go out, and the rest is still to send. */
export async function sendDraft(
  tabId: string,
  contactId: number,
  to: { channel: Channel; addressId: number } | { channel: "note" },
  draft: MessageDraft,
  onLeft: (left: MessageDraft) => void,
): Promise<boolean> {
  const view = viewOf(tabId);
  if (!view) {
    return false;
  }
  try {
    await underTrackedBar(view, () => {
      switch (to.channel) {
        case "whatsapp":
          return deliverWhatsApp(contactId, to.addressId, draft, onLeft);
        case "mail":
          return deliverMail(contactId, to.addressId, draft);
        case "note":
          return deliverNote(contactId, draft);
      }
    });
    return true;
  } catch (error) {
    notify("error", `${REFUSED[to.channel]}: ${errorMessage(error)}`);
    return false;
  }
}
