import { addressWords, CHANNELS, contactName, reaches, type Channel, type Contact } from "../../../shared/types/contacts";
import { previewLine } from "../../editor/contact/contact-words";

/** What the Contacts lane lists: the project's contacts, or every one, to assign and merge them. */
export type ContactListView = "contacts" | "all";

export const CONTACT_LIST_VIEWS: readonly ContactListView[] = ["contacts", "all"];

/** The channels by the names the Channel filter lists. */
export const CHANNEL_NAMES = { WhatsApp: "whatsapp", Email: "mail" } as const satisfies Record<string, Channel>;

/** A contact as its row shows it. */
export interface ContactRow {
  contact: Contact;
  name: string;
  /** Assigned to the active project. */
  inProject: boolean;
  /** The names of the projects it is assigned to, as All Contacts shows them. */
  projectNames: string;
  /** The channels its detail is of: its newest message's in the project's list, its addresses' in All
   *  Contacts. */
  channels: Channel[];
  /** Its newest message, when and what; in All Contacts its addresses. */
  detail: string;
  tooltip: string;
}

/** Whether the filter's words are all in the contact's name, company, the names its channels give,
 *  its addresses or its fields' values. */
function matches(contact: Contact, words: readonly string[]): boolean {
  const searched = [
    contactName(contact),
    contact.company,
    ...contact.addresses.flatMap((address) => [address.label, addressWords(address)]),
    ...contact.fields.map((field) => field.value),
  ]
    .join("\n")
    .toLowerCase();
  return words.every((word) => searched.includes(word));
}

/**
 * The rows of the Contacts lane, newest message first as main lists them: the active project's
 * contacts, or every one, of `channel` alone where one is picked; those the filter's words match.
 */
export function contactRows(
  contacts: readonly Contact[],
  view: ContactListView,
  projectId: string,
  projectNames: ReadonlyMap<string, string>,
  filter: string,
  channel: Channel | undefined,
): ContactRow[] {
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  return contacts
    .filter(
      (contact) =>
        (view === "all" || contact.projects.includes(projectId)) &&
        (channel === undefined || reaches(contact, channel)) &&
        matches(contact, words),
    )
    .map((contact) => {
      const name = contactName(contact);
      const names = contact.projects.flatMap((id) => projectNames.get(id) ?? []).join(", ");
      const addresses = contact.addresses.map(addressWords);
      return {
        contact,
        name,
        inProject: contact.projects.includes(projectId),
        projectNames: names,
        channels: view === "all" ? CHANNELS.filter((each) => reaches(contact, each)) : contact.last ? [contact.last.channel] : [],
        detail: view === "all" ? addresses.join(", ") : previewLine(contact.last),
        tooltip: [name, ...(contact.company ? [contact.company] : []), ...addresses, `Projects: ${names || "none"}`].join("\n"),
      };
    });
}

/** The contact's projects with the active one added or taken off. */
export function withProject(contact: Contact, projectId: string, assigned: boolean): string[] {
  const rest = contact.projects.filter((id) => id !== projectId);
  return assigned ? [...rest, projectId] : rest;
}
