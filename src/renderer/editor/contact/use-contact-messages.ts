import { useCallback, useEffect, useRef, useState } from "react";
import type { Channel, ContactMessage } from "../../../shared/types/contacts";
import { onMessagesChanged } from "./use-contacts";

/** How many messages a read brings: the newest at first, older ones as the timeline scrolls up. */
const PAGE = 100;

/** A contact's messages as its tab shows them, and how it asks for more. */
export interface ContactMessagesState {
  messages: readonly ContactMessage[];
  /** Older ones are kept than those read. */
  more: boolean;
  loadOlder: () => void;
}

/**
 * The contact's messages of every channel, or of `channel` alone, oldest first: the newest page at
 * first, read again whole as a channel changes them (`onMessagesChanged`), older pages added in front
 * as asked. A read overtaken by a later one is dropped.
 */
export function useContactMessages(contactId: number, channel?: Channel): ContactMessagesState {
  const [messages, setMessages] = useState<readonly ContactMessage[]>([]);
  const [more, setMore] = useState(false);
  const shown = useRef<readonly ContactMessage[]>([]);
  const seq = useRef(0);
  const loadingOlder = useRef(false);

  const readNewest = useCallback(
    (count: number): void => {
      const own = ++seq.current;
      void window.tet.contacts.messages(contactId, undefined, count, channel).then((page) => {
        if (own === seq.current) {
          shown.current = page.messages;
          setMessages(page.messages);
          setMore(page.more);
        }
      });
    },
    [contactId, channel],
  );

  useEffect(() => {
    shown.current = [];
    setMessages([]);
    setMore(false);
    readNewest(PAGE);
    return onMessagesChanged((contactIds) => {
      if (contactIds.includes(contactId)) {
        // As many as are shown, so a timeline scrolled back keeps what it showed.
        readNewest(Math.max(PAGE, shown.current.length));
      }
    });
  }, [contactId, readNewest]);

  const loadOlder = useCallback((): void => {
    const oldest = shown.current[0];
    if (!oldest || loadingOlder.current) {
      return;
    }
    loadingOlder.current = true;
    const own = seq.current;
    void window.tet.contacts
      .messages(contactId, { at: oldest.at, id: oldest.id }, PAGE, channel)
      .then((page) => {
        if (own === seq.current) {
          shown.current = [...page.messages, ...shown.current];
          setMessages(shown.current);
          setMore(page.more);
        }
      })
      .finally(() => {
        loadingOlder.current = false;
      });
  }, [contactId, channel]);

  return { messages, more, loadOlder };
}
