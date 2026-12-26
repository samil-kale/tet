import { useCallback, useEffect, useRef, useState } from "react";
import type { FileSearchQuery, FileSearchResult } from "../../../shared/types/files";
import type { ResolvedRef } from "../../resolved-ref";

/** Typing runs the search, as VS Code's does, only once it stops. */
const SEARCH_DELAY_MS = 300;

/**
 * The Search section's matches. Held by the files lane, which shows them and the search running;
 * the field lives in the section and asks for a query here, or for null where it is empty.
 *
 * Held with its repository or worktree: one files lane serves all, and a switch must not show the
 * previous one's matches. Answers are counted, not flagged: the next search may be asked for while
 * one runs, and only the newest may be shown.
 */
export function useFileSearch(resolved: ResolvedRef): {
  searchResult: FileSearchResult | undefined;
  searching: boolean;
  search: (query: FileSearchQuery | null) => void;
} {
  const [held, setHeld] = useState<{ refKey: string; result: FileSearchResult } | undefined>(undefined);
  const [searching, setSearching] = useState(false);
  const asked = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const search = useCallback(
    (query: FileSearchQuery | null) => {
      clearTimeout(timer.current);
      const seq = ++asked.current;
      if (!query) {
        setHeld(undefined);
        setSearching(false);
        return;
      }
      timer.current = setTimeout(() => {
        // Busy once the search runs, not while the typing is still awaited.
        setSearching(true);
        void window.tet.repository.searchFiles(resolved.ref, query).then((result) => {
          if (asked.current === seq) {
            setHeld({ refKey: resolved.refKey, result });
            setSearching(false);
          }
        });
      }, SEARCH_DELAY_MS);
    },
    [resolved],
  );

  return { searchResult: held?.refKey === resolved.refKey ? held.result : undefined, searching, search };
}
