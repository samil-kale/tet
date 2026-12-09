import { effectivePrompt } from "../shared/prompts";
import type { AgentId } from "../shared/types/agents";
import { mediaWords, type ChatContact, type ChatContactChange, type ChatMessage } from "../shared/types/chats";
import type { ProjectRef } from "../shared/types/project";
import type { HandoverResult } from "../shared/types/terminals";
import type { ProjectStore } from "./store/project-store";
import type { SettingsAccess } from "./store/settings";
import type { SessionManagerRegistry } from "./terminals/session-registry";
import { sendLinkedToAgent } from "./tracked";
import type { AgentChat } from "./whatsapp/protocol";
import type { WhatsApp } from "./whatsapp/whatsapp";

/**
 * What the WhatsApp chats do beyond reading them: a contact's message sent to an agent, as an issue is
 * (`sendLinkedToAgent`), and a contact's change that takes it off a project, which takes its session
 * there off it too.
 */
export interface ChatDeps {
  settings: SettingsAccess;
  store: ProjectStore;
  tabManagers: SessionManagerRegistry;
  whatsapp: Pick<WhatsApp, "agentChat" | "contacts" | "updateContact">;
}

/** Hours and minutes of the local day, as the chat on the phone shows them. */
function clock(at: number): string {
  const time = new Date(at);
  return `${String(time.getHours()).padStart(2, "0")}:${String(time.getMinutes()).padStart(2, "0")}`;
}

/** The local date, YYYY-MM-DD. */
function dateOf(at: number): string {
  const day = new Date(at);
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
}

/** One message as the agent reads it: who wrote it when, its media in words, its text quoted. */
function messageMarkdown(message: ChatMessage, sender: string, selected: boolean, attached: boolean): string {
  const head = `**${message.fromMe ? "You" : sender}**, ${clock(message.at)}${selected ? " — the message sent to you" : ""}:`;
  if (message.deleted) {
    return `${head}\n> (deleted)`;
  }
  const media = message.media ? [`${mediaWords(message.media)}${attached ? " (attached)" : ""}`] : [];
  const lines = [...media, ...(message.text ? message.text.split("\n") : [])];
  return [head, ...lines.map((line) => `> ${line}`)].join("\n");
}

/**
 * The file a tab opened on a contact's message reads: who the contact is to the user (TET's name,
 * the company, the notes), then that day's messages up to the one sent, which is marked. The phone
 * number is left out: the agent needs nothing of it.
 */
export function chatMessageMarkdown({ contact, messages, mediaPath }: AgentChat): string {
  const name = contact.name || contact.whatsappName || "The customer";
  const selected = messages[messages.length - 1];
  const about = [
    ...(contact.whatsappName && contact.whatsappName !== name ? [`WhatsApp name: ${contact.whatsappName}`] : []),
    ...(contact.company ? [`Company: ${contact.company}`] : []),
  ];
  return [
    `# WhatsApp: ${name}`,
    ...(about.length > 0 ? [about.join("\n\n")] : []),
    ...(contact.notes ? ["## Notes", contact.notes] : []),
    `## Messages of ${dateOf(selected.at)}`,
    ...messages.map((message) => messageMarkdown(message, name, message === selected, message === selected && mediaPath !== undefined)),
  ].join("\n\n");
}

/** The first prompt of a tab opened on a contact's message: the setting's text, then the file. */
export function chatPrompt(text: string): string {
  return `${text}\n\nThe file:`;
}

/**
 * A new tab of the agent in the repository or worktree, the contact's message with that day's before
 * it and what TET keeps of the contact its first prompt, its media handed along; the tab's session is
 * linked to the contact once it has one. Refused for a contact not in the project, or with a session
 * there already. A notice of the refusal names no contact.
 */
export function sendChatToAgent(
  deps: ChatDeps,
  ref: ProjectRef,
  contactId: number,
  messageId: string,
  agentId: AgentId,
): Promise<HandoverResult> {
  const read = async () => {
    const chat = await deps.whatsapp.agentChat(contactId, messageId);
    if (!chat.contact.projects.includes(ref.projectId)) {
      throw new Error("The contact is not in this project");
    }
    return {
      name: `chat-${contactId}.md`,
      content: chatMessageMarkdown(chat),
      prompt: chatPrompt(effectivePrompt(deps.settings.get().prompts.texts, "chatMessage")),
      ...(chat.mediaPath && { attachments: [chat.mediaPath] }),
    };
  };
  return sendLinkedToAgent(deps, ref, { kind: "chat", number: contactId }, "the contact", read, agentId);
}

/** The contact changed as the user asked; taken off a project, its session there is no longer linked to
 *  it, nor a tab waiting to link one. */
export async function updateChatContact(deps: ChatDeps, contactId: number, change: ChatContactChange): Promise<void> {
  const before: ChatContact | undefined = change.projects && (await deps.whatsapp.contacts()).find((contact) => contact.id === contactId);
  await deps.whatsapp.updateContact(contactId, change);
  for (const projectId of before?.projects ?? []) {
    if (!change.projects?.includes(projectId)) {
      deps.tabManagers.forgetLink(projectId, { kind: "chat", number: contactId });
    }
  }
}
