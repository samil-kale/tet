import { utilityClient, type UtilityOptions } from "../util/utility-client";
import type { HostEvent } from "./protocol";
import type { WhatsAppModule } from "./whatsapp-module";

/** The WhatsApp process (whatsapp-host.ts), telling `options` of its events and its exit. */
export function whatsappClient(options: UtilityOptions<HostEvent>) {
  return utilityClient<WhatsAppModule, HostEvent>("whatsapp", options);
}
