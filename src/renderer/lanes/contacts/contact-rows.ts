import { addressWords, CHANNELS, contactName, reaches, type Channel, type Contact } from "../../../shared/types/contacts";
import { lastMessageWhen, shownName, type ContactShownBy } from "../../editor/contact/contact-words";

/** What the Contacts lane lists: the project's contacts, or the others, to assign and merge them. */
export type ContactListView = "contacts" | "others";

export const CONTACT_LIST_VIEWS: readonly ContactListView[] = ["contacts", "others"];

/** The channels by the names the Channel filter lists. */
export const CHANNEL_NAMES = { WhatsApp: "whatsapp", Email: "mail" } as const satisfies Record<string, Channel>;

/** A contact as its row shows it. */
export interface ContactRow {
  contact: Contact;
  name: string;
  /** The names of the projects it is assigned to, as Other Contacts shows them. */
  projectNames: string;
  /** The channels its detail is of: its newest message's in the project's list, its addresses' in Other
   *  Contacts. */
  channels: Channel[];
  /** When its newest message was; in Other Contacts its addresses. */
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
 * The rows of the Contacts lane, in main's order (`ContactStore.contacts`): the active project's
 * contacts, or those not in it, of `channel` alone where one is picked; those the filter's words match. Each
 * named as `shownBy` says, its tooltip giving its name and company both.
 */
export function contactRows(
  contacts: readonly Contact[],
  view: ContactListView,
  projectId: string,
  projectNames: ReadonlyMap<string, string>,
  filter: string,
  channel: Channel | undefined,
  shownBy: ContactShownBy,
): ContactRow[] {
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  return contacts
    .filter(
      (contact) =>
        contact.projects.includes(projectId) === (view === "contacts") &&
        (channel === undefined || reaches(contact, channel)) &&
        matches(contact, words),
    )
    .map((contact) => {
      const name = shownName(contact, shownBy);
      const names = contact.projects.flatMap((id) => projectNames.get(id) ?? []).join(", ");
      const addresses = contact.addresses.map(addressWords);
      return {
        contact,
        name,
        projectNames: names,
        channels: view === "others" ? CHANNELS.filter((each) => reaches(contact, each)) : contact.last ? [contact.last.channel] : [],
        detail: view === "others" ? addresses.join(", ") : lastMessageWhen(contact.last),
        tooltip: [
          contactName(contact),
          ...(contact.company ? [contact.company] : []),
          ...addresses,
          `Projects: ${names || "none"}`,
          ...(contact.openNotes ? [`Notes not done: ${contact.openNotes}`] : []),
        ].join("\n"),
      };
    });
}

/** A row by its contact, as it unfolds and folds away (`useTrackedRows`). */
export function contactIdOf(row: ContactRow): number {
  return row.contact.id;
}

/** The contact's projects with the active one added or taken off. */
export function withProject(contact: Contact, projectId: string, assigned: boolean): string[] {
  const rest = contact.projects.filter((id) => id !== projectId);
  return assigned ? [...rest, projectId] : rest;
}
