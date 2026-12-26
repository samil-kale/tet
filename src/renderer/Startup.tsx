import { useCallback, useEffect, useState } from "react";
import { errorMessage } from "../shared/errors";
import type { Requirements } from "../shared/types/agents";
import { App } from "./App";
import { RequirementsDialog } from "./dialogs/RequirementsDialog";
import { rememberedActive } from "./lanes/projects/active-ref";
import { StartupMascot } from "./StartupMascot";
import { useBusy } from "./ui/use-busy";
import { useWindowDrawn } from "./ui/use-window-drawn";

/**
 * The app, once its requirements are met. Main opens the stored projects only after the check
 * passes, so a failing machine gets the dialog alone: nothing watched, spawned, or mounted. The
 * mascot covers the window until the dialog or the workspace stands.
 */
export function Startup() {
  const [requirements, setRequirements] = useState<Requirements | null>(null);
  /** Why the last check failed (opening the stored projects threw): "Check Again" runs it anew. */
  const [failure, setFailure] = useState<string | undefined>();
  /** The app's lists are in: before that its workspace is half built. */
  const [loaded, setLoaded] = useState(false);
  const { busy, run } = useBusy(true);

  const check = useCallback(
    () =>
      run(async () => {
        try {
          setRequirements(await window.tet.startup.check(rememberedActive()));
          setFailure(undefined);
        } catch (error) {
          setFailure(errorMessage(error));
        }
      }),
    [run],
  );

  useEffect(() => {
    void check();
  }, [check]);

  const ready = failure !== undefined || (requirements !== null && (!requirements.met || loaded));
  // The mascot stands from the first commit on.
  useWindowDrawn(true);

  const onLoaded = useCallback(() => setLoaded(true), []);

  const renderContent = () => {
    if (failure !== undefined) {
      return (
        <div className="app">
          <RequirementsDialog failure={failure} busy={busy} onRecheck={() => void check()} />
        </div>
      );
    }
    if (!requirements) {
      return null;
    }
    return requirements.met ? (
      <App worktreesSupported={requirements.worktrees} onLoaded={onLoaded} />
    ) : (
      // In `.app` for its shared sizes (styles.css); the overlay is fixed, so the box adds no layout.
      <div className="app">
        <RequirementsDialog requirements={requirements} busy={busy} onRecheck={() => void check()} />
      </div>
    );
  };

  return (
    <>
      {renderContent()}
      <StartupMascot loading={!ready} />
    </>
  );
}
