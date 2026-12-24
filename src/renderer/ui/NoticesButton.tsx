import { memo } from "react";
import { shortcutLabel } from "../shortcuts";
import { BellIcon } from "./icons";
import { MARK_ORDER, removable, toggleCenter, useNoticeList } from "./Notices";
import { TabMark } from "./TabMark";

/** The button of the notification center, at the Navigation Bar's foot: the bell, above it the marks of
 *  the agents' notices. */
export const NoticesButton = memo(function NoticesButton() {
  const notices = useNoticeList();
  // An agent's notice stands in the center until its tab's state ends, read or not.
  const highlighted = notices.some((notice) => !notice.read || !removable(notice));
  const marks = MARK_ORDER.filter((mark) => notices.some((notice) => notice.mark === mark));
  return (
    <button
      type="button"
      className={`notices-button${highlighted ? " highlighted" : ""}`}
      title={`Notifications (${shortcutLabel("toggleNotices")})`}
      onClick={toggleCenter}
    >
      {marks.map((mark) => (
        <TabMark key={mark} kind={mark} className="line-icon" />
      ))}
      <BellIcon className="line-icon" />
    </button>
  );
});
