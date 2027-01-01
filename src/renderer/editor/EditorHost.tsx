import { memo, useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { ProjectRef } from "../../shared/types/project";
import { ImageView } from "./ImageView";
import { isChangeRequest, trackedTitle } from "../../shared/types/providers";
import { TrackedView } from "./tracked/TrackedView";
import { ContactView } from "./contact/ContactView";
import { PlainBar } from "./PlainBar";
import { trackedRefOf } from "./tracked/tracked-words";
import type { TrackedActions } from "./tracked/tracked-actions";
import { AnnotateMarks, annotationEntries, SendAnnotationsButton } from "./AnnotateEditor";
import { isMarkdown } from "./diff-highlight";
import {
  attachEditor,
  attachMarkdownPreview,
  createMissingFile,
  diffShown,
  editorKind,
  focusEditor,
  getEditorSnapshot,
  hasChanges,
  isReadOnly,
  previewWithheld,
  saveEditorFile,
  setDiffOption,
  setTrackedDraft,
  showDiff,
  showMarkdownPreview,
  subscribeEditor,
  subscribeRefEditors,
  trackedTopic,
  type EditorSnapshot,
} from "./editor-views";
import { setTrackedField } from "./tracked/tracked-views";
import { editTrackedField } from "./tracked/tracked-views";
import { describeTracked } from "./tracked/tracked-views";
import { renameTracked } from "./tracked/tracked-views";
import { updateTracked } from "./tracked/tracked-views";
import { uploadIssueFile } from "./tracked/tracked-views";
import { trackedFieldOptions } from "./tracked/tracked-views";
import { deleteTracked } from "./tracked/tracked-views";
import { mergeChangeRequest } from "./tracked/tracked-views";
import { approveChangeRequest } from "./tracked/tracked-views";
import { deleteTrackedComment } from "./tracked/tracked-views";
import { editTrackedComment } from "./tracked/tracked-views";
import { commentOnTracked } from "./tracked/tracked-views";
import { sendTabTrackedToAgent } from "./tracked/tracked-views";
import { trackedProjectOf } from "./tracked/tracked-views";
import { markTrackedSeen } from "./tracked/tracked-views";
import { openTrackedFile } from "./tracked/tracked-views";
import { openLinkedIssue } from "./tracked/tracked-views";
import { openTrackedLink } from "./tracked/tracked-views";
import { loadTrackedImage } from "./tracked/tracked-views";
import { isEditorTabId } from "./editor-tab";
import { useLinkedSessions } from "./tracked/use-linked-sessions";
import { barMenuPlace, useAnchoredMenu } from "../ui/ContextMenu";
import { BarCloseButton } from "../ui/BarCloseButton";
import { IconButton } from "../ui/IconButton";
import {
  BookOpenIcon,
  ChangeRequestIcon,
  CollapseAllIcon,
  CompareIcon,
  ExpandAllIcon,
  FilesIcon,
  IssuesIcon,
  SaveIcon,
  SideBySideIcon,
  SquareSplitHorizontalIcon,
} from "../ui/icons";
import { useStoredShare } from "../ui/layout-storage";
import { useElementSize } from "../ui/use-element-size";
import { MIN_AREA_WIDTH, Sash } from "../ui/Sash";
import { isModifierHeld, PLATFORM } from "../platform";

function useEditorStore<T>(tabId: string, select: (snapshot: EditorSnapshot) => T): T {
  const subscribe = useCallback((listener: () => void) => subscribeEditor(tabId, listener), [tabId]);
  return useSyncExternalStore(subscribe, () => select(getEditorSnapshot(tabId)));
}

const whole = (snapshot: EditorSnapshot): EditorSnapshot => snapshot;
const busy = (snapshot: EditorSnapshot): boolean => snapshot.loading || snapshot.building || snapshot.saving;
const preview = (snapshot: EditorSnapshot): boolean => snapshot.preview;

/** Whether the tab is the preview tab — its row's italics. */
export function useEditorPreview(tabId: string): boolean {
  return useEditorStore(tabId, preview);
}

/** An issue's or change request's tab's name once it is read, as a session opened on it is named:
 *  "#142 Login fails"; undefined for any other tab, and before. */
function trackedLabel(snapshot: EditorSnapshot): string | undefined {
  const detail = snapshot.trackedDetail;
  return detail && trackedTitle(trackedRefOf(detail), detail.title);
}

export function useTrackedLabel(tabId: string): string | undefined {
  return useEditorStore(tabId, trackedLabel);
}

/**
 * Whether any editor tab among `tabs` reads, builds or saves, for the Tabs section's progress bar.
 * One subscription for the repository or worktree: its tabs come and go, and hooks can't follow
 * them.
 */
export function useEditorBusy(ref: ProjectRef, tabs: readonly { tabId: string }[]): boolean {
  const subscribe = useCallback((listener: () => void) => subscribeRefEditors(ref, listener), [ref]);
  return useSyncExternalStore(subscribe, () => tabs.some((tab) => isEditorTabId(tab.tabId) && busy(getEditorSnapshot(tab.tabId))));
}

interface EditorHostProps {
  at: ProjectRef;
  tabId: string;
  /** On screen in its pane; otherwise hidden but laid out. */
  active: boolean;
  /** The repository or worktree is the one selected. */
  visible: boolean;
  /** In the repository's or worktree's focused pane, which gets keyboard focus. */
  focused: boolean;
  /** Closes tabs as their row's menu does (`useTabActions`). */
  onCloseTabs: (tabIds: string[]) => Promise<void>;
  /** Moves the tab out of the split view, in place of closing it; none where it cannot. */
  onLeaveSplit: ((tabId: string) => void) | undefined;
}

/**
 * The editor tab: a bar naming the file, which the tab is dragged by (`Pane`), then the editor, diff
 * or plain — a Markdown file's preview beside it — the image view or a placeholder, all drawn off the
 * editor's snapshot. The editor and the preview live outside React in `editor-views.ts`, each attached to a childless frame; on a pane
 * move React removes a frame with it inside, and the next host's attach takes it out again.
 */
export const EditorHost = memo(function EditorHost({
  at,
  tabId,
  active,
  visible,
  focused,
  onCloseTabs,
  onLeaveSplit: leaveSplit,
}: EditorHostProps) {
  const onClose = (): void => void onCloseTabs([tabId]);
  const onLeaveSplit = leaveSplit && ((): void => leaveSplit(tabId));
  const snapshot = useEditorStore(tabId, whole);
  const { path, tracked, trackedDetail, contact, file, building, saving, dirty, diff, markdownPreview, sideBySide, unchangedCollapsed } =
    snapshot;
  const frame = useRef<HTMLDivElement>(null);
  const split = useRef<HTMLDivElement>(null);
  const markdownPreviewFrame = useRef<HTMLDivElement>(null);
  const kind = editorKind(file);
  const shown = diffShown(snapshot);
  const layoutAvailable = kind === "text" ? shown : kind === "image" && Boolean(file?.head?.image && file.image);
  const withheld = previewWithheld(snapshot);
  const markdownPreviewShown = markdownPreview !== "off" && !withheld;
  const markdownPreviewSide = markdownPreview === "side" && !withheld;
  const markdownPreviewOnly = markdownPreview === "only" && !withheld;

  useEffect(() => {
    if (frame.current) {
      attachEditor(tabId, frame.current);
    }
  }, [tabId, path]);

  useEffect(() => {
    if (markdownPreviewShown && markdownPreviewFrame.current) {
      attachMarkdownPreview(tabId, markdownPreviewFrame.current);
    }
  }, [tabId, path, markdownPreviewShown]);

  // As `TerminalHost`'s focus rule: the focused pane's active tab, once the file is in the editor.
  const ready = kind === "text" && !building;
  useEffect(() => {
    if (visible && active && focused && ready && !markdownPreviewOnly) {
      focusEditor(tabId);
    }
  }, [visible, active, focused, ready, markdownPreviewOnly, tabId, path]);

  // One share for every tab's Markdown preview, as for the split view's panes; half until dragged.
  const [markdownPreviewShare, setMarkdownPreviewShare] = useStoredShare("markdown-preview", 1 / 2);
  const splitWidth = useElementSize(split, markdownPreviewShown)?.width ?? 0;
  const markdownPreviewWidth = Math.round(splitWidth * markdownPreviewShare);
  const resizeMarkdownPreview = useCallback(
    (width: number) => {
      if (splitWidth > 0) {
        setMarkdownPreviewShare(width / splitWidth);
      }
    },
    [setMarkdownPreviewShare, splitWidth],
  );

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    // Only keys nothing inside claimed arrive, so the editor's own Ctrl+S never saves twice.
    if (isModifierHeld(event) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "s") {
      event.preventDefault();
      void saveEditorFile(tabId);
    }
  };

  // An issue or change request on screen counts as seen with what the tab has read of it: a later
  // change on the host marks it in its section, one made from this tab, once read back, does not. A
  // change request's checks that changed are read as a change too.
  const updatedAt = trackedDetail?.updatedAt;
  const checks = trackedDetail && isChangeRequest(trackedDetail) ? trackedDetail.checks : undefined;
  useEffect(() => {
    if (tracked !== undefined && updatedAt !== undefined && visible && active) {
      markTrackedSeen(tabId);
    }
  }, [tabId, tracked, updatedAt, checks, visible, active]);

  const trackedSessions = useLinkedSessions(tracked?.kind ?? "issue", tracked === undefined ? undefined : trackedProjectOf(tabId));
  const trackedSession = tracked === undefined ? undefined : trackedSessions[tracked.number];

  const trackedActions = useMemo<TrackedActions>(
    () => ({
      loadImage: (source) => loadTrackedImage(tabId, source),
      openFile: (path) => openTrackedFile(tabId, path),
      openLink: (url) => openTrackedLink(tabId, url),
      draft: (key, drafting) => setTrackedDraft(tabId, key, drafting),
      comment: (body, internal) => commentOnTracked(tabId, body, internal),
      editComment: (id, body) => editTrackedComment(tabId, id, body),
      deleteComment: (id) => deleteTrackedComment(tabId, id),
      deleteTracked: () => deleteTracked(tabId, tracked),
      update: (change) => updateTracked(tabId, change),
      describe: (description) => describeTracked(tabId, description),
      rename: (title) => renameTracked(tabId, tracked, title),
      fieldOptions: (fieldId) => trackedFieldOptions(tabId, fieldId),
      setField: (fieldId, value) => setTrackedField(tabId, fieldId, value),
      editField: (fieldId, value) => editTrackedField(tabId, fieldId, value),
      upload: (file) => uploadIssueFile(tabId, file),
      sendToAgent: (agentId) => sendTabTrackedToAgent(tabId, agentId),
      approve: () => approveChangeRequest(tabId),
      merge: (whenChecksPass) => mergeChangeRequest(tabId, tracked, whenChecksPass),
      openIssue: (number) => openLinkedIssue(tabId, number),
    }),
    [tabId, tracked],
  );

  // As an issue's bar opens its own (`TrackedBar`).
  const sendMenu = useAnchoredMenu(barMenuPlace, true);

  if (contact !== undefined) {
    return (
      <div className={`editor-tab${active ? "" : " hidden"}`}>
        <ContactView
          key={contact}
          at={at}
          tabId={tabId}
          contactId={contact}
          onScreen={visible && active}
          onClose={onClose}
          onLeaveSplit={onLeaveSplit}
        />
      </div>
    );
  }

  if (tracked !== undefined) {
    return (
      <div className={`editor-tab${active ? "" : " hidden"}`}>
        {!trackedDetail && (
          <PlainBar
            icon={tracked.kind === "issue" ? <IssuesIcon className="line-icon" /> : <ChangeRequestIcon className="line-icon" />}
            title={trackedTitle(tracked, trackedTopic(tabId) ?? "")}
            onClose={onClose}
            onLeaveSplit={onLeaveSplit}
          />
        )}
        {kind === "error" && <div className="placeholder">Could not read the {tracked.kind === "issue" ? "issue" : "change request"}.</div>}
        {trackedDetail && (
          <TrackedView
            detail={trackedDetail}
            session={trackedSession}
            actions={trackedActions}
            onClose={onClose}
            onLeaveSplit={onLeaveSplit}
          />
        )}
      </div>
    );
  }

  return (
    <div className={`editor-tab${active ? "" : " hidden"}`} onKeyDown={onKeyDown}>
      <div className="editor-bar" draggable>
        <span className="tab-icon-box">
          <FilesIcon className="line-icon" />
        </span>
        {dirty && <span className="editor-dirty">●</span>}
        <span className="editor-bar-title">{path}</span>
        <div className="toolbar editor-bar-actions">
          <IconButton
            title={`Save (${PLATFORM.modifierLabel}+S)`}
            disabled={isReadOnly(file) || !dirty || saving}
            onClick={() => void saveEditorFile(tabId)}
          >
            <SaveIcon />
          </IconButton>
          {/* The file against HEAD, or on its own in a plain editor — a diff only a text file with
              changes has; without any it shows off and comes back with them (`diffShown`). */}
          <IconButton
            active={shown}
            title="Changes"
            disabled={kind !== "text" || !hasChanges(snapshot)}
            onClick={() => showDiff(tabId, !diff)}
          >
            <CompareIcon />
          </IconButton>
          {/* The diff's layout: disabled, not hidden, without one, so the other buttons don't shift. An image
              has one when both versions exist: next to each other, or the current one alone. */}
          <IconButton
            active={layoutAvailable && sideBySide}
            title={sideBySide ? "Inline" : "Side by Side"}
            disabled={!layoutAvailable}
            onClick={() => setDiffOption(tabId, "sideBySide", !sideBySide)}
          >
            <SideBySideIcon />
          </IconButton>
          <IconButton
            title={unchangedCollapsed ? "Expand Unchanged Regions" : "Collapse Unchanged Regions"}
            disabled={!shown || kind !== "text"}
            onClick={() => setDiffOption(tabId, "unchangedCollapsed", !unchangedCollapsed)}
          >
            {unchangedCollapsed ? <ExpandAllIcon /> : <CollapseAllIcon />}
          </IconButton>
          {/* The preview beside the editor, and alone. Disabled beside a diff, which withholds the
              Markdown preview (`previewWithheld`). */}
          {isMarkdown(path) && (
            <>
              <IconButton
                active={markdownPreviewSide}
                title={`Preview Side by Side (${PLATFORM.modifierLabel}+Shift+V)`}
                disabled={withheld}
                onClick={() => showMarkdownPreview(tabId, markdownPreviewSide ? "off" : "side")}
              >
                <SquareSplitHorizontalIcon />
              </IconButton>
              <IconButton
                active={markdownPreviewOnly}
                title="Preview Only"
                disabled={withheld}
                onClick={() => showMarkdownPreview(tabId, markdownPreviewOnly ? "off" : "only")}
              >
                <BookOpenIcon />
              </IconButton>
            </>
          )}
          <SendAnnotationsButton at={at} onOpen={sendMenu.open} />
          <BarCloseButton onClose={onClose} onLeaveSplit={onLeaveSplit} />
        </div>
      </div>
      <div className="editor-body">
        {/* Why is the notice's (editor-views.ts); the tab says only what it is, like the rest. */}
        {/* A file that is not there: VS Code's words and offer. */}
        {kind === "error" &&
          (file?.notFound ? (
            <div className="placeholder editor-not-found">
              <p>The editor could not be opened because the file was not found.</p>
              <button className="button" onClick={() => void createMissingFile(tabId)}>
                Create File
              </button>
            </div>
          ) : (
            <div className="placeholder">Could not read the file.</div>
          ))}
        {kind === "image" && <ImageView image={{ before: file?.head?.image, after: file?.image }} sideBySide={sideBySide} />}
        {kind === "binary" && <div className="placeholder">Binary file.</div>}
        {kind === "tooLarge" && <div className="placeholder">File too large to edit.</div>}
        {/* Hidden, not unmounted, so the editor stays attached. */}
        <div ref={split} className={`editor-split${ready ? "" : " hidden"}`}>
          {/* As above, behind the preview when it is alone. */}
          <div ref={frame} className={`editor-frame${markdownPreviewOnly ? " hidden" : ""}`} />
          {markdownPreviewShown && (
            <>
              {!markdownPreviewOnly && (
                <Sash
                  orientation="vertical"
                  size={markdownPreviewWidth}
                  min={MIN_AREA_WIDTH}
                  minOther={MIN_AREA_WIDTH}
                  reverse
                  onResize={resizeMarkdownPreview}
                />
              )}
              {/* The Markdown preview lives in `editor-views.ts`, as the editor. */}
              <div
                ref={markdownPreviewFrame}
                className={`markdown-frame${markdownPreviewOnly ? " alone" : ""}`}
                style={markdownPreviewOnly ? undefined : { width: markdownPreviewWidth }}
              />
            </>
          )}
        </div>
      </div>
      <AnnotateMarks at={at} tabId={tabId} />
      {sendMenu.render(() => annotationEntries(at), "new-tab-menu")}
    </div>
  );
});
