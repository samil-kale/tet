import { contactName, type ChatContact } from "../../../shared/types/chats";
import { previewLine } from "../../editor/chat/chat-words";

/** What the Chats lane lists: the project's contacts, or every one, to assign them. */
export type ContactView = "contacts" | "all";

export const CONTACT_VIEWS: readonly ContactView[] = ["contacts", "all"];

/** A contact as its row shows it. */
export interface ContactRow {
  contact: ChatContact;
  name: string;
  /** Assigned to the active project. */
  inProject: boolean;
  /** The names of the projects it is assigned to, as All Contacts shows them. */
  projectNames: string;
  /** Its newest message: when, and what. */
  detail: string;
  tooltip: string;
}

/** Whether the filter's words are all in the contact's name, company, WhatsApp name or number. */
function matches(contact: ChatContact, words: readonly string[]): boolean {
  const searched = [contactName(contact), contact.whatsappName, contact.company, contact.phone ?? ""].join("\n").toLowerCase();
  return words.every((word) => searched.includes(word));
}

/**
 * The rows of the Chats lane, newest chat first as main lists them: the active project's contacts,
 * or every one; those the filter's words match.
 */
export function contactRows(
  contacts: readonly ChatContact[],
  view: ContactView,
  projectId: string,
  projectNames: ReadonlyMap<string, string>,
  filter: string,
): ContactRow[] {
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  return contacts
    .filter((contact) => (view === "all" || contact.projects.includes(projectId)) && matches(contact, words))
    .map((contact) => {
      const name = contactName(contact);
      const names = contact.projects.flatMap((id) => projectNames.get(id) ?? []).join(", ");
      const whatsapp = contact.whatsappName && contact.whatsappName !== name ? [`WhatsApp: ${contact.whatsappName}`] : [];
      return {
        contact,
        name,
        inProject: contact.projects.includes(projectId),
        projectNames: names,
        detail: previewLine(contact.last),
        tooltip: [name, ...whatsapp, ...(contact.company ? [contact.company] : []), `Projects: ${names || "none"}`].join("\n"),
      };
    });
}

/** The contact's projects with the active one added or taken off. */
export function withProject(contact: ChatContact, projectId: string, assigned: boolean): string[] {
  const rest = contact.projects.filter((id) => id !== projectId);
  return assigned ? [...rest, projectId] : rest;
}
