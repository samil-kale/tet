import * as fs from "node:fs";
import * as path from "node:path";
import type { ProjectRef } from "../../shared/types/project";
import { isRecord, logFailure, readJson, writeJson } from "../util/json-file";
import { archiveFile, entryKeyOf } from "./project-dirs";

/** Session ids per repository or worktree, anything else in the file dropped. */
function read(dataRoot: string, projectId: string): Record<string, string[]> {
  const parsed = readJson(archiveFile(dataRoot, projectId));
  const stored: Record<string, string[]> = {};
  if (isRecord(parsed)) {
    for (const [key, ids] of Object.entries(parsed)) {
      if (Array.isArray(ids)) {
        stored[key] = ids.filter((id): id is string => typeof id === "string");
      }
    }
  }
  return stored;
}

/** Drops empty entries, and removes the file once none is left. Throws when it cannot. */
function write(dataRoot: string, projectId: string, stored: Record<string, string[]>): void {
  const file = archiveFile(dataRoot, projectId);
  const kept = Object.fromEntries(Object.entries(stored).filter(([, ids]) => ids.length > 0));
  if (Object.keys(kept).length === 0) {
    fs.rmSync(file, { force: true });
    return;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeJson(file, kept);
}

/** The archived sessions of the repository or worktree, in the Archive lane's order (newest
 *  archived, or dragged, first). One no agent lists stays: it may lie in another home of its agent. */
export function archivedIds(dataRoot: string, ref: ProjectRef): string[] {
  return read(dataRoot, ref.projectId)[entryKeyOf(ref)] ?? [];
}

/** Archives one session, placed on top, or releases it. Throws when the file cannot be written,
 *  nothing changed. */
export function setArchived(dataRoot: string, ref: ProjectRef, sessionId: string, archived: boolean): void {
  const stored = read(dataRoot, ref.projectId);
  const key = entryKeyOf(ref);
  const ids = stored[key] ?? [];
  if (archived === ids.includes(sessionId)) {
    return;
  }
  const next = archived ? [sessionId, ...ids] : ids.filter((id) => id !== sessionId);
  write(dataRoot, ref.projectId, { ...stored, [key]: next });
}

/** A drag in the Archive lane: `order` becomes the stored order, without ids no longer archived,
 *  the ones the lane does not show behind it. Throws when the file cannot be written, nothing
 *  changed. */
export function setArchivedOrder(dataRoot: string, ref: ProjectRef, order: string[]): void {
  const stored = read(dataRoot, ref.projectId);
  const key = entryKeyOf(ref);
  const current = stored[key] ?? [];
  const next = [...order.filter((id) => current.includes(id)), ...current.filter((id) => !order.includes(id))];
  write(dataRoot, ref.projectId, { ...stored, [key]: next });
}

/** A deleted worktree's entries. Left behind they are only unused, so a failure is logged. */
export function forgetArchived(dataRoot: string, ref: ProjectRef): void {
  logFailure("forget the archived sessions of a worktree", () => {
    const stored = read(dataRoot, ref.projectId);
    if (entryKeyOf(ref) in stored) {
      write(dataRoot, ref.projectId, { ...stored, [entryKeyOf(ref)]: [] });
    }
  });
}
