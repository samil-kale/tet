import type { ReactNode } from "react";
import { useContextMenu } from "./ContextMenu";

/**
 * The Copy menu a right click on a view's selected text opens, since Electron shows none of its own.
 * The text is read as the menu opens: a press on its entry may clear the selection. A right click a
 * field's own menu took (`useTextContextMenu`), or with nothing selected, opens nothing.
 */
export function useSelectionContextMenu(): {
  onContextMenu: (event: React.MouseEvent) => void;
  menu: ReactNode;
} {
  const context = useContextMenu<string>();
  return {
    onContextMenu: (event) => {
      const text = document.getSelection()?.toString() ?? "";
      if (!event.defaultPrevented && text !== "") {
        context.open(event, text);
      }
    },
    menu: context.render((text) => [{ label: "Copy", run: () => void navigator.clipboard.writeText(text) }]),
  };
}
