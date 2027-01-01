import { IconButton } from "./IconButton";
import { BarCloseIcon, LeaveSplitIcon } from "./icons";

/** The last button of a tab's bar: closes the tab or, given `onLeaveSplit`, moves it out of the split
 *  view instead, which ends nothing. */
export function BarCloseButton({
  title = "Close",
  onClose,
  onLeaveSplit,
}: {
  title?: string;
  onClose: () => void;
  onLeaveSplit: (() => void) | undefined;
}) {
  return onLeaveSplit ? (
    <IconButton title="Remove from Split View" onClick={onLeaveSplit}>
      <LeaveSplitIcon />
    </IconButton>
  ) : (
    <IconButton title={title} onClick={onClose}>
      <BarCloseIcon />
    </IconButton>
  );
}
