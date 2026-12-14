import { useEffect } from "react";
import type { WhatsAppStatus } from "../../../shared/types/contacts";
import { createStore, useStore } from "../../ui/store";

/** Where linking WhatsApp stands, as main last said; undefined until it answered. */
const status = createStore<WhatsAppStatus | undefined>(undefined);
let watching = false;

/** Follows main's status from the first view asking on, for the window's lifetime: the Navigation Bar
 *  asks as long as the window stands. */
function watch(): void {
  if (watching) {
    return;
  }
  watching = true;
  // Subscribed first: an answer read after a change carries that change already.
  window.tet.whatsapp.onStatus(status.set);
  void window.tet.whatsapp.status().then(status.set);
}

/** Where linking WhatsApp stands, for every view alike; undefined until main answered. */
export function useWhatsAppStatus(): WhatsAppStatus | undefined {
  useEffect(watch, []);
  return useStore(status);
}
