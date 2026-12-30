import type { ActionResult } from "../../../shared/types/action";
import type { AgentId } from "../../../shared/types/agents";
import {
  isChangeRequest,
  isTimeRemoval,
  type ChangeRequestDetail,
  type ChecksState,
  type TrackedChange,
  type TrackedDetail,
  type TrackedField,
  type TrackedFieldValue,
  type TrackedKind,
  type TrackedOption,
  type TrackedRef,
  type TrackedRow,
} from "../../../shared/types/providers";
import { toBase64 } from "../../ui/base64";
import { refusal } from "../../ui/dialog/Dialog";
import { notify, notifying } from "../../ui/Notices";
import { isMarkdown } from "../diff-highlight";
import type { TrackedActions } from "./tracked-actions";
import { keepTitle } from "./tracked-titles";
import { openFile, revealTracked, sendTrackedToAgent, trackedChanged, trackedGone } from "../editor-tab";
import { allViews, disposed, publish, stale, viewOf, type EditorView } from "../editor-views";
import { keepSeen } from "./tracked-seen";

/**
 * What an issue's or change request's tab does, on its view outside React (`editor-views.ts`,
 * which reads it into the tab): reading it again, writing to its host, and showing a change ahead
 * of the host's answer.
 */

/** For the text of tab `tabId`'s issue or change request (`loadProjectTrackedImage`). */
export function loadTrackedImage(tabId: string, source: string): Promise<string | undefined> {
  const view = viewOf(tabId);
  return loadProjectTrackedImage(view?.ref.projectId, view?.snapshot.tracked?.kind ?? "issue", source);
}

/** An image of the text of a project's issue or change request, an issue yet to be made too: through
 *  the account where it takes the token, else a web image as a preview's. A text of no project has
 *  web images alone. */
export async function loadProjectTrackedImage(
  projectId: string | undefined,
  kind: TrackedKind,
  source: string,
): Promise<string | undefined> {
  const image = projectId === undefined ? null : await window.tet.tracked.image(projectId, kind, source);
  if (image !== null) {
    return image;
  }
  return /^https:/i.test(source) ? ((await window.tet.shell.fetchImage(source)) ?? undefined) : undefined;
}

/** Any other link of the text of tab `tabId`'s issue (`openProjectIssueLink`); a change request's
 *  opens in the browser, as it saves no upload. */
export function openTrackedLink(tabId: string, url: string): void {
  const view = viewOf(tabId);
  if (view?.snapshot.tracked?.kind === "change-request") {
    void window.tet.shell.openUrl(url);
    return;
  }
  void openProjectIssueLink(view?.ref.projectId, url);
}

/** `openTrackedLink` for the text of a project's issue, one yet to be made too: an upload the account
 *  reads is saved where the user picks, the rest open in the browser. */
export async function openProjectIssueLink(projectId: string | undefined, url: string): Promise<void> {
  const saved = projectId === undefined ? { upload: false } : await window.tet.issues.saveUpload(projectId, url);
  if (saved.error !== undefined) {
    notify("error", saved.error);
  } else if (!saved.upload) {
    void window.tet.shell.openUrl(url);
  }
}

/** Opens an issue linked to tab `tabId`'s change request in the preview tab of the repository or
 *  worktree. */
export function openLinkedIssue(tabId: string, number: number): void {
  const view = viewOf(tabId);
  if (view) {
    revealTracked(view.ref, { kind: "issue", number });
  }
}

/** Opens a file of tab `tabId`'s repository or worktree that a link of its issue's text leads to. */
export function openTrackedFile(tabId: string, path: string): void {
  const view = viewOf(tabId);
  if (view) {
    openFile(view.ref, path, isMarkdown(path));
  }
}

/** Runs a write to the tracker under the tab's progress bar, however many overlap. */
export async function underTrackedBar<T>(view: EditorView, work: () => Promise<T>): Promise<T> {
  view.trackedWork = (view.trackedWork ?? 0) + 1;
  publish(view, { saving: true });
  try {
    return await work();
  } finally {
    view.trackedWork -= 1;
    if (view.trackedWork === 0 && !disposed(view)) {
      publish(view, { saving: false });
    }
  }
}

export function trackedTab(tabId: string): { view: EditorView; tracked: TrackedRef } | undefined {
  const view = viewOf(tabId);
  const tracked = view?.snapshot.tracked;
  return view && tracked ? { view, tracked } : undefined;
}

const MOVED_ON = "The tab shows something else now, so nothing was changed";

/** Whether the tab still shows what a question was asked about: while it was open, a preview tab may
 *  have been given another issue. */
function stillShows(tabId: string, asked: TrackedRef | undefined): boolean {
  const shown = trackedTab(tabId)?.tracked;
  return shown !== undefined && shown.kind === asked?.kind && shown.number === asked.number;
}

/** Reads the issue's tab afresh from the tracker, what it shows standing until the answer lands. It
 *  reads once the changes on their way are through, and again if one overtakes the answer, or it
 *  would take back what the tab already shows. Never awaited from within `trackedWrites`, which it
 *  waits for. */
export async function reloadTracked(tabId: string): Promise<void> {
  const tab = trackedTab(tabId);
  if (!tab) {
    return;
  }
  const { view, tracked } = tab;
  const seq = view.readSeq;
  publish(view, { loading: true });
  await view.trackedWrites;
  if (stale(view, seq)) {
    return;
  }
  const edits = view.trackedEdits;
  const { detail, markdown, error } = await window.tet.tracked.read(view.ref.projectId, tracked);
  if (stale(view, seq)) {
    return;
  }
  if (view.trackedEdits !== edits) {
    await view.trackedWrites;
    return reloadTracked(tabId);
  }
  const file = view.snapshot.file;
  const standing = view.trackedRefused ? view.trackedBefore : undefined;
  view.trackedBefore = undefined;
  view.trackedRefused = undefined;
  publish(view, {
    loading: false,
    trackedDetail: detail ?? standing ?? view.snapshot.trackedDetail,
    // Clears what an earlier read failed with, so that the tab shows the issue again.
    file: file && detail ? { ...file, content: markdown ?? file.content, error: undefined } : file,
  });
  if (!detail) {
    notify("error", error ?? `Could not read ${tracked.kind} ${tracked.number}`);
  }
}

/** Undefined for an issue's. */
export function checksOf(read: TrackedDetail): ChecksState | undefined {
  return isChangeRequest(read) ? read.checks : undefined;
}

/** Keeps the tab's issue or change request as seen as the tab has read it, a change request's
 *  checks with it (`keepSeen`). */
export function markTrackedSeen(tabId: string): void {
  const tab = trackedTab(tabId);
  const read = tab?.view.snapshot.trackedDetail;
  if (tab && read) {
    keepSeen(tab.view.ref.projectId, tab.tracked, read.updatedAt, checksOf(read) === "failed");
  }
}

/** The project whose session the tab's side column shows. */
export function trackedProjectOf(tabId: string): string | undefined {
  return trackedTab(tabId)?.view.ref.projectId;
}

/** Sends the tab's issue or change request to a new tab of the agent. */
export function sendTabTrackedToAgent(tabId: string, agentId: AgentId): void {
  const tab = trackedTab(tabId);
  if (tab) {
    void sendTrackedToAgent(tab.view.ref, tab.tracked, agentId);
  }
}

/** The project's tabs open on one of the kind, with its number and what the tab has read of it. */
export function trackedTabsOf(kind: TrackedKind, projectId: string): { tabId: string; number: number; read: TrackedDetail | undefined }[] {
  return allViews().flatMap(({ tabId, ref, snapshot }) => {
    const { tracked } = snapshot;
    return ref.projectId === projectId && tracked?.kind === kind ? [{ tabId, number: tracked.number, read: snapshot.trackedDetail }] : [];
  });
}

/** Every tab of the kind, or those of one `number`. */
export function reloadTrackedTabs(kind: TrackedKind, projectId: string, number?: number): void {
  for (const tab of trackedTabsOf(kind, projectId)) {
    if (number === undefined || tab.number === number) {
      void reloadTracked(tab.tabId);
    }
  }
}

function deleteOnTracker(projectId: string, { kind, number }: TrackedRef): Promise<ActionResult> {
  return (kind === "issue" ? window.tet.issues : window.tet.changeRequests).delete(projectId, number);
}

/** What the menu of a section's row does, through the section's own `write` (`useTrackedList`). The tabs
 *  are read again here: a change can take the row out of the list's filter. */
export function listedTrackedActions(
  projectId: string,
  tracked: TrackedRef,
  write: (action: () => Promise<ActionResult>) => Promise<ActionResult>,
): Pick<TrackedActions, "update" | "rename" | "deleteTracked"> {
  const change = async (parts: TrackedChange): Promise<string | undefined> => {
    const result = await write(() => window.tet.tracked.update(projectId, tracked, parts));
    if (result.ok) {
      reloadTrackedTabs(tracked.kind, projectId, tracked.number);
    }
    return refusal(result);
  };
  return {
    update: notifying(change),
    rename: (title) => change({ title }),
    deleteTracked: async () => {
      const result = await write(() => deleteOnTracker(projectId, tracked));
      if (result.ok) {
        trackedGone(projectId, tracked);
      } else {
        notify("error", result.error);
      }
    },
  };
}

/** Reads again every tab of the project whose issue or change request `rows` lists as changed since
 *  the tab read it, or with its checks standing otherwise. One not listed stays as it is. */
export function reloadChangedTabs(kind: TrackedKind, projectId: string, rows: (TrackedRow & { checks?: ChecksState })[]): void {
  for (const { number, title } of rows) {
    keepTitle(projectId, { kind, number }, title);
  }
  for (const { tabId, number, read } of trackedTabsOf(kind, projectId)) {
    const listed = rows.find((candidate) => candidate.number === number);
    if (read && listed && (listed.updatedAt !== read.updatedAt || listed.checks !== checksOf(read))) {
      void reloadTracked(tabId);
    }
  }
}

/** A write to the tab's issue or change request under its bar, the tab reading it again once it went
 *  through; false, with a notice, when refused. Nothing its section's rows show changes by it. */
export async function writeTracked(
  tabId: string,
  write: (projectId: string, tracked: TrackedRef) => Promise<ActionResult>,
): Promise<boolean> {
  const tab = trackedTab(tabId);
  if (!tab) {
    return false;
  }
  const result = await underTrackedBar(tab.view, () => write(tab.view.ref.projectId, tab.tracked));
  if (!result.ok) {
    notify("error", result.error);
    return false;
  }
  await reloadTracked(tabId);
  return true;
}

export function commentOnTracked(tabId: string, body: string, internal: boolean): Promise<boolean> {
  return writeTracked(tabId, (projectId, tracked) => window.tet.tracked.comment(projectId, tracked, body, internal));
}

export function editTrackedComment(tabId: string, id: string, body: string): Promise<boolean> {
  return writeTracked(tabId, (projectId, { kind }) => window.tet.tracked.editComment(projectId, kind, id, body));
}

export async function deleteTrackedComment(tabId: string, id: string): Promise<void> {
  await writeTracked(tabId, (projectId, { kind }) => window.tet.tracked.deleteComment(projectId, kind, id));
}

/** Approved as the account's user (`writeTracked`). */
export async function approveChangeRequest(tabId: string): Promise<void> {
  await writeTracked(tabId, (projectId, { number }) => window.tet.changeRequests.approve(projectId, number));
}

/** Merged by the repository's own method, or set to be once its checks passed (`writeTracked`); its
 *  section reads it again. */
export async function mergeChangeRequest(tabId: string, asked: TrackedRef | undefined, whenChecksPass: boolean): Promise<void> {
  if (!stillShows(tabId, asked)) {
    notify("warning", MOVED_ON);
    return;
  }
  const projectId = trackedTab(tabId)?.view.ref.projectId;
  const merged = await writeTracked(tabId, (project, { number }) => window.tet.changeRequests.merge(project, number, whenChecksPass));
  if (merged && projectId !== undefined) {
    trackedChanged("change-request", projectId);
  }
}

/** Deletes the tab's issue or change request and closes its tabs, or a notice when refused. */
export async function deleteTracked(tabId: string, asked: TrackedRef | undefined): Promise<void> {
  const tab = trackedTab(tabId);
  if (!tab) {
    return;
  }
  if (!stillShows(tabId, asked)) {
    notify("warning", MOVED_ON);
    return;
  }
  const { projectId } = tab.view.ref;
  const { tracked } = tab;
  const result = await underTrackedBar(tab.view, () => deleteOnTracker(projectId, tracked));
  if (!result.ok) {
    notify("error", result.error);
    return;
  }
  trackedChanged(tracked.kind, projectId);
  trackedGone(projectId, tracked);
}

/** Undefined, with a notice, when the tracker cannot say. */
export async function trackedFieldOptions(tabId: string, fieldId: string): Promise<TrackedOption[] | undefined> {
  const tab = trackedTab(tabId);
  if (!tab) {
    return undefined;
  }
  const { options, error } = await window.tet.tracked.fieldOptions(tab.view.ref.projectId, tab.tracked, fieldId);
  if (options === undefined) {
    notify("error", error ?? "Could not read the options");
  }
  return options;
}

/** Uploads a file to the tab's tracker and answers the Markdown that shows it; undefined, with a
 *  notice, when refused. */
export async function uploadIssueFile(tabId: string, file: File): Promise<string | undefined> {
  const view = viewOf(tabId);
  if (!view) {
    return undefined;
  }
  // A pasted image comes without a name of its own.
  const name = file.name || `pasted-${Date.now()}.${file.type.split("/")[1] ?? "bin"}`;
  const data = toBase64(await file.arrayBuffer());
  const { markdown, error } = await underTrackedBar(view, () => window.tet.issues.upload(view.ref.projectId, name, data));
  if (markdown === undefined) {
    notify("error", error ?? `Could not upload ${name}`);
  }
  return markdown;
}

/** Changes the tab's issue: `show` shown at once, `write` run after the writes before it, and the
 *  issue read back from the tracker once the last of them is through. Answers what the tracker
 *  refused. */
export async function changeTracked(
  tabId: string,
  show: (detail: TrackedDetail) => TrackedDetail,
  write: (projectId: string, tracked: TrackedRef) => Promise<ActionResult>,
): Promise<string | undefined> {
  const tab = trackedTab(tabId);
  const detail = tab?.view.snapshot.trackedDetail;
  if (!tab || !detail) {
    return undefined;
  }
  const { view, tracked } = tab;
  if (view.trackedBefore?.url !== detail.url) {
    // The first since the last read, or one left by what a preview tab showed before.
    view.trackedBefore = detail;
    view.trackedRefused = undefined;
  }
  publish(view, { trackedDetail: show(detail) });
  const edit = (view.trackedEdits ?? 0) + 1;
  view.trackedEdits = edit;
  const { projectId } = view.ref;
  const previous = view.trackedWrites ?? Promise.resolve();
  const written = underTrackedBar(view, async () => {
    await previous;
    const result = await write(projectId, tracked);
    if (result.ok) {
      trackedChanged(tracked.kind, projectId);
    } else {
      view.trackedRefused = true;
    }
    if (view.trackedEdits === edit) {
      void reloadTracked(tabId);
    }
    return refusal(result);
  });
  view.trackedWrites = written;
  return await written;
}

/** The issue or change request with a change of its own parts shown; a change request's state, beside
 *  `open`, takes it too. */
export function withChange(detail: TrackedDetail, change: TrackedChange): TrackedDetail {
  const changed = {
    ...detail,
    title: change.title ?? detail.title,
    description: change.description ?? detail.description,
    open: change.state === undefined ? detail.open : change.state === "open",
  };
  if (!isChangeRequest(changed) || change.state === undefined) {
    return changed;
  }
  const request: ChangeRequestDetail = { ...changed, state: change.state };
  return request;
}

/** The field as it reads once set to `value`; a timelog's new entry and total are left to the read
 *  back. */
export function withValue(field: TrackedField, value: TrackedFieldValue): TrackedField {
  switch (field.kind) {
    case "pick":
      return { ...field, value: value as string[] };
    case "flag":
      return { ...field, value: value as boolean };
    case "timelog":
      return isTimeRemoval(value) ? { ...field, entries: field.entries.filter((entry) => entry.id !== value.remove) } : field;
    case "text":
    case "date":
    case "duration":
      return { ...field, value: (value as string | null) ?? undefined };
    case "number":
      return { ...field, value: (value as number | null) ?? undefined };
  }
}

/** Answers what the tracker refused (`changeTracked`). */
export function changeParts(tabId: string, change: TrackedChange): Promise<string | undefined> {
  return changeTracked(
    tabId,
    (detail) => withChange(detail, change),
    (projectId, tracked) => window.tet.tracked.update(projectId, tracked, change),
  );
}

/** `changeParts`, with a notice if the tracker refuses. */
export function updateTracked(tabId: string, change: TrackedChange, asked?: TrackedRef): void {
  if (asked && !stillShows(tabId, asked)) {
    notify("warning", MOVED_ON);
    return;
  }
  notifying(changeParts)(tabId, change);
}

/** Answers what the tracker refused (`changeParts`). */
export function renameTracked(tabId: string, asked: TrackedRef | undefined, title: string): Promise<string | undefined> {
  return stillShows(tabId, asked) ? changeParts(tabId, { title }) : Promise.resolve(MOVED_ON);
}

/** False, with a notice, when the tracker refuses, so what was typed stays. */
export async function describeTracked(tabId: string, description: string): Promise<boolean> {
  const refused = await changeParts(tabId, { description });
  if (refused !== undefined) {
    notify("error", refused);
  }
  return refused === undefined;
}

/** Answers what the tracker refused (`changeTracked`). */
export function editTrackedField(tabId: string, fieldId: string, value: TrackedFieldValue): Promise<string | undefined> {
  return changeTracked(
    tabId,
    (detail) => ({ ...detail, fields: detail.fields.map((field) => (field.id === fieldId ? withValue(field, value) : field)) }),
    (projectId, tracked) => window.tet.tracked.setField(projectId, tracked, fieldId, value),
  );
}

/** `editTrackedField`, with a notice if the tracker refuses. */
export function setTrackedField(tabId: string, fieldId: string, value: TrackedFieldValue): void {
  notifying(editTrackedField)(tabId, fieldId, value);
}
