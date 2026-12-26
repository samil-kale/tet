/** What marking text in a terminal (`tabs/annotate-views.ts`) and in an editor
 *  (`editor/annotate-views.ts`) share. */

export type AnnotationKind = "comment" | "delete";

/** What marking text is called, in the menus and on the buttons. */
export const COMMENT_ACTION = "Add Comment...";
export const DELETE_ACTION = "Mark for Deletion";

/** One annotation as the feedback typed into the agent's prompt says it; `quote` is what it marks. */
export function feedbackLine(index: number, { kind, comment }: { kind: AnnotationKind; comment?: string }, quote: string): string {
  const head = `${index + 1} (${kind}) ${quote}`;
  return comment === undefined ? head : `${head}: ${comment}`;
}

/** The annotation under the pointer, and where it rested. */
export interface AnnotateHover {
  id: number;
  x: number;
  y: number;
}

/** Where an annotation's pill stands in the layer, in pixels: `top` is its row's middle, which the
 *  pill centres on. */
export interface AnnotationPill {
  id: number;
  number: number;
  kind: AnnotationKind;
  left: number;
  top: number;
}

/** The room a pill keeps at the right edge, wide enough for its number and button. */
export const PILL_ROOM = 72;

/** For a pointer to tell a pill from the text under it. */
const PILL_SELECTOR = ".annotation-pill";

export function onPill(event: Event): boolean {
  return event.target instanceof Element && event.target.closest(PILL_SELECTOR) !== null;
}

/** Whether a redraw moved no pill, so the list stays the same and none is drawn again. */
export function samePills(before: readonly AnnotationPill[], after: readonly AnnotationPill[]): boolean {
  return JSON.stringify(before) === JSON.stringify(after);
}
