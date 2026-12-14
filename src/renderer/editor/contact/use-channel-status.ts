import { useEffect } from "react";
import type { MailStatus, WhatsAppStatus } from "../../../shared/types/contacts";
import { createStore, useStore } from "../../ui/store";

/**
 * A channel's status as main last said, for every view alike; undefined until main answered. Followed
 * from the first view asking on, for the window's lifetime: the Navigation Bar asks as long as the
 * window stands.
 */
function followedStatus<T>(read: () => Promise<T>, subscribe: (listener: (status: T) => void) => void): () => T | undefined {
  const status = createStore<T | undefined>(undefined);
  let watching = false;
  const watch = (): void => {
    if (watching) {
      return;
    }
    watching = true;
    // Subscribed first: an answer read after a change carries that change already.
    subscribe(status.set);
    void read().then(status.set);
  };
  return function useFollowedStatus(): T | undefined {
    useEffect(watch, []);
    return useStore(status);
  };
}

/** Where linking WhatsApp stands. */
export const useWhatsAppStatus = followedStatus<WhatsAppStatus>(
  () => window.tet.whatsapp.status(),
  (listener) => window.tet.whatsapp.onStatus(listener),
);

/** Where the mail account stands. */
export const useMailStatus = followedStatus<MailStatus>(
  () => window.tet.mail.status(),
  (listener) => window.tet.mail.onStatus(listener),
);
