import { useRef, type ReactNode, type RefObject } from "react";
import type { TrackedOption } from "../../shared/types/providers";
import { SEPARATOR, type ContextMenuEntry } from "./ContextMenu";
import { CheckIcon } from "./icons";
import { MenuButton, type MenuButtonHandle } from "./MenuButton";
import { useOptionFilter } from "./use-option-filter";

interface PickMenuProps {
  /** Listed by their names, a person's full name matched by the filter alone; undefined while
   *  loading. */
  options: TrackedOption[] | undefined;
  /** By the option's name, as are the callbacks below. */
  isPicked: (option: string) => boolean;
  /** Takes the option, or takes it back where it is picked. */
  onPick: (option: string) => void;
  /** Several can be picked, so the list stays up for the next. */
  several?: boolean;
  /** The button's; `open` is added while the list is up. */
  className: string;
  title?: string;
  disabled?: boolean;
  /** Caps the list's width in px: longer options fade out. */
  maxWidth?: number;
  /** A press on the button, which may fetch the options. */
  onOpen?: () => void;
  /** The box drawn around the button, which the list lines up with instead of the button. */
  alignTo?: RefObject<HTMLElement | null>;
  children: ReactNode;
}

/** A button of the caller's own look and the list it opens, `Dropdown`'s, marking what is picked. */
export function PickMenu({
  options,
  isPicked,
  onPick,
  several,
  className,
  title,
  disabled,
  maxWidth,
  onOpen,
  alignTo,
  children,
}: PickMenuProps) {
  const menu = useRef<MenuButtonHandle>(null);
  const filter = useOptionFilter(
    options ?? [],
    ({ name, fullName }) => (fullName === undefined ? [name] : [name, fullName]),
    ({ name }) => {
      if (!several) {
        menu.current?.close();
      }
      onPick(name);
    },
  );

  const empty = options === undefined ? "Loading..." : options.length === 0 ? "None" : "No matches";
  const entryOf =
    (marked: boolean) =>
    (option: string): ContextMenuEntry => ({
      label: option,
      icon: marked ? <CheckIcon className="line-icon" /> : <span className="line-icon" />,
      keepsOpen: several,
      run: () => onPick(option),
    });
  // What is picked leads, the rest follows below a separator.
  const picked: string[] = [];
  const rest: string[] = [];
  for (const { name } of filter.matching) {
    (isPicked(name) ? picked : rest).push(name);
  }
  const pickedGroup: ContextMenuEntry[] = picked.map(entryOf(true));
  const separator: ContextMenuEntry[] = picked.length > 0 && rest.length > 0 ? [SEPARATOR] : [];
  const entries: ContextMenuEntry[] =
    filter.matching.length === 0 ? [{ label: empty }] : [...pickedGroup, ...separator, ...rest.map(entryOf(false))];

  return (
    <MenuButton
      ref={menu}
      className={className}
      title={title}
      disabled={disabled}
      entries={entries}
      menuClassName="pick-menu"
      maxWidth={maxWidth}
      alignTo={alignTo}
      header={filter.field}
      onOpen={() => {
        filter.reset();
        onOpen?.();
      }}
    >
      {children}
    </MenuButton>
  );
}
