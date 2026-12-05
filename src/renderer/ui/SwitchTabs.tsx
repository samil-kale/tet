/**
 * The tabs that switch what a view shows (`.switch-tab`), drawn as the tab strip's: the caller's bar
 * holds them, since they carry no background of their own beside the active one's. `locked` holds
 * them all.
 */
export function SwitchTabs<T extends string>({
  tabs,
  active,
  onSelect,
  locked,
}: {
  tabs: readonly { id: T; label: string }[];
  active: T;
  onSelect: (id: T) => void;
  locked?: boolean;
}) {
  return tabs.map((entry) => (
    <button
      key={entry.id}
      type="button"
      className={`switch-tab${active === entry.id ? " active" : ""}${locked ? " disabled" : ""}`}
      onClick={() => {
        if (!locked) {
          onSelect(entry.id);
        }
      }}
    >
      {entry.label}
    </button>
  ));
}
