import { useEffect } from "react";
import { errorMessage } from "../../../shared/errors";
import type { Contact, ContactShownBy } from "../../../shared/types/contacts";
import { notify } from "../../ui/Notices";
import { createStore, useStore } from "../../ui/store";
import { keepOrder } from "./contact-order";
import { shownName } from "./contact-words";

/** Every contact, in main's order but for those read since (`keepOrder`); undefined until main first answered. */
const contacts = createStore<readonly Contact[] | undefined>(undefined);
const NO_CONTACTS: readonly Contact[] = [];
/** What listens to messages changing, by the contact's id (`onMessagesChanged`). */
const messageListeners = new Set<(contactIds: readonly number[]) => void>();
let watching = false;

function take(next: readonly Contact[]): void {
  contacts.set(keepOrder(contacts.get(), next));
}

/** Follows main's contacts from the first view asking on, for the window's lifetime. */
function watch(): void {
  if (watching) {
    return;
  }
  watching = true;
  // Subscribed first: a list read after a change holds that change already.
  window.tet.contacts.onChanged((change) => {
    take(change.contacts);
    if (change.messages.length > 0) {
      messageListeners.forEach((listener) => listener(change.messages));
    }
  });
  // The setting first, so no contact is drawn by the other name before.
  void window.tet.settings
    .get()
    .then((settings) => {
      shownBy.set(settings.contacts.shownBy);
      return window.tet.contacts.list();
    })
    .then(take);
}

export function useContacts(): readonly Contact[] {
  return useListedContacts() ?? NO_CONTACTS;
}

/** The same, undefined until main first answered: for the rows that unfold only once some were there
 *  before them (`useTrackedRows`). */
export function useListedContacts(): readonly Contact[] | undefined {
  useEffect(watch, []);
  return useStore(contacts);
}

/** The contact with the id, as last read; undefined for one main does not know. */
export function contactOf(list: readonly Contact[], id: number): Contact | undefined {
  return list.find((contact) => contact.id === id);
}

/** What contacts are shown by, as the Contacts section's header switches it: the setting
 *  `contacts.shownBy`, read with the contacts (`watch`). */
const shownBy = createStore<ContactShownBy>("name");

export function useShownBy(): ContactShownBy {
  return useStore(shownBy);
}

/** Read once: for a question asked now. */
export function currentShownBy(): ContactShownBy {
  return shownBy.get();
}

export function setShownBy(next: ContactShownBy): void {
  shownBy.set(next);
  window.tet.settings
    .patch({ contacts: { shownBy: next } })
    .catch((error: unknown) => notify("error", `Could not save what contacts are shown by: ${errorMessage(error)}`));
}

/** A contact's tab's name: the one it is shown by as last read, "Contact" until the contacts are read.
 *  Read once, not followed: a view that shows it calls `useContacts` and `useShownBy` to draw it again. */
export function contactLabel(contactId: number): string {
  const contact = contactOf(contacts.get() ?? NO_CONTACTS, contactId);
  return contact ? shownName(contact, shownBy.get()) : "Contact";
}

/** Calls `listener` with the contacts whose messages changed; returns the stop. */
export function onMessagesChanged(listener: (contactIds: readonly number[]) => void): () => void {
  watch();
  messageListeners.add(listener);
  return () => messageListeners.delete(listener);
}
