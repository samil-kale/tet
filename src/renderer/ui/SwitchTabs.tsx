import { CircleAlertIcon } from "./icons";

export interface SwitchTab<T extends string> {
  id: T;
  label: string;
  /** Why the tab cannot be chosen, as its tooltip. */
  disabled?: string;
  /** What on the tab needs a look: an error mark beside the label, this its tooltip. */
  mark?: string;
}

/**
 * The tabs that switch what a view shows (`.switch-tab`), held by the caller's header or bar, as
 * only the active one has a background. `locked` holds them all, as a disabled one is.
 */
export function SwitchTabs<T extends string>({
  tabs,
  active,
  onSelect,
  locked,
}: {
  tabs: readonly SwitchTab<T>[];
  active: T;
  onSelect: (id: T) => void;
  locked?: boolean;
}) {
  return tabs.map((entry) => (
    <button
      key={entry.id}
      type="button"
      // By class, not the attribute: chromium swallows a disabled control's tooltip, which gives
      // the reason.
      className={`switch-tab${active === entry.id ? " active" : ""}${entry.disabled || locked ? " disabled" : ""}`}
      title={entry.disabled ?? entry.mark}
      onClick={() => {
        if (!entry.disabled && !locked) {
          onSelect(entry.id);
        }
      }}
    >
      {entry.label}
      {entry.mark && (
        <span className="switch-tab-mark">
          <CircleAlertIcon />
        </span>
      )}
    </button>
  ));
}
