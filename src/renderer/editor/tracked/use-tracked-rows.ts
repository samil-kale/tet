import { useEffect, useState } from "react";
import type { TrackedRow } from "../../../shared/types/providers";

/** How long a row takes to unfold or fold away; the stylesheet's `.tracked-item` transition. */
const ROW_MS = 350;

export interface TrackedRowItem<T = TrackedRow> {
  item: T;
  /** New to the host's list since the one before: it unfolds. */
  entering: boolean;
  /** Gone from the host's list: it folds away where it stood, then goes. */
  leaving: boolean;
}

/** An issue's or change request's row, by its number. */
export function trackedNumber(row: TrackedRow): number {
  return row.number;
}

function settled<T>(items: readonly T[] | undefined): TrackedRowItem<T>[] {
  return (items ?? []).map((item) => ({ item, entering: false, leaving: false }));
}

/**
 * `items` as rows after `previous`, each known by `keyOf`: a row new to the list enters, one gone from
 * it stays leaving after the row it stood behind, one that comes back while leaving unfolds again from
 * where it is.
 */
export function mergeTrackedRows<T>(
  previous: readonly TrackedRowItem<T>[],
  items: readonly T[],
  keyOf: (item: T) => number,
): TrackedRowItem<T>[] {
  const before = new Map(previous.map((row) => [keyOf(row.item), row]));
  const rows = items.map((item): TrackedRowItem<T> => ({ item, entering: before.get(keyOf(item))?.entering ?? true, leaving: false }));
  let at = 0;
  for (const row of previous) {
    const found = rows.findIndex((kept) => keyOf(kept.item) === keyOf(row.item));
    if (found !== -1) {
      at = found + 1;
      continue;
    }
    rows.splice(at, 0, { item: row.item, entering: false, leaving: true });
    at += 1;
  }
  return rows;
}

/**
 * The rows of the Issues section, the change requests section and the Contacts section, each known by
 * `keyOf`: what the host or the contacts added or removed enters or leaves, in `ROW_MS`.
 * The first list and the first under a changed filter come as they are, as they change nothing on
 * the host. Worked out in render, so a row gone never paints without its leaving.
 */
export function useTrackedRows<T>(items: readonly T[] | undefined, filter: object, keyOf: (item: T) => number): TrackedRowItem<T>[] {
  const filterKey = JSON.stringify(filter);
  const [state, setState] = useState(() => ({ items, filterKey, rows: settled(items) }));
  if (state.items !== items) {
    const changed = state.items !== undefined && state.filterKey === filterKey;
    setState({ items, filterKey, rows: changed ? mergeTrackedRows(state.rows, items ?? [], keyOf) : settled(items) });
  }

  const { rows } = state;
  useEffect(() => {
    if (!rows.some((row) => row.entering || row.leaving)) {
      return;
    }
    // Entering ends too: a row the text filter shows again would replay it.
    const timer = setTimeout(
      () =>
        setState((current) => ({
          ...current,
          rows: current.rows.filter((row) => !row.leaving).map((row) => (row.entering ? { ...row, entering: false } : row)),
        })),
      ROW_MS,
    );
    return () => clearTimeout(timer);
  }, [rows]);

  return rows;
}
