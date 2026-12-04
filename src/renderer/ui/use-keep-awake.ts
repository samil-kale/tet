import { useEffect, useState } from "react";

/** `GeneralSettings.keepAwake` as last written, wherever from; undefined until read. */
export function useKeepAwake(): boolean | undefined {
  const [on, setOn] = useState<boolean>();
  useEffect(() => {
    let cancelled = false;
    const unsubscribe = window.tet.settings.onKeepAwake(setOn);
    // A switch that arrived meanwhile is newer than what was read.
    void window.tet.settings.get().then(({ general }) => {
      if (!cancelled) {
        setOn((current) => current ?? general.keepAwake);
      }
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);
  return on;
}
