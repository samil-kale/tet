import { failure } from "../shared/errors";
import { effectivePrompt } from "../shared/prompts";
import type { AgentId } from "../shared/types/agents";
import {
  contactFileName,
  isEmailAddress,
  mediaWords,
  whatsappNumberOf,
  type AddressEdit,
  type Contact,
  type ContactChange,
  type ContactCreated,
  type ContactEdit,
  type ContactEdited,
  type MailAttachment,
  type MailMessage,
  type NewContact,
  type NoteMessage,
  type TimelineKind,
  type WhatsAppMessage,
} from "../shared/types/contacts";
import type { ActionResult } from "../shared/types/action";
import type { ProjectRef } from "../shared/types/project";
import type { HandoverResult } from "../shared/types/terminals";
import type { Contacts } from "./contacts/contacts";
import type { ContactOps } from "./ctl/ctl-verb";
import type { AgentMessage } from "./contacts/protocol";
import type { ProjectStore } from "./store/project-store";
import { notOpenMessage } from "./store/runtime-ref";
import type { SettingsAccess } from "./store/settings";
import type { SessionManagerRegistry } from "./terminals/session-registry";
import type { InitialFile } from "./terminals/tab-state";
import { linkedSessions, sendFileToAgent } from "./tracked";

/**
 * What the contacts do beyond reading them: a contact or a message of theirs sent to an agent, as an issue is
 * (`sendFileToAgent`), into the contact's session, or to make an issue of, and the changes that move
 * its session — taken off a project, or merged into another contact, whose session it becomes where
 * that one has none.
 */
export interface ContactDeps {
  settings: SettingsAccess;
  store: ProjectStore;
  tabManagers: SessionManagerRegistry;
  contacts: Pick<
    Contacts,
    | "agentMessage"
    | "agentFiles"
    | "contact"
    | "contacts"
    | "messages"
    | "updateContact"
    | "merge"
    | "detach"
    | "addMailAddress"
    | "createContact"
    | "saveContactEdit"
    | "markSeen"
    | "setDone"
    | "addNote"
    | "whatsapp"
    | "mail"
  >;
}

function twoDigits(value: number): string {
  return String(value).padStart(2, "0");
}

/** Hours and minutes of the local day, as the phone shows them. */
function clock(at: number): string {
  const time = new Date(at);
  return `${twoDigits(time.getHours())}:${twoDigits(time.getMinutes())}`;
}

/** The local date, YYYY-MM-DD. */
function dateOf(at: number): string {
  const day = new Date(at);
  return `${day.getFullYear()}-${twoDigits(day.getMonth() + 1)}-${twoDigits(day.getDate())}`;
}

function quoted(text: string): string[] {
  return text ? text.split("\n").map((line) => `> ${line}`) : [];
}

/** The line naming a mail's attachments or a note's files, `label` before them; none without any. */
function filesLine(label: string, files: readonly MailAttachment[], attached: boolean): string[] {
  const names = files.map((file) => file.fileName ?? "attachment").join(", ");
  return names ? [`${label}: ${names}${attached ? " (attached)" : ""}`] : [];
}

/** One WhatsApp message as the agent reads it: who wrote it when, its media in words, its text quoted. */
function whatsappMarkdown(message: WhatsAppMessage, sender: string, selected: boolean, attached: boolean): string {
  const head = `**${message.fromMe ? "You" : sender}**, ${clock(message.at)}${selected ? " — the message sent to you" : ""}:`;
  if (message.deleted) {
    return `${head}\n> (deleted)`;
  }
  const media = message.media ? [`${mediaWords(message.media)}${attached ? " (attached)" : ""}`] : [];
  return [head, ...media.flatMap(quoted), ...quoted(message.text)].join("\n");
}

/** One mail as the agent reads it: who wrote it when, its subject and attachments, its text quoted.
 *  A person by their name alone, never their address. */
function mailMarkdown(message: MailMessage, sender: string, selected: boolean, attached: boolean): string {
  const from = message.fromMe ? "You" : message.from.name || sender;
  const head = `**${from}**, ${dateOf(message.at)} ${clock(message.at)}${selected ? " — the mail sent to you" : ""}:`;
  return [
    head,
    `Subject: ${message.subject || "(none)"}`,
    ...filesLine("Attachments", message.attachments, attached),
    ...quoted(message.text),
  ].join("\n");
}

/** The user's note as the agent reads it: when it was posted, its files, its text quoted. */
function noteMarkdown(note: NoteMessage, attached: boolean): string {
  return [
    `**Internal note**, ${dateOf(note.at)} ${clock(note.at)} — the note sent to you, which the contact never saw:`,
    ...filesLine("Files", note.attachments, attached),
    ...quoted(note.text),
  ].join("\n");
}

/** What the agent reads a message's channel as. */
const CHANNEL_WORDS: Record<TimelineKind, string> = { whatsapp: "WhatsApp", mail: "Email", note: "Internal note" };

/** The name the agent reads a contact by: TET's, else the one a channel gives, never an address. */
function agentName(contact: Contact): string {
  return contact.name || contact.addresses.find((address) => address.label)?.label || "The customer";
}

/** Who the contact is to the user, as a file's opening parts: the name, the company, the `channel` a
 *  message came over, the fields and the notes. No number and no address: the agent needs nothing of
 *  them. */
function contactHead(contact: Contact, channel?: TimelineKind): string[] {
  const fields = contact.fields.map(({ key, value }) => `- ${key}: ${value}`);
  return [
    `# Contact: ${agentName(contact)}`,
    ...(contact.company ? [`Company: ${contact.company}`] : []),
    ...(channel ? [`Channel: ${CHANNEL_WORDS[channel]}`] : []),
    ...(fields.length > 0 ? ["## Metadata", fields.join("\n")] : []),
    ...(contact.notes ? ["## Notes", contact.notes] : []),
  ];
}

/** The file a tab opened on a contact without a message reads. */
export function contactMarkdown(contact: Contact): string {
  return contactHead(contact).join("\n\n");
}

/**
 * The file a tab opened on a contact's message reads: who the contact is (`contactHead`), then the message — a WhatsApp message after that day's before
 * it, a mail after the mails of its thread, a note alone — marked, and whether its files are `attached`.
 */
export function contactMessageMarkdown(agent: AgentMessage, attached: boolean): string {
  const { contact } = agent;
  const name = agentName(contact);
  const selected = agent.messages[agent.messages.length - 1];
  const head = contactHead(contact, agent.channel);
  if (agent.channel === "whatsapp") {
    return [
      ...head,
      `## Messages of ${dateOf(selected.at)}`,
      ...agent.messages.map((message) => whatsappMarkdown(message, name, message === selected, message === selected && attached)),
    ].join("\n\n");
  }
  if (agent.channel === "note") {
    return [...head, "## Note", ...agent.messages.map((note) => noteMarkdown(note, attached))].join("\n\n");
  }
  const subject = (selected as MailMessage).subject;
  return [
    ...head,
    `## Email thread${subject ? `: ${subject}` : ""}`,
    ...agent.messages.map((message) => mailMarkdown(message, name, message === selected, message === selected && attached)),
  ].join("\n\n");
}

/** The first prompt of a tab opened on a contact's message: the setting's text, how the message is
 *  marked done, then the file. Its id stays unquoted: quoting is the agent's own shell's. */
export function contactPrompt(text: string, contactId: number, messageId: string): string {
  return `${text}\n\nThe message is marked done with \`tet-ctl contacts-set-done ${contactId} <message-id> on\`, its id quoted for your shell: ${messageId}\n\nThe file:`;
}

/** `contactPrompt` of a tab making an issue of the message, saying how the issue is made and the tab's
 *  session linked to it before. */
function contactIssuePrompt(text: string, contactId: number, messageId: string): string {
  return contactPrompt(
    `${text}\n\nThe issue is created with \`tet-ctl issues-create <title> <description>\`, which answers its number, and your session linked to it with \`tet-ctl issues-link-session <number> <tab-id>\`, your tab's id in the environment variable TET_TAB_ID.`,
    contactId,
    messageId,
  );
}

/** The first prompt of a tab on a contact's message, by the setting whose text it starts with. */
const CONTACT_PROMPTS = { contactMessage: contactPrompt, contactIssue: contactIssuePrompt };

/** Refuses a contact not in the project. */
function assertInProject(contact: Contact | undefined, projectId: string): asserts contact is Contact {
  if (!contact?.projects.includes(projectId)) {
    throw new Error("The contact is not in this project");
  }
}

/** The file a tab opened on the contact alone reads (`contactMarkdown`), its first prompt saying how
 *  their messages are read. Refused for a contact not in the project. */
async function contactFile(deps: ContactDeps, ref: ProjectRef, contactId: number): Promise<InitialFile> {
  const contact = await deps.contacts.contact(contactId);
  assertInProject(contact, ref.projectId);
  const text = effectivePrompt(deps.settings.get().prompts.texts, "contact");
  return {
    name: contactFileName(contactId),
    content: contactMarkdown(contact),
    prompt: `${text}\n\nTheir messages are read with \`tet-ctl contacts-read ${contactId}\`.\n\nThe file:`,
  };
}

/** The file a tab opened on the contact's message reads (`contactMessageMarkdown`), its first prompt
 *  the setting `promptId`'s (`CONTACT_PROMPTS`), its media or attachments handed along: fetched only as
 *  the tab writes the file, so the tab is there at once. Refused for a contact not in the project. */
async function contactMessageFile(
  deps: ContactDeps,
  ref: ProjectRef,
  contactId: number,
  messageId: string,
  promptId: keyof typeof CONTACT_PROMPTS,
): Promise<InitialFile> {
  const agent = await deps.contacts.agentMessage(contactId, messageId);
  assertInProject(agent.contact, ref.projectId);
  const text = effectivePrompt(deps.settings.get().prompts.texts, promptId);
  return {
    name: contactFileName(contactId),
    content: async () => {
      const attachments = await deps.contacts.agentFiles(contactId, messageId);
      return { text: contactMessageMarkdown(agent, attachments.length > 0), attachments };
    },
    prompt: CONTACT_PROMPTS[promptId](text, contactId, messageId),
  };
}

/**
 * A new tab of the agent in the repository or worktree, the contact's message with what it is read
 * with and what TET keeps of the contact its first prompt (`contactMessageFile`), or without a
 * `messageId` the contact alone (`contactFile`); the tab's session is
 * linked to the contact once it has one. Refused for a contact not in the project, or with a session
 * there already. A notice of the refusal names no contact. `sandboxOnly` as `sendFileToAgent` takes it.
 */
export function sendContactToAgent(
  deps: ContactDeps,
  ref: ProjectRef,
  contactId: number,
  messageId: string | undefined,
  agentId: AgentId,
  sandboxOnly = false,
): Promise<HandoverResult> {
  const read = () =>
    messageId === undefined ? contactFile(deps, ref, contactId) : contactMessageFile(deps, ref, contactId, messageId, "contactMessage");
  return sendFileToAgent(deps, ref, { link: { kind: "contact", number: contactId }, name: "the contact" }, read, agentId, sandboxOnly);
}

/**
 * The contact's message typed into the contact's session in the project, without Enter, as
 * `sendContactToAgent` hands it to a new tab (TabSessionManager.typeFile): an archived session reopened
 * first, one not running typed into once it runs. Refused for a contact not in the project or without
 * a session there.
 */
export async function sendContactToSession(
  deps: ContactDeps,
  projectId: string,
  contactId: number,
  messageId: string,
): Promise<ActionResult> {
  try {
    const file = await contactMessageFile(deps, { projectId }, contactId, messageId, "contactMessage");
    const session = linkedSessions(deps, projectId, "contact")[contactId];
    if (!session) {
      throw new Error("The contact has no session");
    }
    const manager = deps.tabManagers.get(session.ref);
    if (!manager) {
      throw new Error(notOpenMessage(deps.store, session.ref));
    }
    if (session.archived) {
      const reopened = await manager.reopenArchived(session.tabId);
      if (!reopened.ok) {
        return reopened;
      }
    }
    return manager.typeFile(session.tabId, file);
  } catch (error) {
    return failure(error);
  }
}

/**
 * A new tab of the agent in the repository or worktree that makes an issue of the contact's message on
 * the project's tracker and links its session to the issue, handed the message as `sendContactToAgent`
 * hands it. The contact's session is left alone, so each of its messages can become an issue. Refused
 * for a contact not in the project. `sandboxOnly` as `sendFileToAgent` takes it.
 */
export function createContactIssue(
  deps: ContactDeps,
  ref: ProjectRef,
  contactId: number,
  messageId: string,
  agentId: AgentId,
  sandboxOnly = false,
): Promise<HandoverResult> {
  const read = () => contactMessageFile(deps, ref, contactId, messageId, "contactIssue");
  return sendFileToAgent(deps, ref, undefined, read, agentId, sandboxOnly);
}

/** The contact changed as the user asked; taken off a project, its session there is no longer linked to
 *  it, nor a tab waiting to link one. */
export async function updateContact(deps: ContactDeps, contactId: number, change: ContactChange): Promise<void> {
  const before = change.projects && (await deps.contacts.contact(contactId));
  await deps.contacts.updateContact(contactId, change);
  for (const projectId of before?.projects ?? []) {
    if (!change.projects?.includes(projectId)) {
      deps.tabManagers.forgetLink(projectId, { kind: "contact", number: contactId });
    }
  }
}

/** Each project's session of a contact gone into another, moved to it where it has none there. */
function moveSessions(deps: ContactDeps, from: Contact | undefined, intoId: number): void {
  if (!from) {
    return;
  }
  for (const projectId of from.projects) {
    deps.tabManagers.moveLink(projectId, { kind: "contact", number: from.id }, intoId);
  }
}

/** `fromId` merged into `intoId` (`ContactStore.merge`), its sessions moving with it. */
export async function mergeContacts(deps: ContactDeps, fromId: number, intoId: number): Promise<void> {
  const from = await deps.contacts.contact(fromId);
  await deps.contacts.merge(fromId, intoId);
  moveSessions(deps, from, intoId);
}

/** What refuses a text that is no mail address, or no WhatsApp number with its country code. */
const NO_EMAIL = "Enter an email address.";
const NO_NUMBER = "Enter the number with its country code, after a + or 00.";

/** The mail address added to the contact (`ContactStore.addMailAddress`); the contact that held it,
 *  merged in, moves its sessions along and is answered. */
export async function addMailAddress(deps: ContactDeps, contactId: number, email: string): Promise<{ merged?: number }> {
  const address = email.trim();
  if (!isEmailAddress(address)) {
    throw new Error(NO_EMAIL);
  }
  // Read before: the contact merged in is gone after.
  const owners = await deps.contacts.contacts();
  const added = await deps.contacts.addMailAddress(contactId, address);
  if (added.merged !== undefined) {
    moveSessions(
      deps,
      owners.find((contact) => contact.id === added.merged),
      contactId,
    );
  }
  return added;
}

/** A contact the user created (`NewContact`), refused at the field whose text is no mail address or no
 *  WhatsApp number with its country code (`whatsappNumberOf`), or with neither typed. */
export async function createContact(deps: ContactDeps, contact: NewContact): Promise<ContactCreated> {
  const email = contact.email.trim();
  const typedPhone = contact.phone.trim();
  const phone = typedPhone === "" ? "" : whatsappNumberOf(typedPhone);
  if (email === "" && typedPhone === "") {
    return { ok: false, error: "Enter an email address or a WhatsApp number." };
  }
  if (email !== "" && !isEmailAddress(email)) {
    return { ok: false, field: "email", error: NO_EMAIL };
  }
  if (phone === undefined) {
    return { ok: false, field: "phone", error: NO_NUMBER };
  }
  try {
    return await deps.contacts.createContact({ name: contact.name.trim(), email, phone, projects: contact.projects });
  } catch (error) {
    return failure(error);
  }
}

/** A contact as the user edited it (`ContactEdit`), refused at the address whose text is no mail address
 *  or no WhatsApp number with its country code, or is another's typed with it. */
export async function saveContactEdit(deps: ContactDeps, contactId: number, edit: ContactEdit): Promise<ContactEdited> {
  const addresses: AddressEdit[] = [];
  for (const [address, { id, channel, text }] of edit.addresses.entries()) {
    const email = text.trim();
    const typed = channel === "whatsapp" ? whatsappNumberOf(text) : isEmailAddress(email) ? email : undefined;
    if (typed === undefined) {
      return { ok: false, address, error: channel === "mail" ? NO_EMAIL : NO_NUMBER };
    }
    if (addresses.some((other) => other.channel === channel && other.text.toLowerCase() === typed.toLowerCase())) {
      return { ok: false, address, error: `The ${channel === "mail" ? "address" : "number"} is typed twice.` };
    }
    addresses.push({ id, channel, text: typed });
  }
  try {
    return await deps.contacts.saveContactEdit(contactId, { ...edit, name: edit.name.trim(), company: edit.company.trim(), addresses });
  } catch (error) {
    return failure(error);
  }
}

/** What `tet-ctl`'s contact verbs do, the same the window's IPC does (ipc/contacts.ts). */
export function contactOps(deps: ContactDeps): ContactOps {
  const { contacts } = deps;
  return {
    list: () => contacts.contacts(),
    get: (contactId) => contacts.contact(contactId),
    messages: (contactId, before, limit, channel) => contacts.messages(contactId, before, limit, channel),
    update: (contactId, change) => updateContact(deps, contactId, change),
    merge: (fromId, intoId) => mergeContacts(deps, fromId, intoId),
    detach: (contactId, addressId) => contacts.detach(contactId, addressId),
    addMailAddress: (contactId, email) => addMailAddress(deps, contactId, email),
    create: async (contact) => {
      const created = await createContact(deps, contact);
      if (!created.ok) {
        throw new Error(created.error);
      }
      return created.contactId;
    },
    markSeen: (contactId, at) => contacts.markSeen(contactId, at),
    setDone: (contactId, messageId, done) => contacts.setDone(contactId, messageId, done),
    addNote: (contactId, text) => contacts.addNote(contactId, { text, files: [] }),
    status: () => ({ whatsapp: contacts.whatsapp.status(), mail: contacts.mail.status() }),
  };
}
