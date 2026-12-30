import {
  holdsSeen,
  isChangeRequestUnread,
  isUnread,
  withSeen,
  type ChangeRequestRow,
  type TrackedKind,
  type TrackedRef,
  type TrackedRow,
  type TrackedSeen,
} from "../../../shared/types/providers";
import type { ContextMenuAction } from "../../ui/ContextMenu";
import { notify } from "../../ui/Notices";
import { createStore, useStore } from "../../ui/store";

/** What the tabs showed of each project's issues and change requests, by kind and project: what the
 *  file held when the list was read, then what `keepSeen` and `keepAllSeen` kept. */
const seenByProject = createStore<Record<string, TrackedSeen>>({});

function keyOf(kind: TrackedKind, projectId: string): string {
  return `${kind}\u0000${projectId}`;
}

/** The project's list came with what the file holds. */
export function setSeen(kind: TrackedKind, projectId: string, seen: TrackedSeen): void {
  seenByProject.set({ ...seenByProject.get(), [keyOf(kind, projectId)]: seen });
}

/** A tab shows one as last changed at `updatedAt`, its checks `failed` or not: kept, so that its
 *  section stops marking it. What is already kept is not sent again. */
export function keepSeen(projectId: string, tracked: TrackedRef, updatedAt: string, failed = false): void {
  const seen = seenByProject.get()[keyOf(tracked.kind, projectId)];
  if (seen && holdsSeen(seen, tracked.number, updatedAt, failed)) {
    return;
  }
  // A restored tab can mark an item before its list supplies the project's read history.
  const current = seen ?? { since: new Date().toISOString(), shown: {}, failed: [] };
  setSeen(tracked.kind, projectId, withSeen(current, tracked.number, updatedAt, failed));
  void window.tet.tracked.markSeen(projectId, tracked, updatedAt, failed);
}

/** Counts it as unread again: kept as shown just before its `updatedAt`, so that `isUnread` holds
 *  until its tab shows it. */
export function keepUnread(projectId: string, tracked: TrackedRef, updatedAt: string): void {
  keepSeen(projectId, tracked, new Date(Date.parse(updatedAt) - 1).toISOString());
}

/** Counts every one of the kind as read from now on; a notice when that cannot be kept. */
export async function keepAllSeen(kind: TrackedKind, projectId: string): Promise<void> {
  const result = await window.tet.tracked.markAllSeen(projectId, kind);
  if (result.ok) {
    setSeen(kind, projectId, result.seen);
  } else {
    notify("error", result.error);
  }
}

export function isRequestRow(row: TrackedRow): row is ChangeRequestRow {
  return "draft" in row;
}

/** A row menu's entry turning what `isUnread` and `isChangeRequestUnread` say of it. */
export function trackedReadAction(projectId: string, row: TrackedRow): ContextMenuAction {
  const request = isRequestRow(row) ? row : undefined;
  const tracked: TrackedRef = { kind: request ? "change-request" : "issue", number: row.number };
  const seen = seenByProject.get()[keyOf(tracked.kind, projectId)];
  return (request ? isChangeRequestUnread(request, seen) : isUnread(row, seen))
    ? { label: "Mark as Read", run: () => keepSeen(projectId, tracked, row.updatedAt, request?.checks === "failed") }
    : { label: "Mark as Unread", run: () => keepUnread(projectId, tracked, row.updatedAt) };
}

/** Undefined until the project's list of the kind was read or one of it was marked. */
export function useSeen(kind: TrackedKind, projectId: string): TrackedSeen | undefined {
  return useStore(seenByProject)[keyOf(kind, projectId)];
}
