import { serveModule } from "../util/utility-host";
import { contactsModule } from "./contacts-module";
import type { HostEvent } from "./protocol";

// The contacts and their channels, in a process of their own (contacts-client.ts). Baileys talks to
// WhatsApp over its own WebSocket and fetches media with the global `fetch`, and ImapFlow and nodemailer
// read the mail account and send from it over TLS sockets of their own, not through electron's
// `net.fetch`: the one exception to that rule (AGENTS.md), as it runs without electron.
serveModule((emit) => contactsModule((event: HostEvent) => emit(event)));
