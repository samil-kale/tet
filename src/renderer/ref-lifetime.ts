import type { ProjectRef } from "../shared/types/project";

const listeners = new Set<(ref: ProjectRef) => void>();

/**
 * Calls `listener` when a repository or worktree closes for good; anything held by `refKey` must
 * listen here to let go of it. Answers the unsubscribe.
 */
export function onRefClosed(listener: (ref: ProjectRef) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Called by `App` as main announced it (`projects:changed`). */
export function refClosed(ref: ProjectRef): void {
  for (const listener of [...listeners]) {
    listener(ref);
  }
}
