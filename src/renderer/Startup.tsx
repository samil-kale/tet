import { useCallback, useEffect, useState } from "react";
import { errorMessage } from "../shared/errors";
import type { Requirements } from "../shared/types/agents";
import { App } from "./App";
import { RequirementsDialog } from "./dialogs/RequirementsDialog";
import { rememberedActive } from "./lanes/projects/active-ref";
import { useBusy } from "./ui/use-busy";
import { useWindowDrawn } from "./ui/use-window-drawn";

/**
 * The app, once its requirements are met. Main opens the stored projects only after the check
 * passes, so a failing machine gets the dialog alone. `firstCheck`: asked before the first render
 * (main.tsx).
 */
export function Startup({ firstCheck }: { firstCheck: Promise<Requirements> }) {
  const [requirements, setRequirements] = useState<Requirements | null>(null);
  /** Why the last check failed (opening the stored projects threw): "Check Again" runs it anew. */
  const [failure, setFailure] = useState<string | undefined>();
  const { busy, run } = useBusy(true);

  const check = useCallback(
    (asked?: Promise<Requirements>) =>
      run(async () => {
        try {
          setRequirements(await (asked ?? window.tet.startup.check(rememberedActive())));
          setFailure(undefined);
        } catch (error) {
          setFailure(errorMessage(error));
        }
      }),
    [run],
  );

  useEffect(() => {
    void check(firstCheck);
  }, [check, firstCheck]);

  // A met check shows the window from `App`, once its lists are in.
  useWindowDrawn(failure !== undefined || (requirements !== null && !requirements.met));

  if (failure !== undefined) {
    return (
      <div className="app">
        <RequirementsDialog failure={failure} busy={busy} onRecheck={() => void check()} />
      </div>
    );
  }
  // The window's background while the version checks run.
  if (!requirements) {
    return null;
  }
  return requirements.met ? (
    <App worktreesSupported={requirements.worktrees} />
  ) : (
    // In `.app` for its shared sizes (styles.css); the overlay is fixed, so the box adds no layout.
    <div className="app">
      <RequirementsDialog requirements={requirements} busy={busy} onRecheck={() => void check()} />
    </div>
  );
}
