import * as fs from "node:fs";
import { shell } from "electron";
import { attempt, errorMessage } from "../../shared/errors";
import type { ActionResult } from "../../shared/types/action";
import type { AgentId } from "../../shared/types/agents";
import type { ProjectRef } from "../../shared/types/project";
import { sendChatToAgent, updateChatContact, type ChatDeps } from "../chats";
import { logError } from "../util/error-log";
import { isExecutableFile } from "../util/shell-open";
import { handle, on } from "./channels";
import type { IpcDeps } from "./deps";

/** The linked WhatsApp account and its chats (whatsapp/whatsapp.ts), and what chats.ts does of them. */
export function registerWhatsAppIpc({
  whatsapp,
  settings,
  store,
  tabManagers,
}: Pick<IpcDeps, "whatsapp" | "settings" | "store" | "tabManagers">): void {
  const chats: ChatDeps = { settings, store, tabManagers, whatsapp };
  handle("whatsapp:status", () => whatsapp.status());
  handle("whatsapp:link", () => whatsapp.link());
  on("whatsapp:cancel-link", () => void whatsapp.cancelLink());
  handle("whatsapp:unlink", () => whatsapp.unlink());
  handle("whatsapp:contacts", () => whatsapp.contacts());
  handle("whatsapp:messages", (_event, contactId: number, before: number | undefined, limit: number) =>
    whatsapp.messages(contactId, before, limit),
  );
  handle("whatsapp:update-contact", (_event, contactId, change) => attempt(() => updateChatContact(chats, contactId, change)));
  handle("whatsapp:send-to-agent", (_event, ref: ProjectRef, contactId: number, messageId: string, agentId: AgentId) =>
    sendChatToAgent(chats, ref, contactId, messageId, agentId),
  );
  on("whatsapp:mark-read", (_event, contactId: number, at: number) => {
    whatsapp.markRead(contactId, at).catch((error: unknown) => logError("could not mark a chat read", error));
  });
  handle("whatsapp:media", (_event, contactId: number, messageId: string) => whatsapp.media(contactId, messageId));
  /** A contact's file is opened like any other the OS would run: shown in its folder instead. */
  handle("whatsapp:open-media", async (_event, contactId: number, messageId: string): Promise<ActionResult> => {
    try {
      const media = await whatsapp.fetchMedia(contactId, messageId);
      const stat = await fs.promises.stat(media.path);
      if (isExecutableFile(media.path, stat.mode)) {
        shell.showItemInFolder(media.path);
        return { ok: true };
      }
      const error = await shell.openPath(media.path);
      return error ? { ok: false, error } : { ok: true };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  });
}
