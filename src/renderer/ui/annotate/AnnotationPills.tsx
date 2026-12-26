import { memo } from "react";
import { createPortal } from "react-dom";
import { IconButton } from "../IconButton";
import { CloseIcon } from "../icons";
import type { AnnotateHover, AnnotationPill } from "./annotation";

interface AnnotationPillsProps {
  pills: readonly AnnotationPill[];
  /** The marked text's view, which they are drawn over. */
  layer: HTMLElement;
  /** The pointer came onto a pill, or left it. */
  onHover: (hover: AnnotateHover | undefined) => void;
  onRemove: (annotationId: number) => void;
  /** For where a click on the text itself is not the annotation's. */
  onEdit?: (annotationId: number) => void;
}

/** The annotations' pills, each right after its text, with its number and what removes it; the one
 *  under the pointer is the hover the popup shows (`AnnotatePopup`). Unmoved pills stay the same
 *  list (`samePills`), so a hover or the menu does not draw them again. */
export const AnnotationPills = memo(function AnnotationPills({ pills, layer, onHover, onRemove, onEdit }: AnnotationPillsProps) {
  return createPortal(
    pills.map((pill) => (
      <div
        key={pill.id}
        className={`annotation-pill annotation-kind-${pill.kind}`}
        style={{ left: pill.left, top: pill.top }}
        onMouseEnter={(event) => onHover({ id: pill.id, x: event.clientX, y: event.clientY })}
        onMouseLeave={() => onHover(undefined)}
        onClick={() => onEdit?.(pill.id)}
      >
        <span className="annotation-number">{pill.number}</span>
        <IconButton title="Remove Annotation" isolated onClick={() => onRemove(pill.id)}>
          <CloseIcon />
        </IconButton>
      </div>
    )),
    layer,
  );
});
