import { useEffect } from "react";
import type { MailStatus } from "../../../shared/types/contacts";
import { createStore, useStore } from "../../ui/store";

/** Where the mail account stands, as main last said; undefined until it answered. */
const status = createStore<MailStatus | undefined>(undefined);
let watching = false;

/** Follows main's status from the first view asking on, for the window's lifetime, as
 *  `useWhatsAppStatus` does. */
function watch(): void {
  if (watching) {
    return;
  }
  watching = true;
  // Subscribed first: an answer read after a change carries that change already.
  window.tet.mail.onStatus(status.set);
  void window.tet.mail.status().then(status.set);
}

/** Where the mail account stands, for every view alike; undefined until main answered. */
export function useMailStatus(): MailStatus | undefined {
  useEffect(watch, []);
  return useStore(status);
}
