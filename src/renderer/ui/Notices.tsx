import { LinkifyIt } from "linkify-it";
import { Fragment, memo, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { AgentId } from "../../shared/types/agents";
import type { Notice, NoticeMark, NoticeProgress, NoticeSeverity } from "../../shared/types/app";
import { refKeyOf, type ProjectRef } from "../../shared/types/project";
import type { TrackedRef } from "../../shared/types/providers";
import { isWorking } from "../../shared/types/terminals";
import type { TabDescriptor, TabRef } from "../../shared/types/terminals";
import { AgentIcon } from "./agent-icons";
import { CopyLinkButton } from "./CopyLinkButton";
import { CloseIcon, SeverityIcon } from "./icons";
import { TabMark } from "./TabMark";
import { ProgressBar } from "./ProgressBar";
import { createStore, useStore } from "./store";
import { CLOSE_MS } from "./use-closing";
import { useTopDialog } from "./window-covered";

/** VS Code's durations. */
const DISMISS_MS: Record<NoticeSeverity, number> = { info: 10_000, warning: 12_000, error: 15_000 };

/** Notices due together enter, and leave, this far apart. */
const STAGGER_MS = 150;

/** The notification center keeps this many, the oldest dropped first. */
const CENTER_MAX = 100;

/** How long a notice takes to enter or leave; the stylesheet's `.notice-item` transition. */
const LEAVE_MS = 350;

export interface ShownNotice extends Omit<Notice, "toast"> {
  id: number;
  /** Whether its toast still stands; the entry stays in the notification center without it. */
  toast: boolean;
  /** Seen in the notification center. */
  read: boolean;
  /** Fading out of the notification center, removed once it has. `center`: the last one, which takes
   *  the whole center along. */
  leaving?: "item" | "center";
  /** Its toast fading out; the entry stays in the notification center. */
  dismissing?: true;
  /** A progress notice's (`showProgress`). */
  progress?: { key: string; fraction: number | null };
}

/**
 * How the user is told something, unless a dialog on screen says it (`DialogFrame`, `Field`); no
 * other view keeps a message of its own. A plain function, not a hook or prop, so anything anywhere
 * can report without a threaded callback, modelled on VS Code's `window.showErrorMessage`. The main
 * process says things through `app:notice`. Every notice stays listed in the notification center
 * (`NoticesCenter`) until removed there; the toast is only its first showing.
 */
const shown = createStore<ShownNotice[]>([]);
const centerOpen = createStore(false);
/** Fading out, closed once it has. */
const centerClosing = createStore(false);
/** What waits for the notification center to have closed (`closeCenter`). */
const afterClose: (() => void)[] = [];
let nextId = 0;
/** The newest notice when the notification center last opened: a later one enters it with its transition. */
let newestAtOpen = 0;
/** The notice under the pointer, kept while hovered. */
let hovered: number | undefined;
/** When the next toast may enter, and the next may leave (`STAGGER_MS`). */
let nextEnterAt = 0;
let nextLeaveAt = 0;

/** The wait until a slot of `next` is free, which it takes the next `STAGGER_MS` of. */
function takeSlot(next: "enter" | "leave"): number {
  const now = Date.now();
  const wait = Math.max(0, (next === "enter" ? nextEnterAt : nextLeaveAt) - now);
  if (next === "enter") {
    nextEnterAt = now + wait + STAGGER_MS;
  } else {
    nextLeaveAt = now + wait + STAGGER_MS;
  }
  return wait;
}

export function useNoticeList(): ShownNotice[] {
  return useStore(shown);
}

/** The notices standing, read outside a component. */
export function listNotices(): ShownNotice[] {
  return shown.get();
}

export function useCenterClosing(): boolean {
  return useStore(centerClosing);
}

/** Listed after the notification center opened, so it enters with its own transition. */
export function enteredOpenCenter(notice: ShownNotice): boolean {
  return notice.id > newestAtOpen;
}

export function useCenterOpen(): boolean {
  return useStore(centerOpen);
}

/** A notice arriving now is seen in the open notification center: read, with no toast to come with
 *  its closing. One arriving while the center fades out would be missed: unread, with its toast. */
function seenInCenter(): boolean {
  return centerOpen.get() && !centerClosing.get();
}

/** Opening the center reads everything in it and ends the toasts, which it lists from now on. */
export function toggleCenter(): void {
  if (centerOpen.get()) {
    closeCenter();
    return;
  }
  newestAtOpen = nextId;
  centerOpen.set(true);
  hovered = undefined;
  shown.set(
    shown.get().map((notice) => (notice.read && !notice.toast ? notice : { ...notice, read: true, toast: false, dismissing: undefined })),
  );
}

/**
 * Every way of closing the notification center fades it out whole, in `CLOSE_MS`; `then` runs once
 * it is closed (at once, if it is not open).
 */
export function closeCenter(then?: () => void): void {
  if (then) {
    afterClose.push(then);
  }
  if (!centerOpen.get()) {
    runAfterClose();
    return;
  }
  if (centerClosing.get()) {
    return;
  }
  centerClosing.set(true);
  setTimeout(() => {
    centerClosing.set(false);
    centerOpen.set(false);
    runAfterClose();
  }, CLOSE_MS);
}

function runAfterClose(): void {
  for (const run of afterClose.splice(0)) {
    run();
  }
}

/** What a notice may carry beside its words. */
type NoticeOptions = Pick<Notice, "title" | "toast" | "target" | "mark" | "agentId" | "link" | "opens">;

export function notify(severity: NoticeSeverity, message: string, options: NoticeOptions = {}): void {
  const wait = options.toast === false ? 0 : takeSlot("enter");
  if (wait > 0) {
    setTimeout(() => add(severity, message, options), wait);
  } else {
    add(severity, message, options);
  }
}

function add(severity: NoticeSeverity, message: string, options: NoticeOptions): void {
  const { title, toast, target, mark, agentId, link, opens } = options;
  const same = shown
    .get()
    .find(
      (notice) =>
        notice.severity === severity &&
        notice.message === message &&
        notice.title === title &&
        targetKey(notice.target) === targetKey(target),
    );
  // An identical notice's toast already standing is not stacked.
  if (same?.toast && toast !== false) {
    return;
  }
  const id = ++nextId;
  const entry: ShownNotice = {
    id,
    severity,
    title,
    message,
    toast: toast !== false && !seenInCenter(),
    read: seenInCenter(),
    target,
    mark,
    agentId,
    link,
    opens,
  };
  shown.set([...shown.get().filter((notice) => notice !== same), entry].slice(-CENTER_MAX));
  if (entry.toast) {
    scheduleDismiss(id, severity);
  }
  report(severity, message, title);
}

/** A runner with its failure notified rather than handed back: what a change with no question up (a
 *  reorder, a remove, a field set) calls. */
export function notifying<A extends unknown[]>(ask: (...args: A) => Promise<string | undefined>): (...args: A) => void {
  return (...args) =>
    void ask(...args).then((refused) => {
      if (refused !== undefined) {
        notify("error", refused);
      }
    });
}

function targetKey(target: TabRef | undefined): string {
  return target ? `${refKeyOf(target.ref)}\u0000${target.tabId}` : "";
}

/** Every notice shown, for `tet-ctl notices-list`. */
function report(severity: NoticeSeverity, message: string, title?: string): void {
  window.tet.app.reportNotice({ severity, title, message, at: Date.now() });
}

/**
 * A download's progress, one notice per `key` updated in place: it stands, with a bar along its
 * bottom edge as VS Code's, until the progress ends, the X dismisses its toast or the notification
 * center opens. Ended on `done`, it stays in its place as a plain info with its toast anew; ended
 * otherwise, it goes.
 */
export function showProgress({ key, message, fraction, done }: NoticeProgress): void {
  const standing = shown.get().find((notice) => notice.progress?.key === key);
  if (fraction === undefined) {
    if (!standing) {
      if (done) {
        notify("info", message);
      }
    } else if (done) {
      const ended: ShownNotice = { id: standing.id, severity: "info", message, toast: !seenInCenter(), read: seenInCenter() };
      shown.set(shown.get().map((notice) => (notice === standing ? ended : notice)));
      scheduleDismiss(standing.id, "info");
      report("info", message);
    } else {
      leaveNotice(standing.id);
    }
    return;
  }
  if (standing) {
    shown.set(shown.get().map((notice) => (notice === standing ? { ...notice, message, progress: { key, fraction } } : notice)));
    return;
  }
  const entry: ShownNotice = {
    id: ++nextId,
    severity: "info",
    message,
    toast: !seenInCenter(),
    read: seenInCenter(),
    progress: { key, fraction },
  };
  shown.set([...shown.get(), entry].slice(-CENTER_MAX));
  report("info", message);
}

/**
 * As in VS Code: a notice due while hovered gets its full time again; one due while the window is
 * unfocused waits for focus, then gets its full time.
 */
function scheduleDismiss(id: number, severity: NoticeSeverity): void {
  setTimeout(() => {
    if (!shown.get().some((notice) => notice.id === id && notice.toast)) {
      return;
    }
    if (hovered === id) {
      scheduleDismiss(id, severity);
    } else if (!document.hasFocus()) {
      window.addEventListener("focus", () => scheduleDismiss(id, severity), { once: true });
    } else {
      const wait = takeSlot("leave");
      if (wait > 0) {
        setTimeout(() => dismissNotice(id), wait);
      } else {
        dismissNotice(id);
      }
    }
  }, DISMISS_MS[severity]);
}

/** Takes the toast down with its leaving transition; the notice stays in the notification center. */
function dismissNotice(id: number): void {
  // A removed element never reports the pointer leaving it.
  if (hovered === id) {
    hovered = undefined;
  }
  shown.set(shown.get().map((notice) => (notice.id === id ? { ...notice, dismissing: true } : notice)));
  setTimeout(() => {
    shown.set(shown.get().map((notice) => (notice.id === id ? { ...notice, toast: false, dismissing: undefined } : notice)));
  }, LEAVE_MS);
}

export function removeNotice(id: number): void {
  if (hovered === id) {
    hovered = undefined;
  }
  shown.set(shown.get().filter((notice) => notice.id !== id));
}

/** Removes a notice with its leaving transition; the last one closes the notification center instead. */
export function leaveNotice(id: number): void {
  const last = shown.get().every((notice) => notice.id === id || notice.leaving);
  shown.set(shown.get().map((notice) => (notice.id === id ? { ...notice, leaving: last ? "center" : "item" } : notice)));
  if (last) {
    closeCenter();
  }
  setTimeout(() => removeNotice(id), LEAVE_MS);
}

/** Whether the tab still shows the mark a notice reports. */
function markStands(mark: NoticeMark, tab: TabDescriptor | undefined): boolean {
  switch (mark) {
    case "finished":
      return tab?.finishedAt !== undefined;
    case "waiting":
      return tab?.waitingAt !== undefined;
    case "working":
      return tab !== undefined && isWorking(tab);
  }
}

/**
 * A notice with a `mark` lives as long as its tab's mark: gone once the tab is closed, its question
 * answered, its turn ended or its finished turn seen (a tab on screen is, `useTabMarks`).
 */
export function removeStaleNotices(tabs: Record<string, TabDescriptor[]>): void {
  for (const notice of shown.get()) {
    if (!notice.mark || notice.leaving || !notice.target) {
      continue;
    }
    const { ref, tabId } = notice.target;
    if (
      !markStands(
        notice.mark,
        tabs[refKeyOf(ref)]?.find((entry) => entry.tabId === tabId),
      )
    ) {
      leaveNotice(notice.id);
    }
  }
}

/**
 * The working sessions' entries in the notification center, one per tab with the spinner: no toast
 * and not reported (`report`), as a status is not a notice. Listed here, renamed with the tab and
 * ended by `removeStaleNotices` with the spinner.
 */
export function syncWorkingNotices(working: { target: TabRef; agentId: AgentId; message: string }[]): void {
  const wanted = new Map(working.map((entry) => [targetKey(entry.target), entry]));
  const listed = new Set<string>();
  for (const notice of shown.get()) {
    if (notice.mark !== "working" || notice.leaving) {
      continue;
    }
    const key = targetKey(notice.target);
    const entry = wanted.get(key);
    if (entry && notice.message !== entry.message) {
      shown.set(shown.get().map((current) => (current === notice ? { ...notice, message: entry.message } : current)));
    }
    listed.add(key);
  }
  const added = [...wanted]
    .filter(([key]) => !listed.has(key))
    .map(([, { target, agentId, message }]): ShownNotice => ({
      id: ++nextId,
      severity: "info",
      message,
      agentId,
      toast: false,
      read: seenInCenter(),
      target,
      mark: "working",
    }));
  if (added.length > 0) {
    shown.set([...shown.get(), ...added].slice(-CENTER_MAX));
  }
}

/** Whether the user can remove a notice from the notification center: not one that follows its tab's
 *  state (`mark`: a finished turn, a question, a working session). */
export function removable(notice: ShownNotice): boolean {
  return !notice.mark;
}

/** The marks left to right in the status bar's button and top to bottom in the notification center. */
export const MARK_ORDER: readonly NoticeMark[] = ["working", "waiting", "finished"];

/**
 * The notification center's order: the notices that follow their tab's state first, in
 * `MARK_ORDER`, then the rest; newest first within each.
 */
export function centerOrder(notices: readonly ShownNotice[]): ShownNotice[] {
  const rank = (notice: ShownNotice): number => (notice.mark ? MARK_ORDER.indexOf(notice.mark) : MARK_ORDER.length);
  return [...notices].reverse().sort((a, b) => rank(a) - rank(b));
}

export function clearNotices(): void {
  hovered = undefined;
  // The center fades out whole, the notices in it; one arriving meanwhile stays.
  const cleared = new Set(
    shown
      .get()
      .filter(removable)
      .map((notice) => notice.id),
  );
  closeCenter(() => shown.set(shown.get().filter((notice) => !cleared.has(notice.id))));
}

/** What a click on a notice opens, in a toast and in the notification center alike. */
export interface NoticeOpeners {
  /** Shows the tab a notice is about. */
  onShowTab: (ref: ProjectRef, tabId: string) => void;
  /** Opens the issue or change request a notice is about in its tab (`Notice.opens`). */
  onOpenTracked: (projectId: string, tracked: TrackedRef) => void;
}

/** A click on `notice`: the tab it is about shown, else its issue or change request opened; none for
 *  a notice about neither. */
export function noticeOpen(notice: ShownNotice, { onShowTab, onOpenTracked }: NoticeOpeners): (() => void) | undefined {
  const { target, opens } = notice;
  return target ? () => onShowTab(target.ref, target.tabId) : opens ? () => onOpenTracked(opens.projectId, opens.tracked) : undefined;
}

/** A notice's box, in a toast and in the notification center alike: its severity and, for a turn's
 *  notice (`agentId`), `session`. */
export function noticeClass(notice: ShownNotice): string {
  return `notice ${notice.severity}${notice.agentId ? " session" : ""}`;
}

/**
 * A notice's icon, title, message, buttons (`children`) and progress bar, in a toast and in the
 * notification center alike. A turn's notice (`agentId`) is one line there: its mark, the message and,
 * at the right edge, the agent's icon in a button's place, the mark saying what the title would.
 */
export function NoticeBody({ notice, children }: { notice: ShownNotice; children?: ReactNode }) {
  return (
    <>
      {notice.mark ? (
        <TabMark kind={notice.mark} className="notice-icon" />
      ) : (
        <SeverityIcon className="notice-icon" severity={notice.severity} />
      )}
      <span className="notice-text">
        {notice.title && !notice.agentId && <span className="notice-title">{notice.title}</span>}
        <span className="notice-message">
          <LinkedMessage message={notice.message} />
        </span>
      </span>
      <span className="toolbar">
        {notice.agentId && (
          <span className="status-icon">
            <AgentIcon agentId={notice.agentId} />
          </span>
        )}
        {children}
      </span>
      {notice.progress && (
        <span className="notice-progress">
          {notice.progress.fraction === null ? (
            <ProgressBar />
          ) : (
            <span className="notice-progress-fill" style={{ width: `${notice.progress.fraction * 100}%` }} />
          )}
        </span>
      )}
    </>
  );
}

/** The urls a notice's message links: only those written out with what `shell:open-url` opens, http,
 *  https and mailto, so a file name or `git@host` stays words. */
const urls = new LinkifyIt({ fuzzyLink: false, fuzzyEmail: false }).add("ftp:", null).add("//", null);

/** `message` with each url in it opening its page in the browser. */
function LinkedMessage({ message }: { message: string }) {
  const matches = urls.match(message);
  if (!matches) {
    return message;
  }
  return matches.map((match, index) => (
    <Fragment key={match.index}>
      {message.slice(index === 0 ? 0 : matches[index - 1].lastIndex, match.index)}
      <a
        className="notice-link"
        href={match.url}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          void window.tet.shell.openUrl(match.url);
        }}
      >
        {match.text}
      </a>
      {index === matches.length - 1 && message.slice(match.lastIndex)}
    </Fragment>
  ));
}

/**
 * Stacked in the bottom right corner, newest at the bottom, removed by their X. A click on one opens
 * what it is about as in the notification center (`noticeOpen`) and takes its toast down, the entry
 * staying in the center. Inside the dialog on top while one is up (`useTopDialog`): outside it they
 * would lie under its dim, inert. None while the notification center is open, which lists them.
 */
export const Notices = memo(function Notices(openers: NoticeOpeners) {
  const notices = useStore(shown).filter((notice) => notice.toast);
  const open = useStore(centerOpen);
  const dialog = useTopDialog();
  if (notices.length === 0 || open) {
    return null;
  }
  const stack = (
    <div className="notices">
      {notices.map((notice) => {
        const openNotice = noticeOpen(notice, openers);
        return (
          <div key={notice.id} className={`notice-item${notice.leaving || notice.dismissing ? " leaving" : ""}`}>
            <div
              className={`${noticeClass(notice)}${openNotice ? " clickable" : ""}`}
              onMouseEnter={() => (hovered = notice.id)}
              onMouseLeave={() => (hovered = undefined)}
              onClick={
                openNotice
                  ? () => {
                      dismissNotice(notice.id);
                      openNotice();
                    }
                  : undefined
              }
            >
              <NoticeBody notice={notice}>
                {notice.link && <CopyLinkButton url={notice.link} />}
                <button
                  type="button"
                  className="icon-button"
                  title={removable(notice) && !notice.progress ? "Remove" : "Dismiss"}
                  onClick={(event) => {
                    event.stopPropagation();
                    if (removable(notice) && !notice.progress) {
                      leaveNotice(notice.id);
                    } else {
                      dismissNotice(notice.id);
                    }
                  }}
                >
                  <CloseIcon />
                </button>
              </NoticeBody>
            </div>
          </div>
        );
      })}
    </div>
  );
  return dialog ? createPortal(stack, dialog) : stack;
});
