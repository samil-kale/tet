import { serveModule } from "../util/utility-host";
import { contactsModule } from "./contacts-module";
import type { HostEvent } from "./protocol";

// The contacts and their channels, in a process of their own (contacts-client.ts). Baileys opens its own
// WebSocket to WhatsApp and fetches media with the global `fetch`, and ImapFlow and nodemailer open TLS
// sockets of their own, not through electron's `net.fetch`: the one exception to that rule (AGENTS.md),
// as this runs without electron.
serveModule((emit) => contactsModule((event: HostEvent) => emit(event)));
