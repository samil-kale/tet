import { useEffect } from "react";
import { errorMessage } from "../../shared/errors";
import { notify } from "../ui/Notices";
import { createStore, useStore } from "../ui/store";

/** The setting `general.keepAwake`, as main last said; its default until main answered. */
const keepAwake = createStore(true);
let watching = false;

/** Followed for the window's lifetime: tet-ctl changes it too. */
function watch(): void {
  if (watching) {
    return;
  }
  watching = true;
  // Subscribed first: an answer read after a change carries that change already.
  window.tet.settings.onKeepAwake(keepAwake.set);
  void window.tet.settings.get().then((settings) => keepAwake.set(settings.general.keepAwake));
}

export function useKeepAwake(): boolean {
  useEffect(watch, []);
  return useStore(keepAwake);
}

/** Shown once main has stored it (`onKeepAwake`). */
export function toggleKeepAwake(): void {
  window.tet.settings
    .patch({ general: { keepAwake: !keepAwake.get() } })
    .catch((error: unknown) => notify("error", `Could not save whether the computer is kept awake: ${errorMessage(error)}`));
}
