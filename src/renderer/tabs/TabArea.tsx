import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLatest } from "../ui/use-latest";
import type { AgentId, AgentInfo } from "../../shared/types/agents";
import type { ProjectRef } from "../../shared/types/project";
import type { TrackedRef } from "../../shared/types/providers";
import { openTrackedTab, type OpenEditor } from "../editor/editor-tab";
import type { ResolvedRef } from "../resolved-ref";
import { sameList } from "../identity";
import { disposeTerminal } from "./terminal-views";
import { PANE_IDS, inOrder, layoutStorageKey, paneBox, paneOf, snapZoneAt } from "./pane-layout";
import type { FractionBox, PaneId, ProjectLayout, SnapTransition, SnapZone } from "./pane-layout";
import { usePersistedShare } from "../ui/layout-storage";
import { useElementSize } from "../ui/use-element-size";
import { MIN_AREA_HEIGHT, MIN_AREA_WIDTH, Sash } from "../ui/Sash";
import { notify } from "../ui/Notices";
import { Pane, type DragPosition } from "./Pane";
import { keepMoved, paneTabKind, type PaneTab } from "./pane-tab";
import { NO_TABS } from "./layout-state";
import { useTabMenu } from "./use-tab-menu";

/**
 * A sash's position as a *share* of its room (`usePersistedShare`): `pixelsFor` multiplies it
 * by `.panes-grid`'s live measurement, so an undragged sash is an even split at any size. A
 * drag, in `Sash`'s pixels, is turned back into a fraction (`sash` below). Persisted per
 * repository or worktree (`layoutStorageKey`).
 */
function useSashFraction(refKey: string, name: string, initial: number): [number, (fraction: number) => void] {
  return usePersistedShare(layoutStorageKey(refKey, `sash.${name}`), initial);
}

/** `pixels` within the same bounds `Sash` applies to a drag, `min` on either side. */
function clampPixels(pixels: number, min: number, containerSize: number): number {
  return Math.min(Math.max(pixels, min), Math.max(min, containerSize - min));
}

/**
 * A sash's pixels: `fraction` of `containerSize`, clamped — a share set in a wider room can ask
 * for more than a narrower one has. `null` (not measured yet) gives `min`.
 */
function pixelsFor(fraction: number, min: number, containerSize: number | null): number {
  return containerSize === null ? min : clampPixels(Math.round(containerSize * fraction), min, containerSize);
}

/** Every sash's default share, and what "single" resets to. */
const HALF = 1 / 2;

/** The pane a dragged tab is over, and the snap zone under the pointer, if any. */
interface DragTarget {
  paneId: PaneId;
  zone: SnapZone | null;
  transition: SnapTransition | null;
}

/** A fraction box as the inline style of an absolutely positioned child of `.panes-grid`. */
function percentStyle(box: FractionBox): { left: string; top: string; width: string; height: string } {
  const percent = (fraction: number): string => `${fraction * 100}%`;
  return { left: percent(box.left), top: percent(box.top), width: percent(box.width), height: percent(box.height) };
}

interface TabAreaProps {
  resolved: ResolvedRef;
  /** This repository's or worktree's tabs, its editor tabs last. Held by App, since the project list
   *  needs all. */
  tabs: PaneTab[];
  visible: boolean;
  agents: AgentInfo[];
  /** Opens a file or issue in an editor tab, answering the tab. */
  onOpenEditor: (ref: ProjectRef, path: string, how?: OpenEditor) => string;
  layout: ProjectLayout;
  /** By `refKey`, as the layout callbacks below. */
  onActivateTab: (refKey: string, tabId: string, paneId?: PaneId) => void;
  onSnapTab: (refKey: string, tabId: string, transition: SnapTransition) => void;
  onFocusPane: (refKey: string, paneId: PaneId) => void;
  onNewTab: (agentId: AgentId) => void;
  /** Editor tabs are renderer-only, unknown to `tabs.close`. */
  onCloseEditors: (refKey: string, tabIds: string[]) => void;
}

/** One repository's or worktree's tab area: how many panes, how big, which tabs each holds. */
export const TabArea = memo(function TabArea({
  resolved,
  tabs,
  visible,
  agents,
  onOpenEditor,
  layout,
  onActivateTab,
  onSnapTab,
  onFocusPane,
  onNewTab,
  onCloseEditors,
}: TabAreaProps) {
  /**
   * Mirrored in a ref for the drop handler, which reads it synchronously without becoming a new
   * callback on each change.
   */
  const [dragTarget, setDragTargetState] = useState<DragTarget | null>(null);
  const dragTargetRef = useRef<DragTarget | null>(null);
  const knownTabs = useRef<PaneTab[]>([]);

  // Disposed only for a tab gone for good, not one moved to another pane.
  useEffect(() => {
    const previous = knownTabs.current;
    knownTabs.current = tabs;
    const ids = new Set(tabs.map((tab) => tab.tabId));
    for (const tab of previous) {
      // An editor is disposed where its tab closes (use-editor-opening.ts's closeEditors).
      if (!ids.has(tab.tabId) && paneTabKind(tab.tabId) === "terminal") {
        disposeTerminal(resolved.ref, tab.tabId);
      }
    }
  }, [tabs, resolved.ref]);

  // One share per sash, not per preset, so a preset switch moves no sash on screen.
  // Unconditional: hooks cannot follow the preset.
  const [colFraction, setColFraction] = useSashFraction(resolved.refKey, "col", HALF);
  const [leftRowFraction, setLeftRowFraction] = useSashFraction(resolved.refKey, "row-left", HALF);
  const [rightRowFraction, setRightRowFraction] = useSashFraction(resolved.refKey, "row-right", HALF);

  const gridRef = useRef<HTMLDivElement>(null);
  /** `.panes-grid`'s last measured size, what the sash fractions multiply. Re-seeded on coming
   *  on screen, or a restored split would draw at minimum widths. */
  const gridSize = useElementSize(gridRef, visible);

  // Every `Pane` prop stays stable, or its memo is off: focus, spinners and resizes re-render this.
  /** "single" resets every sash; a switch between two *split* presets does not. */
  const resetSashFractions = useCallback(() => {
    setColFraction(HALF);
    setLeftRowFraction(HALF);
    setRightRowFraction(HALF);
  }, [setColFraction, setLeftRowFraction, setRightRowFraction]);

  // On arriving at "single" — a pane collapsed away (`collapseEmptied`, through `use-project-layouts.ts`).
  const previousPreset = useRef(layout.preset);
  useEffect(() => {
    if (layout.preset === "single" && previousPreset.current !== "single") {
      resetSashFractions();
    }
    previousPreset.current = layout.preset;
  }, [layout.preset, resetSashFractions]);

  const onActivate = useCallback(
    (tabId: string, paneId: PaneId) => onActivateTab(resolved.refKey, tabId, paneId),
    [onActivateTab, resolved.refKey],
  );
  const onFocus = useCallback((paneId: PaneId) => onFocusPane(resolved.refKey, paneId), [onFocusPane, resolved.refKey]);

  const {
    open: openTabMenu,
    close: closeTabMenu,
    render: renderTabMenu,
    terminalActions,
  } = useTabMenu({ resolved, tabs, listed: tabs, layout, agents, onActivateTab, onCloseEditors, onOpenEditor });
  // The area stays mounted off screen, where its menu must not stay up.
  useEffect(() => {
    if (!visible) {
      closeTabMenu();
    }
  }, [visible, closeTabMenu]);

  const setDragTarget = useCallback((next: DragTarget | null) => {
    dragTargetRef.current = next;
    setDragTargetState(next);
  }, []);

  /** Refs so the drag callbacks stay stable. */
  const presetRef = useLatest(layout.preset);
  const layoutRef = useLatest(layout);

  /**
   * Every `dragover`; state changes only with the pane or zone. The pointer becomes grid fractions
   * here (`SNAP_ZONES`). Left (`position` null) clears only its own pane: a stale "left" after
   * crossing into the neighbour must not blank that out.
   */
  const onDragOverChange = useCallback(
    (paneId: PaneId, position: DragPosition | null) => {
      const current = dragTargetRef.current;
      if (position === null) {
        if (current?.paneId === paneId) {
          setDragTarget(null);
        }
        return;
      }
      const grid = gridRef.current?.getBoundingClientRect();
      const hit =
        position.noZone || !grid || grid.width === 0 || grid.height === 0
          ? null
          : snapZoneAt(
              presetRef.current,
              { x: (position.x - grid.left) / grid.width, y: (position.y - grid.top) / grid.height },
              current?.paneId === paneId ? current.zone : null,
            );
      const zone = hit?.zone ?? null;
      if (current?.paneId === paneId && current.zone === zone) {
        return;
      }
      setDragTarget({ paneId, zone, transition: hit?.transition ?? null });
    },
    [presetRef, setDragTarget],
  );

  // Unconditional, unlike "left": nothing stale follows a drag's end, and a snap preview would survive
  // an Escape.
  const onDragEnd = useCallback(() => {
    setDragTarget(null);
  }, [setDragTarget]);

  // A cancelled drag fires neither `drop` nor `dragleave` on the previewed pane, only `dragend` at
  // its source, a row beyond the panes or a tab's bar.
  useEffect(() => {
    window.addEventListener("dragend", onDragEnd);
    return () => window.removeEventListener("dragend", onDragEnd);
  }, [onDragEnd]);

  /** A tab shown in a pane, or in the pane a snap zone adds. */
  const showIn = useCallback(
    (paneId: PaneId, tabId: string, transition: SnapTransition | null) => {
      if (transition) {
        onSnapTab(resolved.refKey, tabId, transition);
      } else {
        onActivate(tabId, paneId);
      }
    },
    [onSnapTab, resolved.refKey, onActivate],
  );

  /** A tab's row or bar dropped on a pane: `dragover` never sees the tab id, so the drop joins it with
   *  the zone. A tab that changes its pane is kept (`keepMoved`). */
  const onDropTab = useCallback(
    (paneId: PaneId, tabId: string) => {
      const transition = dragTargetRef.current?.transition ?? null;
      onDragEnd();
      if (transition !== null || paneOf(layoutRef.current, tabId) !== paneId) {
        keepMoved(tabId);
      }
      showIn(paneId, tabId, transition);
    },
    [onDragEnd, layoutRef, showIn],
  );

  /**
   * An archived tab dropped on a pane: reopened, then shown as a dragged tab is, in the pane or the
   * zone it fell on. The zone is read first — the drag's end clears it before the reopen answers.
   */
  const onDropArchived = useCallback(
    (paneId: PaneId, tabId: string) => {
      const transition = dragTargetRef.current?.transition ?? null;
      onDragEnd();
      void window.tet.archive.reopen(resolved.ref, tabId).then((result) => {
        if (result.ok) {
          showIn(paneId, tabId, transition);
        } else {
          notify("error", result.error);
        }
      });
    },
    [onDragEnd, resolved.ref, showIn],
  );

  /** An issue's or change request's row dropped on a pane: its tab kept, as one placed by hand, and
   *  shown as a dragged tab is, in the pane or the snap zone. */
  const onDropTracked = useCallback(
    (paneId: PaneId, tracked: TrackedRef) => {
      const transition = dragTargetRef.current?.transition ?? null;
      onDragEnd();
      showIn(paneId, openTrackedTab(onOpenEditor, resolved.ref, tracked, { keep: true, background: true }), transition);
    },
    [onDragEnd, onOpenEditor, resolved.ref, showIn],
  );

  // Each pane's tabs in the layout's order, identity kept when unchanged. Keyed on the fields
  // `paneOf` and `inOrder` read, not the layout: a selection change must not hand every pane a
  // fresh list.
  const { tabPane, focusedPane, order } = layout;
  const paneTabsRef = useRef<Partial<Record<PaneId, PaneTab[]>>>({});
  const paneTabs = useMemo(() => {
    const next: Partial<Record<PaneId, PaneTab[]>> = {};
    const ordered = inOrder(order, tabs);
    for (const paneId of PANE_IDS) {
      next[paneId] = sameList(
        paneTabsRef.current[paneId],
        ordered.filter((tab) => (tabPane[tab.tabId] ?? focusedPane) === paneId),
        NO_TABS,
      );
    }
    paneTabsRef.current = next;
    return next;
  }, [tabs, tabPane, focusedPane, order]);

  // Where the drop would land: the pane under the pointer, or a zone's pane the preset already
  // has. Not while a zone would switch the preset.
  const dragOverPane =
    dragTarget === null
      ? null
      : dragTarget.transition === null
        ? dragTarget.paneId
        : dragTarget.transition.preset === layout.preset
          ? dragTarget.transition.target
          : null;

  const renderPane = (paneId: PaneId, size: { width?: number; height?: number }) => (
    <Pane
      key={paneId}
      at={resolved.ref}
      paneId={paneId}
      tabs={paneTabs[paneId] ?? NO_TABS}
      activeTabId={layout.activeTab[paneId] ?? null}
      agents={agents}
      visible={visible}
      focused={layout.focusedPane === paneId}
      width={size.width}
      height={size.height}
      onFocus={onFocus}
      onNewTab={onNewTab}
      onTabMenu={openTabMenu}
      terminalActions={terminalActions}
      dragOver={dragOverPane === paneId}
      onDragOverChange={onDragOverChange}
      onDropTab={onDropTab}
      onDropArchived={onDropArchived}
      onDropTracked={onDropTracked}
    />
  );

  // All three sashes whatever the preset: the snap preview needs the ones a switch would keep.
  const width = gridSize?.width ?? null;
  const height = gridSize?.height ?? null;
  const colPixels = pixelsFor(colFraction, MIN_AREA_WIDTH, width);
  const leftRowPixels = pixelsFor(leftRowFraction, MIN_AREA_HEIGHT, height);
  const rightRowPixels = pixelsFor(rightRowFraction, MIN_AREA_HEIGHT, height);

  /** A sash across the whole grid: a column's spans its width, a row's its height. */
  const sash = (orientation: "vertical" | "horizontal", pixels: number, commit: (fraction: number) => void) => {
    const min = orientation === "vertical" ? MIN_AREA_WIDTH : MIN_AREA_HEIGHT;
    const containerSize = orientation === "vertical" ? width : height;
    return (
      <Sash
        orientation={orientation}
        size={pixels}
        min={min}
        minOther={min}
        // Back to a fraction of the room and bounds `pixelsFor` used, so no share is stored that
        // the room cannot show.
        onResize={(next) => {
          if (containerSize !== null && containerSize > 0) {
            commit(clampPixels(next, min, containerSize) / containerSize);
          }
        }}
      />
    );
  };

  // The pane a preset-switching zone drop would add, from the clamped pixels, not the stored
  // fractions, so the snap preview agrees with the drop.
  const snapPreview =
    dragTarget?.transition && dragTarget.transition.preset !== layout.preset && gridSize !== null
      ? paneBox(dragTarget.transition.preset, dragTarget.transition.target, {
          col: colPixels / gridSize.width,
          rowLeft: leftRowPixels / gridSize.height,
          rowRight: rightRowPixels / gridSize.height,
        })
      : null;

  // The three sashes, once: a preset draws the ones it has.
  const colSash = sash("vertical", colPixels, setColFraction);
  const leftRowSash = sash("horizontal", leftRowPixels, setLeftRowFraction);
  const rightRowSash = sash("horizontal", rightRowPixels, setRightRowFraction);

  const renderGrid = () => {
    switch (layout.preset) {
      case "single":
        return renderPane("a", {});
      case "cols2":
        return (
          <>
            {renderPane("a", { width: colPixels })}
            {colSash}
            {renderPane("b", {})}
          </>
        );
      case "split-right":
        return (
          <>
            {renderPane("a", { width: colPixels })}
            {colSash}
            <div className="panes-column fill">
              {renderPane("b", { height: rightRowPixels })}
              {rightRowSash}
              {renderPane("c", {})}
            </div>
          </>
        );
      case "grid2x2":
        return (
          <>
            <div className="panes-column" style={{ width: colPixels }}>
              {renderPane("a", { height: leftRowPixels })}
              {leftRowSash}
              {renderPane("c", {})}
            </div>
            {colSash}
            <div className="panes-column fill">
              {renderPane("b", { height: rightRowPixels })}
              {rightRowSash}
              {renderPane("d", {})}
            </div>
          </>
        );
    }
  };

  return (
    <div className={`tab-area${visible ? "" : " pane-hidden"}`}>
      <div className="panes-grid" ref={gridRef}>
        {renderGrid()}
        {/* An overlay only: panes resize on the drop, since a resize refits every pty
            (`fitTerminal`). */}
        {snapPreview && <div className="snap-preview" style={percentStyle(snapPreview)} />}
      </div>
      {renderTabMenu()}
    </div>
  );
});
