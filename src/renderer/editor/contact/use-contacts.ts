import { useEffect } from "react";
import { contactName, type Contact } from "../../../shared/types/contacts";
import { createStore, useStore } from "../../ui/store";

/** Every contact, newest message first, as main last said. */
const contacts = createStore<readonly Contact[]>([]);
/** What listens to messages changing, by the contact's id (`onMessagesChanged`). */
const messageListeners = new Set<(contactIds: readonly number[]) => void>();
let watching = false;

/** Follows main's contacts from the first view asking on, for the window's lifetime. */
function watch(): void {
  if (watching) {
    return;
  }
  watching = true;
  // Subscribed first: a list read after a change holds that change already.
  window.tet.contacts.onChanged((change) => {
    contacts.set(change.contacts);
    if (change.messages.length > 0) {
      messageListeners.forEach((listener) => listener(change.messages));
    }
  });
  void window.tet.contacts.list().then(contacts.set);
}

/** Every contact, for every view alike. */
export function useContacts(): readonly Contact[] {
  useEffect(watch, []);
  return useStore(contacts);
}

/** The contact with the id, as last read; undefined for one main does not know. */
export function contactOf(list: readonly Contact[], id: number): Contact | undefined {
  return list.find((contact) => contact.id === id);
}

/** What a contact's tab is called: its name as last read, "Contact" until the contacts are read. Read
 *  once, not followed: a view that shows it calls `useContacts` to draw it again. */
export function contactLabel(contactId: number): string {
  const contact = contactOf(contacts.get(), contactId);
  return contact ? contactName(contact) : "Contact";
}

/** Calls `listener` with the contacts whose messages changed, until the answer is called. */
export function onMessagesChanged(listener: (contactIds: readonly number[]) => void): () => void {
  watch();
  messageListeners.add(listener);
  return () => messageListeners.delete(listener);
}
