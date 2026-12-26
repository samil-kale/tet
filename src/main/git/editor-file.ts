import * as fs from "node:fs";
import { errorMessage } from "../../shared/errors";
import { MISSING_MTIME_MS } from "../../shared/types/files";
import type { FileContent, FileWriteResult, HeadBlob } from "../../shared/types/files";
import type { FileChange } from "../../shared/types/git";
import { openInside } from "../util/path-inside";
import { OUTSIDE_REPOSITORY, resolveInside } from "./explorer";
import { MAX_EDIT_BYTES } from "./explorer-read";
import { git } from "./git-client";
import { isImage, toDataUrl } from "./image-type";
import { odfText } from "./odf-text";

/** The editor tab's file, read and saved in the repository or worktree at `root`. */

/** A diff side the revision lacks: it diffs as all new, or all removed. */
export const MISSING_BLOB: HeadBlob = { content: "", binary: false, missing: true };

/** A file for the editor tab: the working tree's text, plus HEAD's (the diff's original side)
 *  only where git reports a change — an unchanged file is its own original, a plain editor. A
 *  deleted, binary or too-large file is read-only (`isReadOnly` in editor-views.ts). */
export async function readFile(root: string, filePath: string, change: FileChange | undefined): Promise<FileContent> {
  const base = { path: filePath, content: "", mtimeMs: 0, binary: false, tooLarge: false };
  const absolute = resolveInside(root, filePath);
  if (!absolute) {
    return { ...base, error: OUTSIDE_REPOSITORY.error };
  }
  try {
    const stat = await fs.promises.stat(absolute).catch(() => null);
    if (!stat) {
      // Missing: a file git reports deleted shows as all removed, anything else is an error.
      return change?.status === "deleted"
        ? { ...base, deleted: true, head: await headBlob(root, filePath, change) }
        : { ...base, error: "Not a file", notFound: true };
    }
    if (!stat.isFile()) {
      return { ...base, error: "Not a file" };
    }
    if (stat.size > MAX_EDIT_BYTES) {
      return { ...base, mtimeMs: stat.mtimeMs, tooLarge: true };
    }
    // Only a file inside, links resolved: a sandboxed agent writes into this folder, and a link it
    // leaves would show, and save into, any file of this machine.
    const handle = await openInside(root, absolute, "r");
    let buffer: Buffer;
    try {
      buffer = await handle.readFile();
    } finally {
      await handle.close();
    }
    const extracted = odfText(filePath, buffer, MAX_EDIT_BYTES);
    const binary = extracted === undefined && buffer.includes(0);
    const image = isImage(filePath) ? toDataUrl(filePath, buffer) : undefined;
    return {
      ...base,
      mtimeMs: stat.mtimeMs,
      binary,
      image,
      extracted: extracted !== undefined || undefined,
      content: extracted ?? (binary ? "" : buffer.toString("utf8")),
      // A non-image binary has nothing to compare; don't spend a git process on it.
      head: binary && !image ? undefined : await headBlob(root, filePath, change),
    };
  } catch (error) {
    return { ...base, error: errorMessage(error) };
  }
}

/** The diff editor's original side for a changed file. Untracked costs no git process. A dead git
 *  process leaves the side out rather than failing the open — the file just carries no marks. */
function headBlob(root: string, filePath: string, change: FileChange | undefined): Promise<HeadBlob | undefined> {
  if (!change) {
    return Promise.resolve(undefined);
  }
  if (change.status === "untracked") {
    return Promise.resolve(MISSING_BLOB);
  }
  return git.readBlobAt(root, "HEAD", filePath, { origPath: change.origPath, maxBytes: MAX_EDIT_BYTES }).catch(() => undefined);
}

/** Refuses when the mtime changed since the read, so a save never silently overwrites another
 *  edit. Written in place: the user's source file, not one other processes read, and in place
 *  keeps mode and links. One deleted meanwhile is refused the same way, and made anew only when
 *  expected missing (`MISSING_MTIME_MS`) — never over one that came back. */
export async function writeFile(root: string, filePath: string, content: string, expectedMtimeMs: number): Promise<FileWriteResult> {
  const absolute = resolveInside(root, filePath);
  if (!absolute) {
    return OUTSIDE_REPOSITORY;
  }
  const changed = "The file changed on disk since it was opened";
  const missing = expectedMtimeMs === MISSING_MTIME_MS;
  try {
    // Inside only, as readFile reads.
    const handle = await openInside(root, absolute, missing ? "wx" : "r+").catch(async (error: unknown) => {
      const code = (error as NodeJS.ErrnoException).code;
      if (!missing && code === "ENOENT") {
        return { ok: false as const, error: "The file was deleted on disk since it was opened", diskMtimeMs: MISSING_MTIME_MS };
      }
      if (missing && code === "EEXIST") {
        return { ok: false as const, error: changed, diskMtimeMs: (await fs.promises.stat(absolute)).mtimeMs };
      }
      throw error;
    });
    if ("ok" in handle) {
      return handle;
    }
    try {
      if (!missing) {
        const before = await handle.stat();
        if (before.mtimeMs !== expectedMtimeMs) {
          return { ok: false, error: changed, diskMtimeMs: before.mtimeMs };
        }
        await handle.truncate(0);
      }
      await handle.writeFile(content, "utf8");
      const after = await handle.stat();
      return { ok: true, mtimeMs: after.mtimeMs };
    } finally {
      await handle.close();
    }
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}
