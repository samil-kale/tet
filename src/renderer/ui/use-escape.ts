import { useEffect } from "react";
import { useLatest } from "./use-latest";

/** Who closes on Escape, the last to open last: dialogs and menus (`ContextMenu`) can stand over
 *  one another, and one keystroke must close only the top one. */
const closers: { current: () => void }[] = [];

function onCapture(event: KeyboardEvent): void {
  const top = closers.at(-1);
  if (event.key === "Escape" && top) {
    event.preventDefault();
    event.stopPropagation();
    top.current();
  }
}

/** Puts `close` on top of the Escape stack until the returned release. */
export function holdEscape(close: { current: () => void }): () => void {
  if (closers.length === 0) {
    document.addEventListener("keydown", onCapture, true);
  }
  closers.push(close);
  return () => {
    closers.splice(closers.indexOf(close), 1);
    if (closers.length === 0) {
      document.removeEventListener("keydown", onCapture, true);
    }
  };
}

/**
 * Closes what is over the window on Escape, only the last one opened. Caught in the capture phase
 * and swallowed, so it never reaches the terminal that had focus.
 */
export function useEscape(onClose: () => void): void {
  // Dialogs pass inline arrows and re-render on every keystroke.
  const close = useLatest(onClose);
  useEffect(() => holdEscape(close), [close]);
}
