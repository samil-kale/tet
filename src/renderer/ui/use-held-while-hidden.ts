import { useRef } from "react";

/**
 * `value` as a lane last showed it: a hidden lane keeps the one it had, so a memoized lane has
 * nothing new to render; never across a switch of repository or worktree (`refKey`), whose keyed
 * views would get another one's.
 */
export function useHeldWhileHidden<T>(value: T, shown: boolean, refKey: string | null): T {
  const held = useRef({ refKey, value });
  if (shown || held.current.refKey !== refKey) {
    held.current = { refKey, value };
  }
  return held.current.value;
}
