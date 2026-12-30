import type { editor as MonacoEditor } from "monaco-editor";
import { onRefClosed } from "../ref-lifetime";
import { refKeyOf } from "../../shared/types/project";
import { MISSING_MTIME_MS, type FileContent } from "../../shared/types/files";
import type { ProjectRef } from "../../shared/types/project";
import type { TrackedDetail, TrackedRef } from "../../shared/types/providers";
import { confirmed, confirmedFollowUp } from "../ui/dialog/Dialog";
import { layoutChoice, layoutFlag } from "../ui/layout-storage";
import { named } from "../ui/named";
import { notify } from "../ui/Notices";
import { annotateEditor, dropAnnotatedTab, hideAnnotations, showAnnotations } from "./annotate-views";
import { isMarkdown, languageForPath, subscribeHighlightTheme } from "./diff-highlight";
import { diffEditorOptions, editorOptions, ensureLanguage, loadMonaco, type Monaco } from "./editor";
import { parseKeyCombo, resolveKeybindings } from "./keybindings";
import type { BlockMarks } from "./block-marks";
import {
  blockMarksOf,
  createMarkdownPreview,
  lineAtScroll,
  renderMarkdown,
  resolveLink,
  scrollToLine,
  type ColoredBlocks,
} from "./markdown";
import type { CommitSide, EditorEntry, EditorReveal, MarkdownPreviewMode, OpenEditor } from "./editor-tab";
import { inWorkingTree, MARKDOWN_PREVIEW_MODES, openFile } from "./editor-tab";
import { contactTitle, keepContactTitle } from "./contact/use-contacts";
import { keepTitle, knownTitle } from "./tracked/tracked-titles";
import { editorFontFamily } from "../themes/theme-colors";

/**
 * Each editor tab's editor, outside React like the xterms (`terminal-views.ts`): monaco's element,
 * the diff editor and the file, one set per tab (`editor-tab.ts`), and a Markdown file's preview
 * beside it. The elements follow a tab moved between panes, so an edit survives the move, where
 * React would rebuild the editor.
 *
 * A tab holds two editors, as VS Code has two editor kinds: monaco's diff editor against HEAD, and
 * a plain one for the file alone (`showDiff`). Both share the modified model, so the edit, its
 * undo stack and the dirty mark carry over; each is built the first time its side is shown, and
 * the one off screen keeps its box (`applyMode`).
 */

/** Typing re-renders the Markdown preview once it pauses: each render parses, sanitizes and colors
 *  the whole file. */
const MARKDOWN_PREVIEW_RENDER_DELAY_MS = 150;
/** How long a scroll one side drove may echo back from the other, which must not then drive it
 *  again. */
const SCROLL_ECHO_MS = 150;
/** A render while typing shows only images already loaded; a new source, likely half typed, is
 *  asked for once typing has stopped this long. */
const MARKDOWN_PREVIEW_IMAGE_DELAY_MS = 1000;

/**
 * How a Markdown file opens: the user's last answer, for every tab and the next start. A layout
 * key, like the Markdown preview's width (`markdown-preview`): it describes the window, not a
 * repository.
 */
const markdownPreviewByDefault = layoutChoice("markdown-preview.mode", MARKDOWN_PREVIEW_MODES, "off");
/** Whether a diff opens side by side, and with its unchanged regions collapsed: the last answer, as
 *  the Markdown preview's. */
const diffDefaults = {
  sideBySide: layoutFlag("diff.side-by-side"),
  unchangedCollapsed: layoutFlag("diff.unchanged-collapsed"),
};

/** How a diff is laid out (`setDiffOption`). */
export type DiffOption = keyof typeof diffDefaults;

/** Replaced whole on every change — `useSyncExternalStore` compares identity. */
export interface EditorSnapshot {
  path: string;
  /** Null while the read is in flight. */
  file: FileContent | null;
  loading: boolean;
  /** Monaco, a grammar or the editor loading. */
  building: boolean;
  saving: boolean;
  /** Unsaved edits: a file's, or an issue's text or a contact's message not yet sent
   *  (`setTrackedDraft`), which has no save. Asked before the tab goes. */
  dirty: boolean;
  /** The tab the next file replaces — until kept, which the first edit does (VS Code). */
  preview: boolean;
  /** The file against HEAD in the diff editor; off shows it in the plain one (`showDiff`). What is
   *  on screen is `diffShown`. */
  diff: boolean;
  /** The rendered file beside the editor (VS Code's "Open Preview to the Side") or alone, for a
   *  Markdown file, as the user last left it (`markdownPreviewByDefault`). */
  markdownPreview: MarkdownPreviewMode;
  /** The diff in two columns instead of one (`setDiffOption`), as the user last left it. */
  sideBySide: boolean;
  /** The diff's unchanged regions collapsed (`setDiffOption`), as the user last left it. */
  unchangedCollapsed: boolean;
  /** A Graph diff: the file at this commit, which nothing outside the tab changes. */
  commit?: CommitSide;
  /** An issue or change request, which no change of the repository touches. */
  tracked?: TrackedRef;
  /** A contact, which its tab draws from the contacts' store alone (`ContactView`). */
  contact?: number;
  /** What its tab draws (`TrackedView`), once read: an issue's, or a change request's
   *  (`isChangeRequest`). */
  trackedDetail?: TrackedDetail;
}

type DiffState = Pick<EditorSnapshot, "diff" | "file" | "dirty">;

/** It has a HEAD side (`FileContent.head`), or unsaved edits. */
export function hasChanges({ file, dirty }: Pick<EditorSnapshot, "file" | "dirty">): boolean {
  return Boolean(file?.head) || dirty;
}

/** Switched on, and the file has changes. Without any the plain editor shows, the switch kept, so
 *  the diff comes back once there are. */
export function diffShown(snapshot: DiffState): boolean {
  return snapshot.diff && hasChanges(snapshot);
}

/** Whether a Markdown preview beside the editor is withheld: a diff shows the changes, not the
 *  result. Its toggle, shortcut and menu entry are then disabled, as must be any preview added
 *  later. The preview's own setting stays, so it shows again once the diff is off. */
export function previewWithheld(snapshot: DiffState): boolean {
  return diffShown(snapshot);
}

/** A placeholder, the image view, or the editor. */
type EditorKind = "loading" | "error" | "image" | "binary" | "tooLarge" | "text";

/** A Markdown file's preview (`markdown.ts`), made the first time it is shown. */
interface MarkdownPreviewView {
  /** Moved between containers like the editor's host, never rendered by React. */
  scroller: HTMLDivElement;
  /** In the scroller's shadow root; what a render replaces. */
  body: HTMLDivElement;
  /** The images the file shows, by repository path or URL, until the file or its version changes.
   *  One that loaded nothing is not kept: it may be there next time. */
  images: Map<string, Promise<string | undefined>>;
  /** Its last render's code blocks, handed to the next (`ColoredBlocks`). */
  colored: ColoredBlocks;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** Bumped by every render: one overtaken is dropped. */
  renderSeq: number;
  /** Which side last set a scroll position, and when (`echoing`). */
  scrolledBy: { side: "editor" | "preview"; at: number } | undefined;
  /** Where its blocks lie, until a render or a resize (`scheduleFollow` reads it on every scroll). */
  marks: BlockMarks;
  /** Invalidates `marks` when the preview changes size: images arriving, the pane resizing. */
  resizes: ResizeObserver;
  /** The animation frame each side's follow waits for: scroll events in one frame make one. */
  frames: { editor?: number; preview?: number };
}

export interface EditorView {
  ref: ProjectRef;
  tabId: string;
  /** The diff editor's element and the plain editor's, stacked in the tab's frame and moved
   *  between containers together; never rendered by React. */
  host: HTMLDivElement;
  plainHost: HTMLDivElement;
  diffEditor: MonacoEditor.IStandaloneDiffEditor | null;
  plainEditor: MonacoEditor.IStandaloneCodeEditor | null;
  /** Shared by every file opened while that editor builds. */
  buildingDiff: Promise<MonacoEditor.IStandaloneDiffEditor | null> | null;
  buildingPlain: Promise<MonacoEditor.IStandaloneCodeEditor | null> | null;
  models: { original: MonacoEditor.ITextModel; modified: MonacoEditor.ITextModel } | null;
  /** The modified model's version at the last load or save; any other is dirty. */
  savedVersionId: number;
  /** An outside change is being folded in: its content event is no edit. */
  reloading: boolean;
  markdownView: MarkdownPreviewView | null;
  /** Bumped by every open (and a re-read that builds the models): a read overtaken is dropped. */
  readSeq: number;
  /** The issue's last change on its way: each sets a whole list, so they go in the order made. */
  trackedWrites?: Promise<unknown>;
  /** Bumped by every change shown ahead of the tracker: a read begun before it knows nothing of it. */
  trackedEdits?: number;
  /** What the tracker last answered, while changes shown ahead of it are not read back. */
  trackedBefore?: TrackedDetail;
  /** The tracker refused one of those changes: `trackedBefore` stands where it cannot be read again. */
  trackedRefused?: boolean;
  /** What the tab is writing to the tracker now, its pane's bar running meanwhile. */
  trackedWork?: number;
  /** The boxes of the issue or contact holding text not yet sent, by a key each (`setTrackedDraft`). */
  trackedDrafts?: Set<string>;
  /** Bumped by every save that reached disk: an older re-read must not restore the replaced text
   *  and mtime as clean. */
  saves: number;
  /** A newer read of the file than the tab holds, kept while its edits keep it out: what a save
   *  asks before overwriting, and what the tab shows once undone to clean (`foldIn`). */
  onDisk: FileContent | undefined;
  /** HEAD and status as App last reported them, once acted on. */
  version: string | undefined;
  /** A report that came while the open's read was in flight, applied when it lands. */
  pendingVersion: string | undefined;
  /** A match to select, kept until there is a model to select it in (`applyReveal`). */
  pendingReveal: EditorReveal | undefined;
  /** A restored tab's cursor, scroll and folds, kept until there is a model to put them on
   *  (`applyViewState`), and handed back meanwhile (`editorEntry`). */
  pendingViewState: MonacoEditor.ICodeEditorViewState | undefined;
  snapshot: EditorSnapshot;
}

/** By tab id. */
const views = new Map<string, EditorView>();

/** The view of tab `tabId`, for the actions in tracked/tracked-views.ts. */
export function viewOf(tabId: string): EditorView | undefined {
  return views.get(tabId);
}

/** Every tab's view, for the same. */
export function allViews(): EditorView[] {
  return [...views.values()];
}
/** By tab: a host subscribes before its file was read. */
const tabListeners = new Map<string, Set<() => void>>();
/** By repository or worktree: a pane's progress bar is about every editor tab it holds. */
const refListeners = new Map<string, Set<() => void>>();

/** A tab with no editor yet — one instance, so it compares equal. */
const CLOSED: EditorSnapshot = {
  path: "",
  file: null,
  loading: false,
  building: false,
  saving: false,
  dirty: false,
  preview: false,
  diff: true,
  markdownPreview: "off",
  sideBySide: false,
  unchangedCollapsed: false,
};

// Shiki's colors are fixed at render.
subscribeHighlightTheme(() => views.forEach((view) => renderMarkdownPreview(view, 0)));

export function editorKind(file: FileContent | null): EditorKind {
  if (!file) {
    return "loading";
  }
  if (file.error) {
    return "error";
  }
  if (file.image || file.head?.image) {
    return "image";
  }
  if (file.binary || file.head?.binary) {
    return "binary";
  }
  return file.tooLarge ? "tooLarge" : "text";
}

/** Nothing to save: a file that is gone, one there is no editor for, or one a save would damage. */
export function isReadOnly(file: FileContent | null): boolean {
  return Boolean(
    file?.readOnly || file?.deleted || file?.binary || file?.extracted || file?.otherEncoding || file?.tooLarge || file?.error,
  );
}

function subscribe(map: Map<string, Set<() => void>>, key: string, listener: () => void): () => void {
  let set = map.get(key);
  if (!set) {
    set = new Set();
    map.set(key, set);
  }
  set.add(listener);
  return () => set.delete(listener);
}

export function subscribeEditor(tabId: string, listener: () => void): () => void {
  return subscribe(tabListeners, tabId, listener);
}

/** Fires for any of the repository's or worktree's editor tabs. */
export function subscribeRefEditors(ref: ProjectRef, listener: () => void): () => void {
  return subscribe(refListeners, refKeyOf(ref), listener);
}

/** The code editor on screen: the diff editor's modified side, or the plain one. Null until the
 *  side in the snapshot has been built. */
function activeEditor(view: EditorView): MonacoEditor.IStandaloneCodeEditor | null {
  return (diffShown(view.snapshot) ? view.diffEditor?.getModifiedEditor() : view.plainEditor) ?? null;
}

/** Shows the editor the tab's snapshot asks for and hides the other, both keeping their box. */
function applyMode(view: EditorView): void {
  const shown = diffShown(view.snapshot);
  view.host.classList.toggle("hidden", !shown);
  view.plainHost.classList.toggle("hidden", shown);
}

/** Both editors carry the tab's models, so the one off screen is ready for the switch. */
function setModels(view: EditorView, models: EditorView["models"]): void {
  view.diffEditor?.setModel(models);
  view.plainEditor?.setModel(models?.modified ?? null);
}

/** Selects the match a search result opened the file at, once its model is in an editor. Centred
 *  only where it is off screen, as monaco does for a find match. */
function applyReveal(view: EditorView): void {
  const reveal = view.pendingReveal;
  const editor = activeEditor(view);
  if (!reveal || !editor) {
    return;
  }
  view.pendingReveal = undefined;
  editor.setSelection({
    startLineNumber: reveal.line,
    startColumn: reveal.column,
    endLineNumber: reveal.line,
    endColumn: reveal.column + reveal.length,
  });
  editor.revealLineInCenterIfOutsideViewport(reveal.line);
}

/** Puts a restored tab's view back once its model is in an editor; a match to reveal, applied
 *  after, outranks it. */
function applyViewState(view: EditorView): void {
  const state = view.pendingViewState;
  const editor = activeEditor(view);
  if (!state || !editor) {
    return;
  }
  view.pendingViewState = undefined;
  editor.restoreViewState(state);
}

/** The title of the tab's issue or change request: as the tab read it, until then as last known. */
export function trackedTopic(tabId: string): string | undefined {
  const view = views.get(tabId);
  const { tracked, trackedDetail } = view?.snapshot ?? CLOSED;
  return trackedDetail?.title ?? (view && tracked && knownTitle(view.ref.projectId, tracked));
}

/** What a restart brings back of the tab; its view state is the editor's own, or the one it was
 *  restored with and has yet to show. */
export function editorEntry(tabId: string): EditorEntry | undefined {
  const view = views.get(tabId);
  if (!view) {
    return undefined;
  }
  const { path, commit, tracked, contact, preview, diff, markdownPreview } = view.snapshot;
  const viewState = view.pendingViewState ?? (view.models && activeEditor(view)?.saveViewState()) ?? undefined;
  const title = contact !== undefined ? contactTitle(contact) : trackedTopic(tabId);
  return { path, commit, tracked, contact, title, preview, diff, markdownPreview, viewState };
}

/** A match in a tab already open (`App.openEditor`), which needs no new read. */
export function revealEditorMatch(tabId: string, reveal: EditorReveal): void {
  const view = views.get(tabId);
  if (!view) {
    return;
  }
  view.pendingReveal = reveal;
  applyReveal(view);
}

/** Typing into an encoding TET cannot save says so; any other reason shows in the tab. */
function setReadOnly(view: EditorView, file: FileContent | null): void {
  const options = {
    readOnly: isReadOnly(file),
    readOnlyMessage: file?.otherEncoding ? { value: "Cannot edit a file that is not UTF-8" } : undefined,
  };
  view.diffEditor?.updateOptions(options);
  view.plainEditor?.updateOptions(options);
}

/** `diffShown` says whether the diff is then on screen. */
export function showDiff(tabId: string, shown: boolean): void {
  const view = views.get(tabId);
  if (view && view.snapshot.diff !== shown) {
    publish(view, { diff: shown });
  }
}

/**
 * Moves the tab between the diff editor and the plain one once `diffShown` flipped, carrying the
 * cursor and the scroll over from `leaving`. The models stay, HEAD's included, which
 * `setEditorVersion` keeps current meanwhile.
 */
function switchEditor(view: EditorView, leaving: MonacoEditor.IStandaloneCodeEditor | null): void {
  const shown = diffShown(view.snapshot);
  const state = leaving?.saveViewState() ?? null;
  const focused = leaving?.hasTextFocus() ?? false;
  // Shown only once the other editor is there, or an empty frame would show while it builds.
  void ensureEditor(view).then((built) => {
    if (disposed(view) || !built || diffShown(view.snapshot) !== shown) {
      return;
    }
    applyMode(view);
    const editor = activeEditor(view);
    if (state) {
      editor?.restoreViewState(state);
    }
    if (focused) {
      editor?.focus();
    }
  });
}

/**
 * Shows the tab's Markdown file as `mode` says, which becomes the default for every Markdown file
 * opened afterwards. No effect on a file of another kind or while the preview is withheld
 * (`previewWithheld`).
 */
export function showMarkdownPreview(tabId: string, mode: MarkdownPreviewMode): void {
  const view = views.get(tabId);
  if (!view || !isMarkdown(view.snapshot.path) || previewWithheld(view.snapshot)) {
    return;
  }
  markdownPreviewByDefault.set(mode);
  if (view.snapshot.markdownPreview !== mode) {
    publish(view, { markdownPreview: mode });
  }
}

/** "Open Markdown Preview": a tab showing the preview already keeps its mode, else it opens beside the editor. */
export function openMarkdownPreview(tabId: string): void {
  const view = views.get(tabId);
  if (view) {
    showMarkdownPreview(tabId, view.snapshot.markdownPreview === "off" ? "side" : view.snapshot.markdownPreview);
  }
}

function applyDiffOptions(view: EditorView): void {
  const { sideBySide, unchangedCollapsed } = view.snapshot;
  view.diffEditor?.updateOptions({ renderSideBySide: sideBySide, hideUnchangedRegions: { enabled: unchangedCollapsed } });
}

/** Sets how the tab's diff is laid out, which becomes the default for every diff opened afterwards. */
export function setDiffOption(tabId: string, option: DiffOption, on: boolean): void {
  const view = views.get(tabId);
  if (!view) {
    return;
  }
  diffDefaults[option].set(on);
  publish(view, { [option]: on });
  applyDiffOptions(view);
}

export function getEditorSnapshot(tabId: string): EditorSnapshot {
  return views.get(tabId)?.snapshot ?? CLOSED;
}

/** Whether opening `path` with its Markdown preview would land in a tab withholding it: one opened with
 *  its diff if `diff`, else the tab already showing it. */
export function previewWithheldAt(ref: ProjectRef, path: string, diff: boolean): boolean {
  const open = refViews(ref).find((view) => view.snapshot.path === path && inWorkingTree(view.snapshot));
  return diff || (open ? previewWithheld(open.snapshot) : false);
}

/** Whether a tab of the repository or worktree holds unsaved edits to one of these files of the working
 *  tree. */
export function hasUnsaved(ref: ProjectRef, paths: readonly string[]): boolean {
  return refViews(ref).some(({ snapshot }) => snapshot.dirty && inWorkingTree(snapshot) && paths.includes(snapshot.path));
}

function refViews(ref: ProjectRef): EditorView[] {
  const refKey = refKeyOf(ref);
  return [...views.values()].filter((view) => refKeyOf(view.ref) === refKey);
}

export function previewEditorTab(ref: ProjectRef): string | undefined {
  return refViews(ref).find((view) => view.snapshot.preview)?.tabId;
}

/** Closed meanwhile: what was awaited for it is dropped. */
export function disposed(view: EditorView): boolean {
  return views.get(view.tabId) !== view;
}

/** Closed, or opened anew (`readSeq`), since read `seq` started. */
export function stale(view: EditorView, seq: number): boolean {
  return disposed(view) || view.readSeq !== seq;
}

function emit(view: EditorView): void {
  tabListeners.get(view.tabId)?.forEach((listener) => listener());
  refListeners.get(refKeyOf(view.ref))?.forEach((listener) => listener());
}

/** Dropped for a view disposed meanwhile. A tab without models yet takes its editor from
 *  `showText`. */
export function publish(view: EditorView, patch: Partial<EditorSnapshot>): void {
  if (disposed(view)) {
    return;
  }
  const leaving = activeEditor(view);
  const shown = diffShown(view.snapshot);
  view.snapshot = { ...view.snapshot, ...patch };
  emit(view);
  report(view);
  if (view.models && diffShown(view.snapshot) !== shown) {
    switchEditor(view, leaving);
  }
}

/** The snapshot for `tet-ctl editor-get` and `editor-list` — see EditorReport. */
function report(view: EditorView): void {
  const { path, file, loading, dirty, preview } = view.snapshot;
  window.tet.repository.reportEditor(view.ref, view.tabId, {
    path,
    loading,
    dirty,
    readOnly: isReadOnly(file),
    error: file?.error,
    preview,
  });
}

/** "Keep Open": the next file no longer replaces the tab. */
export function keepEditor(tabId: string): void {
  const view = views.get(tabId);
  if (view?.snapshot.preview) {
    publish(view, { preview: false });
  }
}

/** A box of tab `tabId`'s issue, change request or contact (`key`, one per box) holds text not yet
 *  sent, or no longer. While any does, the tab is dirty, so asked before it goes, and kept: a preview
 *  tab's reuse would drop the text. */
export function setTrackedDraft(tabId: string, key: string, drafting: boolean): void {
  const view = views.get(tabId);
  if (!view || (view.snapshot.tracked === undefined && view.snapshot.contact === undefined)) {
    return;
  }
  view.trackedDrafts ??= new Set();
  const drafts = view.trackedDrafts;
  if (drafting) {
    drafts.add(key);
  } else {
    drafts.delete(key);
  }
  const dirty = drafts.size > 0;
  if (dirty !== view.snapshot.dirty) {
    publish(view, { dirty, preview: view.snapshot.preview && !dirty });
  }
}

/** The tab's edited side, for `tet-ctl editor-get`. Undefined unless a text file is open. */
export function editorContent(tabId: string): string | undefined {
  const view = views.get(tabId);
  if (!view || editorKind(view.snapshot.file) !== "text") {
    return undefined;
  }
  return view.models?.modified.getValue() ?? view.snapshot.file?.content;
}

/**
 * Reads `path` afresh into the tab, making its editor on the first call, as `how` asks. `preview`,
 * whether the tab is the project's preview tab, is decided by the caller (`openEditor`,
 * use-editor-opening.ts), which has made sure nothing unsaved is lost and calls this before the
 * tab is drawn, whose host attaches the element made here.
 */
export function openEditorFile(ref: ProjectRef, tabId: string, path: string, preview: boolean, how: OpenEditor): void {
  const { commit, tracked, contact, diff } = how.restored ?? how;
  const title = how.restored?.title;
  if (title !== undefined && contact !== undefined) {
    keepContactTitle(contact, title);
  } else if (title !== undefined && tracked && knownTitle(ref.projectId, tracked) === undefined) {
    keepTitle(ref.projectId, tracked, title);
  }
  let view = views.get(tabId);
  if (!view) {
    const host = document.createElement("div");
    host.className = "editor-host";
    const plainHost = document.createElement("div");
    plainHost.className = "editor-host";
    view = {
      ref,
      tabId,
      host,
      plainHost,
      diffEditor: null,
      plainEditor: null,
      buildingDiff: null,
      buildingPlain: null,
      models: null,
      savedVersionId: 0,
      reloading: false,
      markdownView: null,
      readSeq: 0,
      saves: 0,
      onDisk: undefined,
      version: undefined,
      pendingVersion: undefined,
      pendingReveal: undefined,
      pendingViewState: undefined,
      snapshot: CLOSED,
    };
    views.set(tabId, view);
  }
  // "Open Markdown Preview" sets the default as the toggle does, whether or not the file was already
  // open.
  if (how.markdownPreview === true && isMarkdown(path)) {
    if (markdownPreviewByDefault.get() === "off") {
      markdownPreviewByDefault.set("side");
    }
  }
  const seq = ++view.readSeq;
  // Now, or the editor shows the previous file under the new path until the read lands.
  clearModels(view);
  clearMarkdownPreview(view);
  view.version = undefined;
  view.pendingVersion = undefined;
  view.onDisk = undefined;
  view.trackedDrafts?.clear();
  view.pendingReveal = how.reveal;
  view.pendingViewState = how.restored?.viewState as MonacoEditor.ICodeEditorViewState | undefined;
  publish(view, {
    path,
    file: null,
    loading: true,
    building: false,
    saving: false,
    dirty: false,
    preview,
    diff: diff === true || commit !== undefined,
    commit,
    tracked,
    trackedDetail: undefined,
    contact,
    markdownPreview: isMarkdown(path) ? (how.restored?.markdownPreview ?? markdownPreviewByDefault.get()) : "off",
    sideBySide: diffDefaults.sideBySide.get(),
    unchangedCollapsed: diffDefaults.unchangedCollapsed.get(),
  });
  applyMode(view);
  // The diff editor stays the tab's for every file it opens.
  applyDiffOptions(view);
  const current = view;
  const read =
    contact !== undefined
      ? Promise.resolve(contactFile(path))
      : tracked !== undefined
        ? readTrackedFile(view, seq, path, tracked)
        : commit
          ? readCommitFile(ref, path, commit)
          : window.tet.repository.readFile(ref, path);
  void read.then((file) => {
    if (stale(current, seq)) {
      return;
    }
    // A restored tab's file gone since says so in the tab alone (`notFound`), as VS Code's does.
    if (file.error && !(how.restored && file.notFound)) {
      // An issue's or change request's error names it and its project already.
      notify("error", tracked === undefined ? `${file.path}: ${file.error}` : file.error);
    }
    // An issue, a change request and a contact draw their own view, no editor.
    const text = editorKind(file) === "text" && tracked === undefined && contact === undefined;
    publish(current, { file, loading: false, building: text });
    if (text) {
      void showText(current, seq, file);
    }
    const pending = current.pendingVersion;
    current.pendingVersion = undefined;
    if (pending !== undefined) {
      setEditorVersion(tabId, pending);
    }
  });
}

/** A commit's file as the editor tab holds a file: the parent's text as its original, so the diff
 *  and the placeholders for images and binaries work unchanged. */
async function readCommitFile(ref: ProjectRef, path: string, commit: CommitSide): Promise<FileContent> {
  const { original, modified } = await window.tet.repository.readCommitFile(ref, commit.sha, commit.parent, path, commit.origPath);
  return {
    path,
    content: modified.content,
    mtimeMs: 0,
    binary: modified.binary,
    tooLarge: false,
    image: modified.image,
    head: original,
    deleted: modified.missing || undefined,
    readOnly: true,
  };
}

/** A contact as the editor tab holds a file: empty, so `editorContent` hands an agent nothing of it. */
function contactFile(path: string): FileContent {
  return { path, content: "", mtimeMs: 0, binary: false, tooLarge: false, readOnly: true };
}

/** An issue or change request as the editor tab holds a file, never saved, its text what
 *  `editorContent` answers, with what its view draws. */
async function readTrackedFile(view: EditorView, seq: number, path: string, tracked: TrackedRef): Promise<FileContent> {
  const { detail, markdown, error } = await window.tet.tracked.read(view.ref.projectId, tracked);
  if (detail && !stale(view, seq)) {
    publish(view, { trackedDetail: detail });
  }
  return { path, content: markdown ?? "", mtimeMs: 0, binary: false, tooLarge: false, readOnly: true, error };
}

/**
 * Folds outside changes into the open file on a HEAD or status change. The edited side only while
 * clean — a dirty tab keeps the read as `onDisk`; HEAD's side always, since a commit or checkout
 * moves what the marks are against. The first report after an open is the baseline. A file that
 * failed to read is read again, so a tab opened before its file existed recovers.
 */
export function setEditorVersion(tabId: string, version: string): void {
  const view = views.get(tabId);
  // A commit's file never changes, and an issue is not in the repository.
  if (!view || !inWorkingTree(view.snapshot)) {
    return;
  }
  const { path, file, loading } = view.snapshot;
  if (view.version === undefined) {
    view.version = version;
    return;
  }
  if (!file || loading) {
    // Not recorded as seen: the read in flight may predate the change.
    view.pendingVersion = version;
    return;
  }
  if (view.version === version) {
    return;
  }
  view.version = version;
  // A pull or checkout may have changed the images without the text.
  view.markdownView?.images.clear();
  renderMarkdownPreview(view, 0);
  const seq = view.readSeq;
  const saves = view.saves;
  void window.tet.repository.readFile(view.ref, path).then((result) => {
    if (stale(view, seq) || result.error) {
      return;
    }
    const held = view.snapshot.file;
    if (!held) {
      return;
    }
    // No HEAD side means its own original, so the marks go after a commit.
    const original = result.head?.content ?? result.content;
    if (view.models && view.models.original.getValue() !== original) {
      // Setting the same text would make the worker recompute the diff on every refresh.
      view.models.original.setValue(original);
    }
    if (view.snapshot.dirty || view.saves !== saves || (result.mtimeMs === held.mtimeMs && !held.error)) {
      // The edited side stays; HEAD's is carried in anyway, or binary, image and original are
      // decided off a stale HEAD.
      if (view.snapshot.dirty && view.saves === saves && result.mtimeMs !== held.mtimeMs) {
        view.onDisk = result;
      }
      publish(view, { file: { ...held, head: result.head } });
      return;
    }
    foldIn(view, result);
  });
}

/** Monaco's `EndOfLineSequence`, which is loaded only with the editor. */
const LF = 0;
const CRLF = 1;

/** The line ending monaco gives a buffer of `text`, the one most lines have; undefined for a single line. */
function lineEnding(text: string): "\n" | "\r\n" | undefined {
  const all = text.match(/\r\n|\r|\n/g);
  return all ? (all.filter((ending) => ending === "\r\n").length > all.length / 2 ? "\r\n" : "\n") : undefined;
}

/** Takes a read of the file into a clean tab: in place so undo and cursor survive, or as a new
 *  generation where the kind changed or the models are still building. */
function foldIn(view: EditorView, result: FileContent): void {
  view.onDisk = undefined;
  const text = editorKind(result) === "text";
  publish(view, { file: result, building: text && !view.models });
  if (!text) {
    clearModels(view);
  } else if (view.models) {
    const model = view.models.modified;
    // monaco strips a BOM only when building a buffer: pushed as an edit it becomes text, and the
    // save writes it twice. So a BOM that came or went on disk needs a new buffer.
    const bom = result.content.startsWith("\uFEFF");
    const modelBom = model.getValueLength(undefined, true) !== model.getValueLength();
    // Monaco reports the change synchronously, before the new version is saved: read as an edit, it
    // would keep a preview tab.
    view.reloading = true;
    try {
      if (bom === modelBom) {
        const content = bom ? result.content.slice(1) : result.content;
        model.pushEditOperations([], [{ range: model.getFullModelRange(), text: content }], () => null);
        // An edit takes the model's line ending, so one that changed on disk is set apart.
        const eol = lineEnding(content);
        if (eol !== undefined && eol !== model.getEOL()) {
          model.pushEOL(eol === "\r\n" ? CRLF : LF);
        }
      } else {
        model.setValue(result.content);
      }
    } finally {
      view.reloading = false;
    }
    view.savedVersionId = model.getAlternativeVersionId();
    // Deleted under the tab means read-only, restored means editable.
    setReadOnly(view, result);
    publish(view, { dirty: false });
  } else {
    // A new generation: the open may still be building models, and both would create the same two.
    void showText(view, ++view.readSeq, result);
  }
}

/** VS Code's "Create File" for a tab whose file is not there (`FileContent.notFound`): an empty
 *  one, opened in the same tab, kept. */
export async function createMissingFile(tabId: string): Promise<void> {
  const view = views.get(tabId);
  if (!view?.snapshot.file?.notFound) {
    return;
  }
  const { ref, snapshot } = view;
  const result = await window.tet.repository.writeFile(ref, snapshot.path, "", MISSING_MTIME_MS);
  if (!result.ok) {
    notify("error", result.error);
    return;
  }
  if (!disposed(view)) {
    openEditorFile(ref, tabId, snapshot.path, false, { diff: snapshot.diff });
  }
}

/** Writes the edited side, guarded by the mtime it was read at (`Repository.writeFile`). */
export async function saveEditorFile(tabId: string): Promise<void> {
  const view = views.get(tabId);
  const model = view?.models?.modified;
  if (!view || !model || !view.snapshot.file || !view.snapshot.dirty || view.snapshot.saving) {
    return;
  }
  const { path, file } = view.snapshot;
  const seq = view.readSeq;
  publish(view, { saving: true });
  // BOM kept (`Repository.writeFile`). The version is taken with the text, so a keystroke during
  // the write stays unsaved.
  const content = model.getValue(undefined, true);
  const versionId = model.getAlternativeVersionId();
  let result = await window.tet.repository.writeFile(view.ref, path, content, file.mtimeMs);
  if (stale(view, seq)) {
    return;
  }
  // Changed or deleted on disk meanwhile: overwritten or made anew only once asked, as the other
  // version is then gone. With another question up, a notice instead. Not `saving` while asked: the
  // bar shows TET working, never TET waiting on the user (run-action.ts's runWithFollowUp).
  if (!result.ok && result.diskMtimeMs !== undefined) {
    publish(view, { saving: false });
    const deleted = result.diskMtimeMs === MISSING_MTIME_MS;
    const overwrite = await confirmedFollowUp(
      deleted
        ? {
            title: "File Deleted on Disk",
            message: named`${path} was deleted on disk since it was opened. Save it again with your changes?`,
            confirmLabel: "Save",
          }
        : {
            title: "File Changed on Disk",
            message: named`${path} changed on disk since it was opened. Overwrite it with your changes?`,
            confirmLabel: "Overwrite",
          },
      result.error,
    );
    if (stale(view, seq)) {
      return;
    }
    if (!overwrite) {
      return;
    }
    publish(view, { saving: true });
    result = await window.tet.repository.writeFile(view.ref, path, content, result.diskMtimeMs);
    if (stale(view, seq)) {
      return;
    }
  }
  if (!result.ok) {
    notify("error", result.error);
    publish(view, { saving: false });
    return;
  }
  view.savedVersionId = versionId;
  view.saves++;
  view.onDisk = undefined;
  const held = view.snapshot.file;
  // A file unchanged until this save differs from HEAD before the next report says so: its own
  // original is HEAD's, so the diff stays on screen meanwhile.
  const original = view.models?.original.getValue();
  const head =
    held?.head ??
    (original !== undefined && original !== model.getValue() ? { content: original, binary: false, missing: false } : undefined);
  publish(view, {
    file: held ? { ...held, content, mtimeMs: result.mtimeMs, head } : held,
    dirty: model.getAlternativeVersionId() !== versionId,
    saving: false,
  });
}

/**
 * Asks before losing unsaved edits; true when there are none. One question for all of them:
 * `Dialog.tsx` answers a second question as cancelled while one is up.
 */
export async function canDiscardEdits(tabIds: string[]): Promise<boolean> {
  const paths = tabIds
    .map(getEditorSnapshot)
    .filter((snapshot) => snapshot.dirty)
    .map((snapshot) => snapshot.path);
  if (paths.length === 0) {
    return true;
  }
  return confirmed({
    title: "Unsaved Changes",
    message: named`Discard unsaved changes to ${paths}?`,
    confirmLabel: "Discard Changes",
  });
}

export function canDiscardRefEdits(...refs: ProjectRef[]): Promise<boolean> {
  return canDiscardEdits(refs.flatMap((ref) => refViews(ref).map((view) => view.tabId)));
}

/** Moves the Markdown preview's scroller into the tab's frame beside the editor, and renders it. */
export function attachMarkdownPreview(tabId: string, container: HTMLElement): void {
  const view = views.get(tabId);
  if (!view) {
    return;
  }
  view.markdownView ??= makeMarkdownPreview(view);
  if (view.markdownView.scroller.parentElement !== container) {
    container.appendChild(view.markdownView.scroller);
  }
  renderMarkdownPreview(view, 0);
}

/** Moves both elements into the tab's frame, new after a pane move; monaco remeasures
 *  (`automaticLayout`). */
export function attachEditor(tabId: string, container: HTMLElement): void {
  const view = views.get(tabId);
  if (view && view.host.parentElement !== container) {
    container.append(view.host, view.plainHost);
  }
}

export function focusEditor(tabId: string): void {
  const view = views.get(tabId);
  if (view) {
    activeEditor(view)?.focus();
  }
}

/** The editor tab closed. */
export function disposeEditor(tabId: string): void {
  const view = views.get(tabId);
  if (!view) {
    return;
  }
  views.delete(tabId);
  clearModels(view);
  clearMarkdownPreview(view);
  view.diffEditor?.dispose();
  view.plainEditor?.dispose();
  dropAnnotatedTab(tabId);
  view.host.remove();
  view.plainHost.remove();
  view.markdownView?.scroller.remove();
  view.markdownView?.resizes.disconnect();
  for (const frame of Object.values(view.markdownView?.frames ?? {})) {
    cancelAnimationFrame(frame);
  }
  emit(view);
  // Safe here, not in an unsubscribe: ids are never reused, so nobody subscribes to this one again.
  tabListeners.delete(tabId);
  window.tet.repository.reportEditor(view.ref, tabId, null);
}

/** The repository or worktree closed. */
function disposeRefEditors(ref: ProjectRef): void {
  for (const view of refViews(ref)) {
    disposeEditor(view.tabId);
  }
}

/**
 * Editors first: disposing a model one still holds throws. A model left behind blocks its URI for
 * the next open of the same file.
 */
function clearModels(view: EditorView): void {
  if (!view.models) {
    return;
  }
  hideAnnotations(view.tabId);
  setModels(view, null);
  view.models.original.dispose();
  view.models.modified.dispose();
  view.models = null;
}

/** Hands a text file to the tab's editors, building the one on screen first if needed. */
async function showText(view: EditorView, seq: number, file: FileContent): Promise<void> {
  const built = await ensureEditor(view);
  const monaco = await loadMonaco();
  // A grammar diff-highlight.ts doesn't bundle is "plaintext".
  const language = languageForPath(file.path) ?? null;
  await ensureLanguage(monaco, language);
  // Asked again: the tab may have turned to its other side while the first editor was building.
  if (!built || stale(view, seq) || !(await ensureEditor(view)) || stale(view, seq)) {
    return;
  }
  // One model per URI or monaco throws; the repository or worktree is the authority, as two can
  // show one path. Within one a path is open in one tab at most (use-editor-opening.ts's
  // openEditor), and the previous models are cleared before the next open. A commit's file lies
  // under its sha, beside the working tree's.
  const commit = view.snapshot.commit;
  const uri = (scheme: string): ReturnType<typeof monaco.Uri.from> =>
    monaco.Uri.from({ scheme, authority: refKeyOf(view.ref), path: `/${commit ? `${commit.sha}/` : ""}${file.path}` });
  const models = {
    original: monaco.editor.createModel(
      file.head?.content ?? file.content,
      language ?? "plaintext",
      uri(commit ? "tet-parent" : "tet-head"),
    ),
    modified: monaco.editor.createModel(file.content, language ?? "plaintext", uri(commit ? "tet-commit" : "tet")),
  };
  view.savedVersionId = models.modified.getAlternativeVersionId();
  models.modified.onDidChangeContent(() => {
    renderMarkdownPreview(view, MARKDOWN_PREVIEW_RENDER_DELAY_MS);
    if (view.reloading) {
      return;
    }
    const dirty = models.modified.getAlternativeVersionId() !== view.savedVersionId;
    if (dirty !== view.snapshot.dirty) {
      // In the same step: nothing can replace the tab before the edit keeps it.
      publish(view, { dirty, preview: view.snapshot.preview && !dirty });
    }
    // Undone to clean over a file that changed on disk meanwhile: shown as a clean tab would have.
    // After this event, as monaco is still inside the edit.
    const onDisk = view.onDisk;
    if (!dirty && onDisk) {
      queueMicrotask(() => {
        if (view.models === models && !view.snapshot.dirty && view.onDisk === onDisk) {
          foldIn(view, onDisk);
        }
      });
    }
  });
  setReadOnly(view, file);
  setModels(view, models);
  view.models = models;
  if (inWorkingTree(view.snapshot)) {
    showAnnotations(view.tabId, file.path, models.modified);
  }
  applyMode(view);
  applyViewState(view);
  applyReveal(view);
  renderMarkdownPreview(view, 0);
  publish(view, { building: false });
}

function makeMarkdownPreview(view: EditorView): MarkdownPreviewView {
  const { scroller, body } = createMarkdownPreview();
  // Every link is taken here, as main keeps the window from following any. A path goes where a
  // ctrl-clicked one in a terminal does, a Markdown file with its preview; a URL to main, which opens
  // only web and mail links.
  scroller.addEventListener("click", (event) => {
    const link = event.composedPath().find((node) => node instanceof HTMLAnchorElement);
    if (!link) {
      return;
    }
    event.preventDefault();
    const href = link.getAttribute("href") ?? "";
    const target = resolveLink(view.snapshot.path, href);
    if (target !== undefined) {
      openFile(view.ref, target, isMarkdown(target));
    } else if (/^[a-z][a-z0-9+.-]*:/i.test(href)) {
      void window.tet.shell.openUrl(href);
    }
  });
  const marks = blockMarksOf(scroller, body);
  const resizes = new ResizeObserver(() => marks.invalidate());
  resizes.observe(scroller);
  resizes.observe(body);
  scroller.addEventListener("scroll", () => scheduleFollow(view, "preview"));
  return {
    scroller,
    body,
    images: new Map(),
    colored: new Map(),
    timer: undefined,
    renderSeq: 0,
    scrolledBy: undefined,
    marks,
    resizes,
    frames: {},
  };
}

/** Follows the other side at the next frame, once however many scroll events come before it. */
function scheduleFollow(view: EditorView, side: "editor" | "preview"): void {
  const preview = view.markdownView;
  if (!preview || preview.frames[side] !== undefined) {
    return;
  }
  preview.frames[side] = requestAnimationFrame(() => {
    preview.frames[side] = undefined;
    if (disposed(view)) {
      return;
    }
    if (side === "editor") {
      followEditor(view);
    } else {
      followMarkdownPreview(view);
    }
  });
}

/**
 * Renders the edited text into the Markdown preview after `delay`, if it is shown. A render while
 * typing (`delay` above 0) loads no new image; if it skipped one, a render that does follows once
 * typing has stopped.
 */
function renderMarkdownPreview(view: EditorView, delay: number): void {
  const preview = view.markdownView;
  if (!preview || view.snapshot.markdownPreview === "off" || previewWithheld(view.snapshot)) {
    return;
  }
  const typing = delay > 0;
  clearTimeout(preview.timer);
  preview.timer = setTimeout(() => {
    const text = view.models?.modified.getValue();
    if (text === undefined) {
      return;
    }
    const seq = ++preview.renderSeq;
    let skipped = false;
    const loadImage = (source: string): Promise<string | undefined> => {
      let image = preview.images.get(source);
      if (!image && typing) {
        skipped = true;
        return Promise.resolve(undefined);
      }
      if (!image) {
        const loading = /^https:/i.test(source)
          ? window.tet.shell.fetchImage(source).then((url) => url ?? undefined)
          : window.tet.repository.readFile(view.ref, source).then((file) => file.image);
        void loading.then((url) => {
          if (url === undefined && preview.images.get(source) === loading) {
            preview.images.delete(source);
          }
        });
        image = loading;
        preview.images.set(source, image);
      }
      return image;
    };
    renderMarkdown(text, view.snapshot.path, loadImage, preview.colored).then(
      ({ doc, colored }) => {
        preview.colored = colored;
        if (!disposed(view) && preview.renderSeq === seq) {
          preview.body.replaceChildren(...doc.body.childNodes);
          preview.marks.invalidate();
          followEditor(view);
          if (skipped) {
            preview.timer = setTimeout(() => renderMarkdownPreview(view, 0), MARKDOWN_PREVIEW_IMAGE_DELAY_MS);
          }
        }
      },
      // The last render stays; no notice, as it may fail on every keystroke.
      (error: unknown) => console.warn("[TET] Markdown preview failed to render:", error),
    );
  }, delay);
}

/** The file changed under the Markdown preview: nothing of the last one shows or loads. */
function clearMarkdownPreview(view: EditorView): void {
  if (view.markdownView) {
    clearTimeout(view.markdownView.timer);
    view.markdownView.renderSeq++;
    view.markdownView.body.replaceChildren();
    view.markdownView.marks.invalidate();
    view.markdownView.images.clear();
  }
}

/** A scroll that only answers the one the other side was given must not drive it back. */
function echoing(preview: MarkdownPreviewView, side: "editor" | "preview"): boolean {
  return preview.scrolledBy !== undefined && preview.scrolledBy.side !== side && performance.now() - preview.scrolledBy.at < SCROLL_ECHO_MS;
}

/** Scrolls the Markdown preview to the editor's first visible line, the share of it scrolled past
 *  included. */
function followEditor(view: EditorView): void {
  const editor = activeEditor(view);
  const line = editor?.getVisibleRanges()[0]?.startLineNumber;
  if (
    !view.markdownView ||
    view.snapshot.markdownPreview === "off" ||
    !editor ||
    line === undefined ||
    echoing(view.markdownView, "editor")
  ) {
    return;
  }
  const top = editor.getTopForLineNumber(line);
  const height = editor.getTopForLineNumber(line + 1) - top;
  const share = height > 0 ? Math.min(1, Math.max(0, (editor.getScrollTop() - top) / height)) : 0;
  view.markdownView.scrolledBy = { side: "editor", at: performance.now() };
  scrollToLine(view.markdownView.scroller, view.markdownView.marks, line - 1 + share);
}

/** Scrolls the editor to the line at the top of the Markdown preview (VS Code's
 *  `scrollEditorWithPreview`). */
function followMarkdownPreview(view: EditorView): void {
  const preview = view.markdownView;
  const editor = activeEditor(view);
  if (!preview || !editor || echoing(preview, "preview")) {
    return;
  }
  const line = lineAtScroll(preview.scroller, preview.marks);
  if (line === undefined) {
    return;
  }
  const whole = Math.floor(line);
  const top = editor.getTopForLineNumber(whole + 1);
  const height = editor.getTopForLineNumber(whole + 2) - top;
  preview.scrolledBy = { side: "preview", at: performance.now() };
  editor.setScrollTop(top + (height > 0 ? (line - whole) * height : 0));
}

/** What both of a tab's editors are made and configured with. */
interface EditorSetup {
  monaco: Monaco;
  options: Record<string, unknown>;
  keybindings: Record<string, string>;
}

/** Null for a tab closed while this was awaited. */
async function editorSetup(view: EditorView): Promise<EditorSetup | null> {
  const monaco = await loadMonaco();
  // Defines the theme before the editor exists, or it paints once in monaco's colors.
  await ensureLanguage(monaco, null);
  const { editorKeybindingPreset } = (await window.tet.settings.get()).files;
  if (disposed(view)) {
    return null;
  }
  return { monaco, options: editorOptions(editorFontFamily()), keybindings: resolveKeybindings(editorKeybindingPreset) };
}

/**
 * The actions, keybindings and listeners a tab's editor carries. Of a diff editor it is given the
 * modified side, which is where its `addAction` and `addCommand` put them anyway.
 */
function configureEditor(view: EditorView, setup: EditorSetup, editor: MonacoEditor.IStandaloneCodeEditor): void {
  // Bound through the resolved keybindings below.
  editor.addAction({ id: "tet.save", label: "Save", run: () => void saveEditorFile(view.tabId) });
  // VS Code's "Markdown: Open Preview to the Side", as a toggle.
  editor.addAction({
    id: "tet.markdownPreview",
    label: "Show/Hide Markdown Preview",
    run: () => showMarkdownPreview(view.tabId, view.snapshot.markdownPreview === "side" ? "off" : "side"),
  });
  editor.onDidScrollChange((event) => {
    if (event.scrollTopChanged) {
      scheduleFollow(view, "editor");
    }
  });
  // Monaco's find action declares no context menu group.
  editor.addAction({
    id: "tet.find",
    label: "Find",
    contextMenuGroupId: "1_find",
    contextMenuOrder: 1,
    run: (instance) => void instance.getAction("actions.find")?.run(),
  });
  // Unknown combos are skipped at parse, unknown command ids silently at run. A command's keybinding
  // is page-wide and the last registered wins, so each is scoped to this editor, as `addAction`
  // scopes its own.
  const scope = `editorId == '${editor.getId()}'`;
  for (const [combo, commandId] of Object.entries(setup.keybindings)) {
    const parsed = parseKeyCombo(setup.monaco, combo);
    // Elsewhere Ctrl+Shift+V pastes as plain text, as in VS Code.
    const when = commandId === "tet.markdownPreview" ? `${scope} && editorLangId == 'markdown'` : scope;
    if (parsed !== undefined) {
      editor.addCommand(parsed, () => void editor.getAction(commandId)?.run(), when);
    }
  }
}

/**
 * What both editors need once monaco has made one, in this order. The file may already be open, so
 * each starts on the models it finds.
 */
function adoptEditor(view: EditorView, setup: EditorSetup, code: MonacoEditor.IStandaloneCodeEditor): void {
  configureEditor(view, setup, code);
  annotateEditor(view.ref, view.tabId, setup.monaco, code, () => activeEditor(view) === code);
  setReadOnly(view, view.snapshot.file);
  setModels(view, view.models);
}

/** Built once per tab, kept for every file after (the preview tab's change). */
function ensureDiffEditor(view: EditorView): Promise<MonacoEditor.IStandaloneDiffEditor | null> {
  view.buildingDiff ??= (async () => {
    const setup = await editorSetup(view);
    if (!setup) {
      return null;
    }
    const editor = setup.monaco.editor.createDiffEditor(view.host, { ...setup.options, ...diffEditorOptions() });
    view.diffEditor = editor;
    applyDiffOptions(view);
    adoptEditor(view, setup, editor.getModifiedEditor());
    return editor;
  })();
  return view.buildingDiff;
}

/** Built the first time the tab's diff is switched off, on the same models as the diff editor. */
function ensurePlainEditor(view: EditorView): Promise<MonacoEditor.IStandaloneCodeEditor | null> {
  view.buildingPlain ??= (async () => {
    const setup = await editorSetup(view);
    if (!setup) {
      return null;
    }
    const editor = setup.monaco.editor.create(view.plainHost, setup.options);
    view.plainEditor = editor;
    adoptEditor(view, setup, editor);
    return editor;
  })();
  return view.buildingPlain;
}

onRefClosed(disposeRefEditors);

/** Builds the editor the tab's side needs; false for a tab closed while it built. */
async function ensureEditor(view: EditorView): Promise<boolean> {
  return Boolean(diffShown(view.snapshot) ? await ensureDiffEditor(view) : await ensurePlainEditor(view));
}
