import { useCallback, useEffect, useRef, useState } from "react";
import type { ProjectRef } from "../../shared/types/project";
import { COMMENT_ACTION, DELETE_ACTION, type AnnotateHover } from "../ui/annotate/annotation";
import { AnnotatePopup } from "../ui/annotate/AnnotatePopup";
import { AnnotationPills } from "../ui/annotate/AnnotationPills";
import { ContextMenu, SEPARATOR, type ContextMenuEntry } from "../ui/ContextMenu";
import { CLOSE_MS } from "../ui/use-closing";
import { AnnotateIsland } from "./AnnotateIsland";
import {
  clearAnnotations,
  closeMenu,
  commentOnSelection,
  markSelection,
  removeAnnotation,
  sendAnnotations,
  setHover,
  stopAnnotating,
  useAnnotate,
  type AnnotateMenu,
  type AnnotateSnapshot,
} from "./annotate-views";
import { viewKey } from "./terminal-views";

function menuEntries(key: string, menu: AnnotateMenu, count: number, waiting: boolean): ContextMenuEntry[] {
  const { annotationId } = menu;
  return [
    { label: COMMENT_ACTION, run: menu.selected ? () => void commentOnSelection(key) : undefined },
    { label: DELETE_ACTION, run: menu.selected ? () => markSelection(key, "delete") : undefined },
    SEPARATOR,
    { label: "Remove Annotation", run: annotationId === undefined ? undefined : () => removeAnnotation(key, annotationId) },
    { label: "Remove All Annotations", run: count > 0 ? () => clearAnnotations(key) : undefined },
    SEPARATOR,
    { label: "Send to Agent", run: count > 0 && !waiting ? () => sendAnnotations(key) : undefined },
    { label: "Cancel", run: () => stopAnnotating(key) },
  ];
}

interface AnnotateOverlayProps {
  at: ProjectRef;
  tabId: string;
  /** The tab is on screen. The island stays mounted while it is not, hidden, so that coming back to
   *  it does not slide it in again. */
  shown: boolean;
  /** Its agent stands on a question: nothing is sent while it does. */
  waiting: boolean;
}

/**
 * The annotate mode over a terminal on screen (`TerminalHost` mounts it): its island
 * (`AnnotateIsland`), the terminal's right-click menu, which marks the selection, the annotations'
 * pills over the text (`AnnotationPills`) and the popup of the one under the pointer.
 *
 * The island slides in as a pane's new-tab menu does, and out for `CLOSE_MS` once the mode has
 * ended, showing what it showed last.
 */
export function AnnotateOverlay({ at, tabId, shown, waiting }: AnnotateOverlayProps) {
  const key = viewKey(at, tabId);
  const snapshot = useAnnotate(key);
  const lastActive = useRef<AnnotateSnapshot | undefined>(undefined);
  const [, leave] = useState(0);
  if (snapshot.active) {
    lastActive.current = snapshot;
  }
  const closing = !snapshot.active && lastActive.current !== undefined;
  useEffect(() => {
    if (!closing) {
      return;
    }
    const timer = setTimeout(() => {
      lastActive.current = undefined;
      leave((left) => left + 1);
    }, CLOSE_MS);
    return () => clearTimeout(timer);
  }, [closing]);
  const view = snapshot.active ? snapshot : lastActive.current;
  const count = view?.annotations.length ?? 0;
  // The pills, the menu and the popup only where the island is on screen and not on its way out.
  const live = shown && !closing;
  const terminal = view?.layer?.parentElement;
  // Enter in the terminal sends, as the island's button does, and Escape ends the mode; with a dialog
  // open the focus is not in the terminal, so the dialog's own keys answer.
  const sends = count > 0 && !waiting;
  useEffect(() => {
    if (!live || !terminal) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      const enter = event.key === "Enter" && sends;
      if (
        !(enter || event.key === "Escape") ||
        event.shiftKey ||
        event.ctrlKey ||
        event.altKey ||
        event.metaKey ||
        event.isComposing ||
        !(event.target instanceof Node && terminal.contains(event.target))
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) {
        if (enter) {
          sendAnnotations(key);
        } else {
          stopAnnotating(key);
        }
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [live, terminal, sends, key]);
  const hoverPill = useCallback((over: AnnotateHover | undefined) => setHover(key, over), [key]);
  const remove = useCallback((annotationId: number) => removeAnnotation(key, annotationId), [key]);
  if (!view) {
    return null;
  }
  const { annotations, hover, menu, pills, layer, selected } = view;
  const hovered = hover && annotations.find((annotation) => annotation.id === hover.id);
  return (
    <>
      <AnnotateIsland viewKey={key} selected={selected} count={count} waiting={waiting} closing={closing} shown={shown} />
      {live && layer && <AnnotationPills pills={pills} layer={layer} onHover={hoverPill} onRemove={remove} />}
      {live && menu && (
        <ContextMenu x={menu.x} y={menu.y} entries={menuEntries(key, menu, count, waiting)} onClose={() => closeMenu(key)} />
      )}
      {/* Only a comment has something to say; a delete says it by its colour. */}
      {live && hover && hovered?.kind === "comment" && (
        <AnnotatePopup x={hover.x} y={hover.y}>
          {hovered.comment}
        </AnnotatePopup>
      )}
    </>
  );
}
