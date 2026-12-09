import { useEffect } from "react";
import { contactName, type ChatContact } from "../../../shared/types/chats";
import { createStore, useStore } from "../../ui/store";

/** Every WhatsApp contact, newest chat first, as main last said. */
const contacts = createStore<readonly ChatContact[]>([]);
/** What listens to messages changing, by the contact's id (`onChatChanged`). */
const chatListeners = new Set<(contactIds: readonly number[]) => void>();
let watching = false;

/** Follows main's contacts from the first view asking on, for the window's lifetime. */
function watch(): void {
  if (watching) {
    return;
  }
  watching = true;
  // Subscribed first: a list read after a change holds that change already.
  window.tet.whatsapp.onChanged((change) => {
    contacts.set(change.contacts);
    if (change.chats.length > 0) {
      chatListeners.forEach((listener) => listener(change.chats));
    }
  });
  void window.tet.whatsapp.contacts().then(contacts.set);
}

/** Every contact, for every view alike. */
export function useContacts(): readonly ChatContact[] {
  useEffect(watch, []);
  return useStore(contacts);
}

/** The contact with the id, as last read; undefined for one main does not know. */
export function contactOf(list: readonly ChatContact[], id: number): ChatContact | undefined {
  return list.find((contact) => contact.id === id);
}

/** What a chat's tab is called: its contact's name as last read, "Chat" until the contacts are read.
 *  Read once, not followed: a view that shows it calls `useContacts` to draw it again. */
export function chatLabel(contactId: number): string {
  const contact = contactOf(contacts.get(), contactId);
  return contact ? contactName(contact) : "Chat";
}

/** Calls `listener` with the contacts whose messages changed, until the answer is called. */
export function onChatChanged(listener: (contactIds: readonly number[]) => void): () => void {
  watch();
  chatListeners.add(listener);
  return () => chatListeners.delete(listener);
}
