import { memo, useCallback, type DragEvent, type MouseEvent } from "react";
import type { AgentId, AgentInfo } from "../../shared/types/agents";
import type { ProjectRef } from "../../shared/types/project";
import type { TrackedRef } from "../../shared/types/providers";
import type { TabDescriptor } from "../../shared/types/terminals";
import { ARCHIVED_TAB_DRAG_TYPE, TAB_DRAG_TYPE, TRACKED_DRAG_TYPE } from "./pane-layout";
import type { PaneId } from "./pane-layout";
import { agentInfo } from "../ui/use-agents";
import { NewTabButton } from "./NewTabButton";
import { TerminalBar } from "./TerminalBar";
import { TerminalHost } from "./TerminalHost";
import type { TerminalActions } from "./use-tab-menu";
import { focusTerminal } from "./terminal-views";
import { kindOf, paneTabKind, type PaneTab } from "./pane-tab";
import { setTabDrag } from "./tab-face";
import { EditorHost } from "../editor/EditorHost";
import { focusEditor } from "../editor/editor-views";

interface PaneProps {
  at: ProjectRef;
  paneId: PaneId;
  /** All mounted, the active one shown. */
  tabs: PaneTab[];
  activeTabId: string | null;
  agents: AgentInfo[];
  visible: boolean;
  /** Where keyboard focus goes on showing this repository or worktree, or on changing the active
   *  tab; not drawn. */
  focused: boolean;
  onFocus: (paneId: PaneId) => void;
  /** The plus of a pane without tabs. */
  onNewTab: (agentId: AgentId) => void;
  /** What a terminal's bar offers (`useTabActions`). */
  terminalActions: (terminal: TabDescriptor) => TerminalActions;
  /** The close of an editor tab's bar (`useTabActions`). */
  onCloseTabs: (tabIds: string[]) => Promise<void>;
  /** Moves a tab to the first pane, by its bar's close button; none in the first pane itself. */
  onLeaveSplit: ((tabId: string) => void) | undefined;
  /**
   * Pixels: one of the two for a sash-sized pane, neither for the filling one. Numbers, not a
   * style object, for the memo.
   */
  width?: number;
  height?: number;
  /** Whether the drop would land here — `TabArea` decides. */
  dragOver: boolean;
  onDragOverChange: (paneId: PaneId, position: DragPosition | null) => void;
  /** A tab's row or bar dropped on a pane (`TabArea` places it). */
  onDropTab: (paneId: PaneId, tabId: string) => void;
  /** An archived tab's row dropped on a pane: reopened there (`TabArea`). */
  onDropArchived: (paneId: PaneId, tabId: string) => void;
  /** An issue's or change request's row dropped on a pane: its tab opened there (`TabArea`). */
  onDropTracked: (paneId: PaneId, tracked: TrackedRef) => void;
}

/** A drag's pointer over a pane. `noZone`: a terminal takes the drop, so it frames the pane alone,
 *  whatever snap zone lies under it. */
export interface DragPosition {
  x: number;
  y: number;
  noZone: boolean;
}

/** One pane of a `TabArea`: the tab it shows, and what is dropped on it. */
export const Pane = memo(function Pane({
  at,
  paneId,
  tabs,
  activeTabId,
  agents,
  visible,
  focused,
  width,
  height,
  onFocus,
  onNewTab,
  terminalActions,
  onCloseTabs,
  onLeaveSplit,
  dragOver,
  onDragOverChange,
  onDropTab,
  onDropArchived,
  onDropTracked,
}: PaneProps) {
  const focusHere = useCallback(() => onFocus(paneId), [onFocus, paneId]);
  const shownTab = tabs.find((tab) => tab.tabId === activeTabId);
  const shownKind = shownTab && kindOf(shownTab);
  const terminal = shownKind?.kind === "terminal" ? shownKind.tab : undefined;
  /** Whether a drag is the shown tab's, by its bar: whatever else a tab holds bubbles here too. */
  const isBarDrag = (event: DragEvent): boolean => (event.target as Element).classList.contains("editor-bar");
  /** Whether a press is on the shown tab's bar, but on none of its buttons. */
  const isBarPress = (event: MouseEvent): boolean => {
    const target = event.target as Element;
    return target.closest(".editor-bar") !== null && target.closest("button") === null;
  };
  return (
    <div
      className={`pane${width === undefined && height === undefined ? " fill" : ""}${dragOver ? " drag-over" : ""}`}
      style={width !== undefined ? { width } : height !== undefined ? { height } : undefined}
      // Capture: xterm's mousedown calls stopPropagation() once a TUI turns on mouse tracking.
      onMouseDownCapture={focusHere}
      // Keeps the terminal or editor focused across a right-click on the bar.
      onMouseDown={(event) => {
        if (event.button === 2 && isBarPress(event)) {
          event.preventDefault();
        }
      }}
      onDragStart={(event) => {
        if (shownTab && isBarDrag(event)) {
          event.dataTransfer.effectAllowed = "move";
          setTabDrag(event.dataTransfer, shownTab);
        }
      }}
      onDragEnd={(event) => {
        // The press on the bar took the keyboard from the tab; one moved to another pane has it there.
        if (shownTab && focused && isBarDrag(event)) {
          if (paneTabKind(shownTab.tabId) === "editor") {
            focusEditor(shownTab.tabId);
          } else {
            focusTerminal(at, shownTab.tabId);
          }
        }
      }}
      onDragOver={(event) => {
        if (![TAB_DRAG_TYPE, ARCHIVED_TAB_DRAG_TYPE, TRACKED_DRAG_TYPE].some((type) => event.dataTransfer.types.includes(type))) {
          // A terminal prevents what it takes (terminal-views.ts), before this runs.
          const taken = event.defaultPrevented && (event.target as Element).closest(".terminal-host") !== null;
          onDragOverChange(paneId, taken ? { x: event.clientX, y: event.clientY, noZone: true } : null);
          return;
        }
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        onDragOverChange(paneId, {
          x: event.clientX,
          y: event.clientY,
          noZone: false,
        });
      }}
      onDragLeave={(event) => {
        // Also fires for children; only leaving the pane itself counts.
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          onDragOverChange(paneId, null);
        }
      }}
      onDrop={(event) => {
        if (event.dataTransfer.types.includes(ARCHIVED_TAB_DRAG_TYPE)) {
          event.preventDefault();
          onDropArchived(paneId, event.dataTransfer.getData(ARCHIVED_TAB_DRAG_TYPE));
          return;
        }
        if (event.dataTransfer.types.includes(TRACKED_DRAG_TYPE)) {
          event.preventDefault();
          // The section's own drag (`TRACKED_DRAG_TYPE`).
          onDropTracked(paneId, JSON.parse(event.dataTransfer.getData(TRACKED_DRAG_TYPE)) as TrackedRef);
          return;
        }
        if (!event.dataTransfer.types.includes(TAB_DRAG_TYPE)) {
          onDragOverChange(paneId, null);
          // A terminal took it and has the focus now (terminal-views.ts); its pane follows, as on a click.
          if ((event.target as Element).closest(".terminal-host") !== null) {
            focusHere();
          }
          return;
        }
        event.preventDefault();
        const dragged = event.dataTransfer.getData(TAB_DRAG_TYPE);
        if (dragged) {
          onDropTab(paneId, dragged);
        } else {
          onDragOverChange(paneId, null);
        }
      }}
    >
      {/* Keyed, or a menu left open would pass to the next tab. */}
      {terminal && (
        <TerminalBar
          key={terminal.tabId}
          at={at}
          terminal={terminal}
          agents={agents}
          actions={terminalActions(terminal)}
          onLeaveSplit={onLeaveSplit && (() => onLeaveSplit(terminal.tabId))}
        />
      )}
      <div className="pane-body">
        {tabs.map((tab) => {
          const kinded = kindOf(tab);
          const active = tab.tabId === activeTabId;
          switch (kinded.kind) {
            case "editor":
              return (
                <EditorHost
                  key={tab.tabId}
                  at={at}
                  tabId={tab.tabId}
                  active={active}
                  visible={visible}
                  focused={focused}
                  onCloseTabs={onCloseTabs}
                  onLeaveSplit={onLeaveSplit}
                />
              );
            case "terminal":
              return (
                <TerminalHost
                  key={tab.tabId}
                  at={at}
                  tabId={tab.tabId}
                  shiftEnter={agentInfo(agents, kinded.tab.agentId)?.shiftEnter}
                  labelsDrops={agentInfo(agents, kinded.tab.agentId)?.labelsDrops === true}
                  waiting={kinded.tab.waitingAt !== undefined}
                  active={active}
                  visible={visible}
                  focused={focused}
                />
              );
          }
        })}
        {tabs.length === 0 && (
          <div className="placeholder pane-empty">
            <span>No tab open.</span>
            <NewTabButton agents={agents} onNewTab={onNewTab} />
          </div>
        )}
      </div>
    </div>
  );
});
