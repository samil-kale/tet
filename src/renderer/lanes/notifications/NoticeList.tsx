import { memo, useLayoutEffect, useState } from "react";
import { CopyLinkButton } from "../../ui/CopyLinkButton";
import { FilterField } from "../../ui/FilterField";
import { IconButton } from "../../ui/IconButton";
import { ClearIcon, CloseIcon } from "../../ui/icons";
import {
  centerOrder,
  clearNotices,
  enteredOpenCenter,
  leaveNotice,
  NoticeBody,
  noticeClass,
  noticeOpen,
  removable,
  setCenterShown,
  useNoticeList,
  type NoticeOpeners,
  type ShownNotice,
} from "../../ui/Notices";
import { SendConflictsButton } from "../../ui/SendConflictsButton";
import { Section } from "../../ui/Section";

interface NoticeListProps extends NoticeOpeners {
  /** False while another lane stands in its place. */
  shown: boolean;
}

/** The words a notice shows (`NoticeBody`), which the filter searches. */
function wordsOf({ title, message, agentId }: ShownNotice): string {
  return title && !agentId ? `${title}\n${message}` : message;
}

/**
 * VS Code's notification center as a lane, opened by the Navigation Bar's bell: every notice since it
 * was last cleared, toasts and desktop notifications alike, those that follow their tab's state first
 * (`centerOrder`), else newest first. A click on one with a tab shows the tab, on one about an issue
 * or change request opens its tab (`noticeOpen`); the X removes it, except one that follows its tab
 * (`removable`).
 */
export const NoticeList = memo(function NoticeList({ shown, ...openers }: NoticeListProps) {
  const notices = useNoticeList();
  const [filter, setFilter] = useState("");
  const query = filter.trim().toLowerCase();
  const shownNotices = centerOrder(notices).filter((notice) => wordsOf(notice).toLowerCase().includes(query));
  // Before the paint, so what is already listed does not enter with a transition.
  useLayoutEffect(() => setCenterShown(shown), [shown]);

  return (
    <div className={`lane-content${shown ? "" : " hidden"}`}>
      <Section
        title="Notifications"
        count={notices.length}
        actions={
          <IconButton title="Clear All" disabled={!notices.some(removable)} onClick={clearNotices}>
            <ClearIcon />
          </IconButton>
        }
      >
        <div className="filter-list">
          <FilterField placeholder="Filter notifications..." value={filter} onChange={setFilter} />
          <div className="tree notice-list">
            {notices.length === 0 && <div className="placeholder">No notifications to show.</div>}
            {shownNotices.map((notice) => {
              const open = noticeOpen(notice, openers);
              const { conflicts } = notice;
              return (
                <div
                  key={notice.id}
                  className={`notice-item${notice.leaving ? " leaving" : ""}${enteredOpenCenter(notice) ? " entering" : ""}`}
                >
                  <div className={`${noticeClass(notice)}${open ? " clickable" : ""}`} onClick={open}>
                    <NoticeBody notice={notice}>
                      {conflicts && <SendConflictsButton onSend={(agentId) => openers.onSendConflicts(conflicts, agentId)} />}
                      {notice.link && <CopyLinkButton url={notice.link} />}
                      {removable(notice) && (
                        <IconButton title="Remove" isolated onClick={() => leaveNotice(notice.id)}>
                          <CloseIcon />
                        </IconButton>
                      )}
                    </NoticeBody>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </Section>
    </div>
  );
});
