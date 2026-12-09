import { useCallback, useEffect, useRef, useState } from "react";
import type { ChatMessage } from "../../../shared/types/chats";
import { onChatChanged } from "./use-contacts";

/** How many messages a read brings: the newest at first, older ones as the chat scrolls up. */
const PAGE = 100;

/** A chat's messages as its tab shows them, and how it asks for more. */
export interface ChatMessagesState {
  messages: readonly ChatMessage[];
  /** Older ones are kept than those read. */
  more: boolean;
  loadOlder: () => void;
}

/**
 * The contact's messages, oldest first: the newest page at first, read again whole as WhatsApp
 * changes the chat (`onChatChanged`), older pages added in front as asked. A read overtaken by a
 * later one is dropped.
 */
export function useChatMessages(contactId: number): ChatMessagesState {
  const [messages, setMessages] = useState<readonly ChatMessage[]>([]);
  const [more, setMore] = useState(false);
  const shown = useRef<readonly ChatMessage[]>([]);
  const seq = useRef(0);
  const loadingOlder = useRef(false);

  const readNewest = useCallback(
    (count: number): void => {
      const own = ++seq.current;
      void window.tet.whatsapp.messages(contactId, undefined, count).then((page) => {
        if (own === seq.current) {
          shown.current = page.messages;
          setMessages(page.messages);
          setMore(page.more);
        }
      });
    },
    [contactId],
  );

  useEffect(() => {
    shown.current = [];
    setMessages([]);
    setMore(false);
    readNewest(PAGE);
    return onChatChanged((contactIds) => {
      if (contactIds.includes(contactId)) {
        // As many as are shown, so a chat scrolled back keeps what it showed.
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
    void window.tet.whatsapp
      .messages(contactId, oldest.at, PAGE)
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
  }, [contactId]);

  return { messages, more, loadOlder };
}
