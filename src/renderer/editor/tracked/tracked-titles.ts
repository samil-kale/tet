import type { TrackedRef } from "../../../shared/types/providers";

/** The titles last known of issues and change requests, by `titleKey`: as their section's list read them,
 *  or as a restored tab had them. */
const titles = new Map<string, string>();

function titleKey(projectId: string, { kind, number }: TrackedRef): string {
  return `${projectId}|${kind}|${number}`;
}

export function keepTitle(projectId: string, tracked: TrackedRef, title: string): void {
  titles.set(titleKey(projectId, tracked), title);
}

/** What a tab is named until it has read its issue or change request; undefined for one not known yet. */
export function knownTitle(projectId: string, tracked: TrackedRef): string | undefined {
  return titles.get(titleKey(projectId, tracked));
}
