import { serveModule } from "../util/utility-host";
import { whatsappModule } from "./whatsapp-module";
import type { HostEvent } from "./protocol";

// The linked WhatsApp account, in a process of its own (whatsapp-client.ts). Baileys talks to WhatsApp
// over its own WebSocket and fetches media with the global `fetch`, not electron's `net.fetch`: the
// one exception to that rule (AGENTS.md), as it runs without electron.
serveModule((emit) => whatsappModule((event: HostEvent) => emit(event)));
