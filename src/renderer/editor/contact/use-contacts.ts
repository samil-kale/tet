import { useEffect } from "react";
import type { Contact } from "../../../shared/types/contacts";
import { layoutChoice } from "../../ui/layout-storage";
import { createStore, useStore } from "../../ui/store";
import { keepOrder } from "./contact-order";
import { SHOWN_BY, shownName, type ContactShownBy } from "./contact-words";

/** Every contact, in main's order but for those read since (`keepOrder`); undefined until main first answered. */
const contacts = createStore<readonly Contact[] | undefined>(undefined);
const NO_CONTACTS: readonly Contact[] = [];
/** What listens to messages changing, by the contact's id (`onMessagesChanged`). */
const messageListeners = new Set<(contactIds: readonly number[]) => void>();
let watching = false;

/** Takes main's newest list. */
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
  void window.tet.contacts.list().then(take);
}

/** Every contact, for every view alike. */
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

/** What contacts are shown by, as the Contacts section's header switches it: one for the window, in
 *  layout storage. */
const storedShownBy = layoutChoice<ContactShownBy>("contacts-shown-by", SHOWN_BY, "name");
const shownBy = createStore<ContactShownBy>(storedShownBy.get());

/** What contacts are shown by, for a view to draw them again on the switch. */
export function useShownBy(): ContactShownBy {
  return useStore(shownBy);
}

/** The same, read once: for a question asked now. */
export function currentShownBy(): ContactShownBy {
  return shownBy.get();
}

export function setShownBy(next: ContactShownBy): void {
  storedShownBy.set(next);
  shownBy.set(next);
}

/** What a contact's tab is called: the name it is shown by as last read, "Contact" until the contacts
 *  are read. Read once, not followed: a view that shows it calls `useContacts` and `useShownBy` to draw
 *  it again. */
export function contactLabel(contactId: number): string {
  const contact = contactOf(contacts.get() ?? NO_CONTACTS, contactId);
  return contact ? shownName(contact, shownBy.get()) : "Contact";
}

/** Calls `listener` with the contacts whose messages changed, until the answer is called. */
export function onMessagesChanged(listener: (contactIds: readonly number[]) => void): () => void {
  watch();
  messageListeners.add(listener);
  return () => messageListeners.delete(listener);
}
