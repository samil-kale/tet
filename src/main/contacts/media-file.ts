import * as fs from "node:fs";
import * as path from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { MailAttachment } from "../../shared/types/contacts";

/** The type of media whose sender named none. */
export const UNKNOWN_TYPE = "application/octet-stream";

/** A file name's extension by a media type, where the sender gave no file name. */
const EXTENSIONS: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "video/mp4": ".mp4",
  "video/3gpp": ".3gp",
  "audio/ogg": ".ogg",
  "audio/mpeg": ".mp3",
  "audio/mp4": ".m4a",
  "audio/aac": ".aac",
  "application/pdf": ".pdf",
  "text/plain": ".txt",
};

/** Where a message's media or attachment is kept once fetched, in its address's folder: its id
 *  (letters and digits kept, the rest made `_`) and the extension its file name or type names. */
export function mediaFileName(id: string, mimetype: string | undefined, fileName: string | undefined): string {
  const fromName = fileName ? path.extname(fileName) : "";
  const extension = /^\.[A-Za-z0-9]{1,8}$/.test(fromName) ? fromName : (EXTENSIONS[(mimetype ?? "").split(";")[0].trim()] ?? ".bin");
  return `${id.replace(/[^A-Za-z0-9_-]/g, "_")}${extension}`;
}

/** A file name as the system takes it: no separator, nothing it refuses, and no dot or space at its end,
 *  so a sender's ".." never names the folder above. */
export function safeFileName(name: string): string {
  // eslint-disable-next-line no-control-regex
  const taken = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_");
  return taken.trimStart().replace(/[. ]+$/, "") || "attachment";
}

/** Where an attachment is kept in `dir`, its message's folder: under its own name, each part in a folder of
 *  its own. */
export function attachmentFile(dir: string, { part, fileName }: MailAttachment): string {
  return path.join(dir, safeFileName(part), safeFileName(fileName ?? `attachment-${part}`));
}

/** Media fetched, written beside its file first and renamed into place, readable by the user alone. */
export async function writeMedia(file: string, content: Buffer | Readable): Promise<void> {
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  const partial = `${file}.part`;
  if (Buffer.isBuffer(content)) {
    await fs.promises.writeFile(partial, content, { mode: 0o600 });
  } else {
    await pipeline(content, fs.createWriteStream(partial, { mode: 0o600 }));
  }
  await fs.promises.rename(partial, file);
}
