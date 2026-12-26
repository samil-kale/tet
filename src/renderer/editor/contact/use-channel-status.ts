import { useEffect } from "react";
import type { MailStatus, WhatsAppStatus } from "../../../shared/types/contacts";
import { createStore, useStore } from "../../ui/store";

/**
 * A channel's status as main last said; undefined until main answered. Followed from the first view
 * asking on, for the window's lifetime, as the Navigation Bar asks that long.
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

export const useWhatsAppStatus = followedStatus<WhatsAppStatus>(
  () => window.tet.whatsapp.status(),
  (listener) => window.tet.whatsapp.onStatus(listener),
);

export const useMailStatus = followedStatus<MailStatus>(
  () => window.tet.mail.status(),
  (listener) => window.tet.mail.onStatus(listener),
);
