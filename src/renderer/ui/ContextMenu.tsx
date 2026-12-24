import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronIcon } from "./icons";
import { useClosing } from "./use-closing";
import { useEscape } from "./use-escape";
import { useLatest } from "./use-latest";
import { useTopDialog } from "./window-covered";

/** One entry of a context menu; an action with neither `run` nor `entries` renders disabled. */
export interface ContextMenuAction {
  /** What the entry does; a sentence naming what it acts on is `named`. */
  label: ReactNode;
  /** Leads the label, e.g. an agent's icon in the new-tab menu. */
  icon?: ReactNode;
  run?: () => void;
  /** `run` leaves the menu up, for a list where several can be picked. */
  keepsOpen?: boolean;
  /** A submenu, opened on hover or click, in place of a `run`. */
  entries?: ContextMenuEntry[];
}

/** Divides the menu's action groups. */
export const SEPARATOR = "separator";

export type ContextMenuEntry = ContextMenuAction | typeof SEPARATOR;

/** How long the pointer rests on an entry before its submenu opens or another one closes, so a
 *  pointer crossing entries on its way into an open submenu leaves it open (VS Code's delay). */
const SUBMENU_DELAY_MS = 250;
/** The menu's top border and `--menu-padding-block`: a submenu's first entry lines up with its parent entry. */
const SUBMENU_OFFSET = 7;
/** Between a submenu and its menu, so each reads as a menu of its own. */
const SUBMENU_GAP = 4;

interface ContextMenuProps {
  /** Where the pointer was; the menu is clamped to the window from there. */
  x: number;
  y: number;
  entries: ContextMenuEntry[];
  onClose: () => void;
  /** Appended to "context-menu" for a caller's own look. */
  className?: string;
  /** Matches a trigger's width, e.g. `Dropdown` standing in for a `<select>`. */
  width?: number;
  /** Caps the width, which cuts longer labels short with an ellipsis. */
  maxWidth?: number;
  /** Caps the height, which then scrolls; kept within the window, it is never clamped upward. */
  maxHeight?: number;
  /** Where it ends when the window has no room right of `x`: a submenu's parent entry's left edge, a
   *  list's button's right edge. */
  flipX?: number;
  /** `x` is where the menu ends, not where it starts. */
  endsAtX?: boolean;
  /** The button a menu was opened from: a press on it is no press outside, its own handler closes
   *  the menu. */
  anchor?: HTMLElement;
  /** Stays at the top while the entries scroll, e.g. `Dropdown`'s filter field. */
  header?: ReactNode;
  /** A submenu, which stays in its menu's node, inside a dialog's too. */
  nested?: boolean;
}

/**
 * A menu opened at the pointer on one of a view's rows: `open` from the row's `onContextMenu`, with
 * what it was opened on; `render` where the menu goes, with the entries for that. `open` and `close`
 * are stable, for memoized rows.
 */
export function useContextMenu<T>() {
  const [menu, setMenu] = useState<{ x: number; y: number; target: T } | null>(null);
  const open = useCallback((event: React.MouseEvent, target: T): void => {
    event.preventDefault();
    setMenu({ x: event.clientX, y: event.clientY, target });
  }, []);
  const close = useCallback(() => setMenu(null), []);
  const render = (entries: (target: T) => ContextMenuEntry[]): ReactNode =>
    menu && <ContextMenu x={menu.x} y={menu.y} entries={entries(menu.target)} onClose={close} />;
  return { open, close, render, target: menu?.target };
}

/** How far below its button a bar's menu starts: clear of the bar it slides out from behind. */
const BAR_MENU_DROP = 12;

/** Where a menu opened from a button goes, worked out from the button's box. */
type AnchoredPlace = Pick<ContextMenuProps, "x" | "y" | "width" | "maxWidth" | "maxHeight" | "flipX" | "endsAtX">;

/** Where a bar's menu goes: its buttons stand at the bar's right end, so it ends at its button's right edge,
 *  within the pane. */
export const barMenuPlace = (anchor: DOMRect): AnchoredPlace => ({ x: anchor.right, y: anchor.bottom + BAR_MENU_DROP, endsAtX: true });

/**
 * A menu opened from a button: `open` as the button's `onMouseDown`, `place` saying where from its
 * box; `render` where the menu goes, with its entries. A press on the button while the menu is up
 * closes it. With `fades` it stays `.closing` for `useClosing`'s time before it goes.
 */
export function useAnchoredMenu(place: (anchor: DOMRect) => AnchoredPlace, fades = false) {
  const [menu, setMenu] = useState<(AnchoredPlace & { anchor: HTMLElement }) | null>(null);
  const remove = useCallback(() => setMenu(null), []);
  const { closing, close: fadeOut } = useClosing(remove);
  const close = fades ? fadeOut : remove;
  const open = (event: React.MouseEvent<HTMLElement>): void => {
    event.stopPropagation();
    if (menu) {
      close();
    } else {
      const anchor = event.currentTarget;
      setMenu({ ...place(anchor.getBoundingClientRect()), anchor });
    }
  };
  const render = (entries: () => ContextMenuEntry[], className: string, header?: ReactNode): ReactNode =>
    menu && (
      <ContextMenu {...menu} entries={entries()} onClose={close} className={`${className}${closing ? " closing" : ""}`} header={header} />
    );
  return { open, close, render, isOpen: menu !== null };
}

export function ContextMenu({
  x,
  y,
  entries,
  onClose,
  className,
  width,
  maxWidth,
  maxHeight,
  flipX,
  endsAtX,
  anchor,
  header,
  nested,
}: ContextMenuProps) {
  const menu = useRef<HTMLDivElement>(null);
  const [submenu, setSubmenu] = useState<{ index: number; x: number; y: number; flipX: number } | null>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Opened on a field inside a dialog, it must render inside the dialog's node (as Notices does)
  // to clear a modal dialog's top layer; inline it would also sit between the field and whatever
  // CSS sibling selector follows it (e.g. a row's `:has(+ .row-mark)`), changing that field's layout.
  const dialog = useTopDialog();

  // Clamped into the window, written to the node rather than state so nothing paints unclamped. On
  // every render: entries that arrive while it is up (`PickMenu`'s options) change its size.
  useLayoutEffect(() => {
    const element = menu.current;
    if (!element) {
      return;
    }
    const { width: menuWidth, height } = element.getBoundingClientRect();
    // A filter field's list holds its widest, or each key typed would resize it.
    if (header) {
      element.style.minWidth = `${menuWidth}px`;
    }
    const start = endsAtX ? x - menuWidth : x;
    const left = flipX !== undefined && start + menuWidth > window.innerWidth ? flipX - menuWidth : start;
    element.style.left = `${Math.max(0, Math.min(left, window.innerWidth - menuWidth))}px`;
    element.style.top = `${Math.max(0, Math.min(y, window.innerHeight - height))}px`;
  });

  // Opened last, so over a dialog a `Dropdown` sits in: Escape closes the menu alone.
  useEscape(onClose);
  // Callers pass inline arrows, and the listeners must not re-attach on every parent render.
  const close = useLatest(onClose);

  useEffect(() => {
    const closeMenu = (): void => close.current();
    const onMouseDown = (event: MouseEvent): void => {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !anchor?.contains(target)) {
        closeMenu();
      }
    };
    document.addEventListener("mousedown", onMouseDown, true);
    window.addEventListener("blur", closeMenu);
    // Anchored to pointer coordinates, so after a resize it points at nothing.
    window.addEventListener("resize", closeMenu);
    return () => {
      document.removeEventListener("mousedown", onMouseDown, true);
      window.removeEventListener("blur", closeMenu);
      window.removeEventListener("resize", closeMenu);
    };
  }, [close, anchor]);

  useEffect(() => () => clearTimeout(hoverTimer.current), []);

  const openSubmenu = (index: number, item: HTMLElement): void => {
    const rect = item.getBoundingClientRect();
    // Off the menu's edges, not the entry's: they lie inside its border.
    const edges = menu.current?.getBoundingClientRect() ?? rect;
    setSubmenu({ index, x: edges.right + SUBMENU_GAP, y: rect.top - SUBMENU_OFFSET, flipX: edges.left - SUBMENU_GAP });
  };

  // Hovering an entry opens its submenu, or closes another's, once the pointer rests there.
  const hover = (index: number, entry: ContextMenuAction, item: HTMLElement): void => {
    clearTimeout(hoverTimer.current);
    if (!entry.entries?.length && submenu === null) {
      return;
    }
    hoverTimer.current = setTimeout(() => {
      if (entry.entries?.length) {
        openSubmenu(index, item);
      } else {
        setSubmenu(null);
      }
    }, SUBMENU_DELAY_MS);
  };

  const opened = submenu && entries[submenu.index];

  const content = (
    <div
      ref={menu}
      className={`context-menu${maxWidth === undefined ? "" : " truncating"}${className ? ` ${className}` : ""}`}
      style={{ left: x, top: y, width, maxWidth, maxHeight }}
    >
      {header && <div className="context-menu-header">{header}</div>}
      {entries.map((entry, index) =>
        entry === SEPARATOR ? (
          <div key={index} className="context-menu-separator" />
        ) : (
          <div
            key={index}
            className={`context-menu-item${entry.run || entry.entries?.length ? "" : " disabled"}${submenu?.index === index ? " open" : ""}`}
            onMouseEnter={(event) => hover(index, entry, event.currentTarget)}
            onClick={(event) => {
              if (entry.entries?.length) {
                clearTimeout(hoverTimer.current);
                openSubmenu(index, event.currentTarget);
              } else if (entry.run) {
                if (!entry.keepsOpen) {
                  onClose();
                }
                entry.run();
              }
            }}
          >
            {entry.icon}
            {/* One flex item, so a label's words and names keep their spaces. */}
            <span>{entry.label}</span>
            {entry.entries?.length ? <ChevronIcon expanded={false} className="context-menu-chevron" /> : null}
          </div>
        ),
      )}
      {submenu && opened !== SEPARATOR && opened?.entries && (
        // Inside this menu's node, so a click in it is no click outside; the pointer reaching it
        // keeps a pending hover elsewhere from closing it.
        <div onMouseEnter={() => clearTimeout(hoverTimer.current)}>
          <ContextMenu
            nested
            x={submenu.x}
            y={submenu.y}
            flipX={submenu.flipX}
            // Escape or a click elsewhere closes the submenu alone; a choice in it closes both.
            onClose={() => setSubmenu(null)}
            entries={opened.entries.map((child) =>
              child === SEPARATOR || !child.run
                ? child
                : {
                    ...child,
                    run: () => {
                      onClose();
                      child.run?.();
                    },
                  },
            )}
          />
        </div>
      )}
    </div>
  );
  return dialog && !nested ? createPortal(content, dialog) : content;
}
