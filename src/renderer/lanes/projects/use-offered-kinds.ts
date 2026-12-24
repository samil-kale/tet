import { useEffect, useState } from "react";
import type { TrackedKind } from "../../../shared/types/providers";
import { subscribeAccounts } from "../../git/ProviderAccount";

const ALL: Record<TrackedKind, boolean> = { issue: true, "change-request": true };

/** Whether the project has issues and change requests (`tracked.offered`), both until the answer is
 *  there. Asked again as the project becomes active, its remote changes or an account does. */
export function useOfferedKinds(projectId: string | undefined, remoteUrl: string | undefined): Record<TrackedKind, boolean> {
  const [offered, setOffered] = useState<Record<string, Record<TrackedKind, boolean>>>({});
  useEffect(() => {
    if (projectId === undefined) {
      return;
    }
    let current = true;
    const ask = (): void => {
      void window.tet.tracked.offered(projectId).then((kinds) => {
        if (current) {
          setOffered((known) => ({ ...known, [projectId]: kinds }));
        }
      });
    };
    ask();
    const unsubscribe = subscribeAccounts(ask);
    return () => {
      current = false;
      unsubscribe();
    };
  }, [projectId, remoteUrl]);
  return (projectId === undefined ? undefined : offered[projectId]) ?? ALL;
}
