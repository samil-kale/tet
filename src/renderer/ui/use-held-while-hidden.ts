import { useRef } from "react";

/**
 * `value` as a lane last showed it: hidden, it keeps the one it had, so a memoized lane is handed
 * nothing new to render for nobody; never across a switch of repository or worktree (`refKey`),
 * whose keyed views would get another one's.
 */
export function useHeldWhileHidden<T>(value: T, shown: boolean, refKey: string | null): T {
  const held = useRef({ refKey, value });
  if (shown || held.current.refKey !== refKey) {
    held.current = { refKey, value };
  }
  return held.current.value;
}
