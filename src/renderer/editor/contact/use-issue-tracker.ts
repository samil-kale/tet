import { useEffect, useState } from "react";

/** Whether the project has a tracker to make issues on (`issues.hasTracker`), read again each time the
 *  view comes on screen, so an account or a remote added meanwhile counts from then on; false until
 *  main answered. */
export function useHasIssueTracker(projectId: string, onScreen: boolean): boolean {
  const [hasTracker, setHasTracker] = useState(false);
  useEffect(() => {
    if (!onScreen) {
      return;
    }
    let current = true;
    void window.tet.issues.hasTracker(projectId).then((answer) => {
      if (current) {
        setHasTracker(answer);
      }
    });
    return () => {
      current = false;
    };
  }, [projectId, onScreen]);
  return hasTracker;
}
