import { failure } from "../shared/errors";
import { effectivePrompt } from "../shared/prompts";
import type { AgentId } from "../shared/types/agents";
import {
  mediaWords,
  type AddressAdded,
  type Contact,
  type ContactChange,
  type MailMessage,
  type WhatsAppMessage,
} from "../shared/types/contacts";
import type { ProjectRef } from "../shared/types/project";
import type { HandoverResult } from "../shared/types/terminals";
import type { Contacts } from "./contacts/contacts";
import type { ContactOps } from "./ctl/ctl-verb";
import type { AgentMessage } from "./contacts/protocol";
import type { ProjectStore } from "./store/project-store";
import type { SettingsAccess } from "./store/settings";
import type { SessionManagerRegistry } from "./terminals/session-registry";
import { sendLinkedToAgent } from "./tracked";

/**
 * What the contacts do beyond reading them: a contact's message sent to an agent, as an issue is
 * (`sendLinkedToAgent`), and the changes that move its session — taken off a project, or merged into
 * another contact, whose session it becomes where that one has none.
 */
export interface ContactDeps {
  settings: SettingsAccess;
  store: ProjectStore;
  tabManagers: SessionManagerRegistry;
  contacts: Pick<
    Contacts,
    | "agentMessage"
    | "contacts"
    | "messages"
    | "updateContact"
    | "merge"
    | "detach"
    | "addMailAddress"
    | "markRead"
    | "setDone"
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

/** One WhatsApp message as the agent reads it: who wrote it when, its media in words, its text quoted. */
function whatsappMarkdown(message: WhatsAppMessage, sender: string, selected: boolean, attached: boolean): string {
  const head = `**${message.fromMe ? "You" : sender}**, ${clock(message.at)}${selected ? " — the message sent to you" : ""}:`;
  if (message.deleted) {
    return `${head}\n> (deleted)`;
  }
  const media = message.media ? [`${mediaWords(message.media)}${attached ? " (attached)" : ""}`] : [];
  return [head, ...[...media, ...(message.text ? message.text.split("\n") : [])].map((line) => `> ${line}`)].join("\n");
}

/** One mail as the agent reads it: who wrote it when, its subject and attachments, its text quoted.
 *  A person by their name alone, never their address. */
function mailMarkdown(message: MailMessage, sender: string, selected: boolean, attached: boolean): string {
  const from = message.fromMe ? "You" : message.from.name || sender;
  const head = `**${from}**, ${dateOf(message.at)} ${clock(message.at)}${selected ? " — the mail sent to you" : ""}:`;
  const names = message.attachments.map((attachment) => attachment.fileName ?? "attachment").join(", ");
  return [
    head,
    `Subject: ${message.subject || "(none)"}`,
    ...(names ? [`Attachments: ${names}${attached ? " (attached)" : ""}`] : []),
    ...quoted(message.text),
  ].join("\n");
}

/** The name the agent reads a contact by: TET's, else the one a channel gives, never an address. */
function agentName(contact: Contact): string {
  return contact.name || contact.addresses.find((address) => address.label)?.label || "The customer";
}

/**
 * The file a tab opened on a contact's message reads: who the contact is to the user (the name, the
 * company, the fields and the notes), then the message — a WhatsApp message after that day's before
 * it, a mail after the mails of its thread — marked. No number and no address: the agent needs
 * nothing of them.
 */
export function contactMessageMarkdown(agent: AgentMessage): string {
  const { contact } = agent;
  const name = agentName(contact);
  const selected = agent.messages[agent.messages.length - 1];
  const fields = contact.fields.map(({ key, value }) => `- ${key}: ${value}`);
  const head = [
    `# Contact: ${name}`,
    [...(contact.company ? [`Company: ${contact.company}`] : []), `Channel: ${agent.channel === "mail" ? "Email" : "WhatsApp"}`].join(
      "\n\n",
    ),
    ...(fields.length > 0 ? ["## Metadata", fields.join("\n")] : []),
    ...(contact.notes ? ["## Notes", contact.notes] : []),
  ];
  if (agent.channel === "whatsapp") {
    return [
      ...head,
      `## Messages of ${dateOf(selected.at)}`,
      ...agent.messages.map((message) =>
        whatsappMarkdown(message, name, message === selected, message === selected && agent.mediaPath !== undefined),
      ),
    ].join("\n\n");
  }
  const subject = (selected as MailMessage).subject;
  return [
    ...head,
    `## Email thread${subject ? `: ${subject}` : ""}`,
    ...agent.messages.map((message) =>
      mailMarkdown(message, name, message === selected, message === selected && agent.attachmentPaths.length > 0),
    ),
  ].join("\n\n");
}

/** The first prompt of a tab opened on a contact's message: the setting's text, how the message is
 *  marked done, then the file. Its id stays unquoted: quoting is the agent's own shell's. */
export function contactPrompt(text: string, contactId: number, messageId: string): string {
  return `${text}\n\nThe message is marked done with \`tet-ctl contacts-set-done ${contactId} <message-id> on\`, its id quoted for your shell: ${messageId}\n\nThe file:`;
}

/**
 * A new tab of the agent in the repository or worktree, the contact's message with what it is read
 * with and what TET keeps of the contact its first prompt, its media or attachments handed along; the
 * tab's session is linked to the contact once it has one. Refused for a contact not in the project, or
 * with a session there already. A notice of the refusal names no contact. `sandboxOnly` as
 * `sendLinkedToAgent` takes it.
 */
export function sendContactToAgent(
  deps: ContactDeps,
  ref: ProjectRef,
  contactId: number,
  messageId: string,
  agentId: AgentId,
  sandboxOnly = false,
): Promise<HandoverResult> {
  const read = async () => {
    const agent = await deps.contacts.agentMessage(contactId, messageId);
    if (!agent.contact.projects.includes(ref.projectId)) {
      throw new Error("The contact is not in this project");
    }
    const attachments = agent.channel === "whatsapp" ? (agent.mediaPath ? [agent.mediaPath] : []) : agent.attachmentPaths;
    return {
      name: `contact-${contactId}.md`,
      content: contactMessageMarkdown(agent),
      prompt: contactPrompt(effectivePrompt(deps.settings.get().prompts.texts, "contactMessage"), contactId, messageId),
      ...(attachments.length > 0 && { attachments }),
    };
  };
  return sendLinkedToAgent(deps, ref, { kind: "contact", number: contactId }, "the contact", read, agentId, sandboxOnly);
}

async function contactOf(deps: ContactDeps, contactId: number): Promise<Contact | undefined> {
  return (await deps.contacts.contacts()).find((contact) => contact.id === contactId);
}

/** The contact changed as the user asked; taken off a project, its session there is no longer linked to
 *  it, nor a tab waiting to link one. */
export async function updateContact(deps: ContactDeps, contactId: number, change: ContactChange): Promise<void> {
  const before = change.projects && (await contactOf(deps, contactId));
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
    deps.tabManagers.moveLink(projectId, "contact", from.id, intoId);
  }
}

/** `fromId` merged into `intoId` (`ContactStore.merge`), its sessions moving with it. */
export async function mergeContacts(deps: ContactDeps, fromId: number, intoId: number): Promise<void> {
  const from = await contactOf(deps, fromId);
  await deps.contacts.merge(fromId, intoId);
  moveSessions(deps, from, intoId);
}

/** The mail address added to the contact (`ContactStore.addMailAddress`); the contact that held it,
 *  merged in, moves its sessions along. */
export async function addMailAddress(deps: ContactDeps, contactId: number, email: string): Promise<AddressAdded> {
  try {
    const address = email.trim();
    if (!/^[^\s@]+@[^\s@]+$/.test(address)) {
      throw new Error("Enter an email address.");
    }
    const owners = await deps.contacts.contacts();
    const { merged } = await deps.contacts.addMailAddress(contactId, address);
    if (merged !== undefined) {
      moveSessions(
        deps,
        owners.find((contact) => contact.id === merged),
        contactId,
      );
    }
    return { ok: true, ...(merged !== undefined && { merged }) };
  } catch (error) {
    return failure(error);
  }
}

/** What `tet-ctl`'s contact verbs do, the same the window's IPC does (ipc/contacts.ts). */
export function contactOps(deps: ContactDeps): ContactOps {
  const { contacts } = deps;
  return {
    list: () => contacts.contacts(),
    messages: (contactId, before, limit, channel) => contacts.messages(contactId, before, limit, channel),
    update: (contactId, change) => updateContact(deps, contactId, change),
    merge: (fromId, intoId) => mergeContacts(deps, fromId, intoId),
    detach: (contactId, addressId) => contacts.detach(contactId, addressId),
    addMailAddress: async (contactId, email) => {
      const added = await addMailAddress(deps, contactId, email);
      if (!added.ok) {
        throw new Error(added.error);
      }
      return added.merged === undefined ? {} : { merged: added.merged };
    },
    markRead: (contactId, at) => contacts.markRead(contactId, at),
    setDone: (contactId, messageId, done) => contacts.setDone(contactId, messageId, done),
    status: () => ({ whatsapp: contacts.whatsapp.status(), mail: contacts.mail.status() }),
  };
}
