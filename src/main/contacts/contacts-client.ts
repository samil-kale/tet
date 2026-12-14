import { utilityClient, type UtilityApi, type UtilityOptions } from "../util/utility-client";
import type { ContactsModule } from "./contacts-module";
import type { HostEvent } from "./protocol";

/** The contacts process (contacts-host.ts), telling `options` of its events and its exit. */
export function contactsClient(options: UtilityOptions<HostEvent>) {
  return utilityClient<ContactsModule, HostEvent>("contacts", options);
}

/** The contacts process as a channel reaches it: started, its folder named, on the first call. */
export interface ContactsProcess {
  api(): Promise<UtilityApi<ContactsModule>>;
}
