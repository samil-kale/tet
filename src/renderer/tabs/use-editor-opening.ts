import { useCallback, useEffect, type Dispatch, type RefObject, type SetStateAction } from "react";
import { refKeyOf } from "../../shared/types/project";
import type { ProjectRef } from "../../shared/types/project";
import { sameTracked } from "../../shared/types/providers";
import { forget } from "../identity";
import {
  nextEditorTabId,
  setContactGoneHandler,
  setIssueGoneHandler,
  setTrackedTabHandler,
  setRevealHandler,
  showsSame,
  type EditorTab,
  type OpenEditor,
} from "../editor/editor-tab";
import {
  canDiscardEdits,
  disposeEditor,
  keepEditor,
  openEditorFile,
  openMarkdownPreview,
  previewEditorTab,
  revealEditorMatch,
  showDiff,
} from "../editor/editor-views";
import type { PaneId } from "./pane-layout";

/**
 * Opening and closing editor tabs. The tabs themselves (`editorTabs`) are the caller's, since its
 * layout reads them before this can run; `activateTab` is that layout's, `activateRef` makes a
 * repository or worktree active, `activeRef` is the active one.
 */
export function useEditorOpening(
  editorTabsRef: RefObject<Record<string, EditorTab[]>>,
  setEditorTabs: Dispatch<SetStateAction<Record<string, EditorTab[]>>>,
  activateTab: (refKey: string, tabId: string, paneId?: PaneId) => void,
  activateRef: (refKey: string) => void,
  activeRef: ProjectRef | null,
) {
  /**
   * Shows a file in an editor tab (the preview rule: `editor-tab.ts`), the way `how` asks for
   * (`OpenEditor`). A path already open is brought to front, kept if asked; else the preview tab
   * takes it, unless `keep`; else a new tab. The editor is told before the tab draws, since the tab
   * attaches what it made; the tab is activated before it appears in the strip, as a new terminal tab
   * is — both in one handler, so the layout and the list agree on the first render.
   *
   * A tab already open only ever has its diff switched on, never off, so opening a file again
   * leaves what the user chose there (`showDiff`).
   *
   * Handed as is to every way in but the changes list (`openActiveDiff`): the file itself, in the
   * repository or worktree the view names. Answers the tab, for a way in that places it itself.
   */
  const openEditor = useCallback(
    (ref: ProjectRef, path: string, how: OpenEditor = {}) => {
      const refKey = refKeyOf(ref);
      const open = editorTabsRef.current[refKey]?.find((tab) =>
        showsSame(tab, { path, commit: how.commit, tracked: how.tracked, contact: how.contact }),
      );
      const preview = how.keep ? undefined : previewEditorTab(ref);
      let tabId: string;
      if (open) {
        tabId = open.tabId;
        if (how.keep) {
          keepEditor(tabId);
        }
        if (how.markdownPreview) {
          openMarkdownPreview(tabId);
        }
        if (how.diff) {
          showDiff(tabId, true);
        }
        if (how.reveal) {
          revealEditorMatch(tabId, how.reveal);
        }
      } else if (preview !== undefined) {
        tabId = preview;
        openEditorFile(ref, tabId, path, true, how);
        setEditorTabs((current) => ({
          ...current,
          [refKey]: (current[refKey] ?? []).map((tab) =>
            tab.tabId === tabId ? { ...tab, path, commit: how.commit, tracked: how.tracked, contact: how.contact } : tab,
          ),
        }));
      } else {
        tabId = nextEditorTabId();
        openEditorFile(ref, tabId, path, how.keep !== true, how);
        setEditorTabs((current) => ({
          ...current,
          [refKey]: [...(current[refKey] ?? []), { tabId, ref, path, commit: how.commit, tracked: how.tracked, contact: how.contact }],
        }));
      }
      if (!how.background) {
        activateTab(refKey, tabId);
      }
      return tabId;
    },
    [activateTab, editorTabsRef, setEditorTabs],
  );

  // A file, issue, change request or contact the control channel asked for, brought to front unless in
  // the background.
  useEffect(
    () =>
      window.tet.repository.onOpenEditor(({ ref, path, keep, background, tracked, contact }) => {
        if (!background) {
          activateRef(refKeyOf(ref));
        }
        openEditor(ref, path, { keep, background, tracked, contact });
      }),
    [openEditor, activateRef],
  );
  // A path ctrl-clicked in a terminal, or linked from a Markdown preview.
  useEffect(() => setRevealHandler(openEditor), [openEditor]);

  /** The changes list's, the one view that opens a file against HEAD. */
  const openActiveDiff = useCallback(
    (path: string, how?: OpenEditor) => {
      if (activeRef) {
        openEditor(activeRef, path, { ...how, diff: true });
      }
    },
    [activeRef, openEditor],
  );

  /** Disposes the editors; the layout collapses a pane left empty. By `refKey`. */
  const closeEditors = useCallback(
    (refKey: string, tabIds: string[]) => {
      void canDiscardEdits(tabIds).then((discard) => {
        if (!discard) {
          return;
        }
        setEditorTabs((current) => {
          const rest = (current[refKey] ?? []).filter((tab) => !tabIds.includes(tab.tabId));
          return rest.length > 0 ? { ...current, [refKey]: rest } : forget(current, refKey);
        });
        for (const tabId of tabIds) {
          disposeEditor(tabId);
        }
      });
    },
    [setEditorTabs],
  );

  useEffect(
    () =>
      setTrackedTabHandler((ref, tabId) => {
        activateRef(refKeyOf(ref));
        activateTab(refKeyOf(ref), tabId);
      }),
    [activateTab, activateRef],
  );

  useEffect(
    () =>
      setIssueGoneHandler((projectId, number) => {
        for (const [refKey, tabs] of Object.entries(editorTabsRef.current)) {
          const gone = tabs.filter((tab) => tab.ref.projectId === projectId && sameTracked(tab.tracked, { kind: "issue", number }));
          if (gone.length > 0) {
            closeEditors(
              refKey,
              gone.map((tab) => tab.tabId),
            );
          }
        }
      }),
    [closeEditors, editorTabsRef],
  );

  useEffect(
    () =>
      setContactGoneHandler((contactId, projectId) => {
        for (const [refKey, tabs] of Object.entries(editorTabsRef.current)) {
          const gone = tabs.filter((tab) => tab.contact === contactId && (projectId === undefined || tab.ref.projectId === projectId));
          if (gone.length > 0) {
            closeEditors(
              refKey,
              gone.map((tab) => tab.tabId),
            );
          }
        }
      }),
    [closeEditors, editorTabsRef],
  );

  return { openEditor, openActiveDiff, closeEditors };
}
