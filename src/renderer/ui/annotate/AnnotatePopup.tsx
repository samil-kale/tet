import { useLayoutEffect, useRef, type ReactNode } from "react";

/** How far the popup stands off the pointer. */
const POPUP_OFFSET = 14;

/** Below and right of the pointer, on its other side where the window has no room: placed on the
 *  node before it paints, as `ContextMenu` places itself. */
export function AnnotatePopup({ x, y, children }: { x: number; y: number; children: ReactNode }) {
  const popup = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = popup.current;
    if (!element) {
      return;
    }
    const { width, height } = element.getBoundingClientRect();
    const left = x + POPUP_OFFSET + width > window.innerWidth ? x - POPUP_OFFSET - width : x + POPUP_OFFSET;
    const top = y + POPUP_OFFSET + height > window.innerHeight ? y - POPUP_OFFSET - height : y + POPUP_OFFSET;
    element.style.left = `${Math.max(0, left)}px`;
    element.style.top = `${Math.max(0, top)}px`;
  });
  return (
    <div ref={popup} className="annotate-popup">
      {children}
    </div>
  );
}
