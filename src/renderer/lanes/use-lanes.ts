import { useCallback, useState, type RefObject } from "react";
import { LANES, type Lane, type LaneSide } from "../../shared/types/settings";
import { useLatest } from "../ui/use-latest";
import { useStoredChoice, useStoredSize } from "../ui/layout-storage";
import { MIN_AREA_WIDTH } from "../ui/Sash";

/** What a side can show: one of its lanes, or none while it is closed. */
const CHOICES: Record<LaneSide, readonly (Lane | "none")[]> = {
  left: [...LANES.left, "none"],
  right: [...LANES.right, "none"],
};

/** The one lane a side shows, and the ways it opens, closes and swaps. */
interface SideLanes {
  /** The lane shown, or none; the side's first one in place of a hidden one, none where that is hidden too. */
  shownLane: Lane | null;
  width: number;
  setWidth: (size: number) => void;
  /** The lane whose width transitions now (`.lane.sliding`): opening from closed or closing to
   *  closed, never on a swap between two different lanes, which takes neither transition. */
  slidingLanes: ReadonlySet<Lane>;
  stopSliding: (lane: Lane) => void;
  /** Opens that lane from closed, closes it back if it is already shown, or swaps it in for the
   *  one shown — without either's slide. Nothing for a hidden one. */
  toggleLane: (lane: Lane) => void;
}

/** Both sides, each showing a lane of its own, and what reaches a lane on either. */
interface Lanes extends Record<LaneSide, SideLanes> {
  toggleLane: (lane: Lane) => void;
  showChanges: (refKey: string) => void;
}

/** One side's lanes. Which is shown and its width are the window's layout storage, under
 *  `shownKey` and `widthKey`. */
function useSideLanes(side: LaneSide, hiddenLanes: readonly Lane[], shownKey: string, widthKey: string, initial: Lane | "none"): SideLanes {
  const [choice, setChoice] = useStoredChoice(shownKey, CHOICES[side], initial);
  const wanted = choice !== "none" && hiddenLanes.includes(choice) ? LANES[side][0] : choice;
  const shownLane = wanted === "none" || hiddenLanes.includes(wanted) ? null : wanted;
  const [width, setWidth] = useStoredSize(widthKey, 300, MIN_AREA_WIDTH);
  /** Read on a click, so the callbacks stay the same across one. */
  const live = useLatest({ shownLane, hiddenLanes });

  const [slidingLanes, setSlidingLanes] = useState<ReadonlySet<Lane>>(() => new Set());
  const stopSliding = useCallback(
    (lane: Lane) =>
      setSlidingLanes((current) => {
        if (!current.has(lane)) {
          return current;
        }
        const next = new Set(current);
        next.delete(lane);
        return next;
      }),
    [],
  );

  const toggleLane = useCallback(
    (lane: Lane) => {
      const { shownLane: shown, hiddenLanes: hidden } = live.current;
      if (hidden.includes(lane)) {
        return;
      }
      setChoice(shown === lane ? "none" : lane);
      // Opening from closed, or closing the one shown: slide. Swapping to a different lane: no
      // transition.
      if (shown === null || shown === lane) {
        setSlidingLanes((current) => new Set([...current, lane]));
      }
    },
    [live, setChoice],
  );

  return { shownLane, width, setWidth, slidingLanes, stopSliding, toggleLane };
}

/**
 * The lanes on both sides of the tab area. `activeRefKeyRef` is the active repository or worktree,
 * `setActiveRefKey` how a row's git mark makes its own active. `hiddenLanes` are those the active
 * project has nothing for.
 */
export function useLanes(
  hiddenLanes: readonly Lane[],
  activeRefKeyRef: RefObject<string | null>,
  setActiveRefKey: (refKey: string) => void,
): Lanes {
  const left = useSideLanes("left", hiddenLanes, "lanes-shown", "lane-width", "projects");
  const right = useSideLanes("right", hiddenLanes, "right-lanes-shown", "right-lane-width", "none");
  const { toggleLane: toggleLeft } = left;
  const { toggleLane: toggleRight } = right;
  /** Read on a click, so the callback stays the same across one. */
  const gitShown = useLatest(right.shownLane === "git");

  const toggleLane = useCallback(
    (lane: Lane) => (CHOICES.left.includes(lane) ? toggleLeft(lane) : toggleRight(lane)),
    [toggleLeft, toggleRight],
  );

  /** A row's git mark: switches to the repository or worktree and shows git; on the active one, the
   *  Navigation Bar's toggle. */
  const showChanges = useCallback(
    (refKey: string) => {
      setActiveRefKey(refKey);
      if (refKey === activeRefKeyRef.current || !gitShown.current) {
        toggleLane("git");
      }
    },
    [activeRefKeyRef, setActiveRefKey, gitShown, toggleLane],
  );

  return { left, right, toggleLane, showChanges };
}
