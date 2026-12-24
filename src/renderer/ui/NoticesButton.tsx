import { memo } from "react";
import { shortcutLabel } from "../shortcuts";
import { BellIcon } from "./icons";
import { removable, useNoticeList } from "./Notices";

/** The Notifications lane's toggle, at the Navigation Bar's foot: the bell. */
export const NoticesButton = memo(function NoticesButton({ active, onToggle }: { active: boolean; onToggle: () => void }) {
  const notices = useNoticeList();
  // An agent's notice stands in the center until its tab's state ends, read or not.
  const highlighted = notices.some((notice) => !notice.read || !removable(notice));
  return (
    <button
      type="button"
      className={`notices-button${highlighted ? " highlighted" : ""}${active ? " active" : ""}`}
      title={`Notifications (${shortcutLabel("toggleNotices")})`}
      onClick={onToggle}
    >
      <BellIcon className="line-icon" />
    </button>
  );
});
