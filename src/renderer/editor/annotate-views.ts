import { useSyncExternalStore } from "react";
import type { editor as MonacoEditor, IRange } from "monaco-editor";
import type { AgentId } from "../../shared/types/agents";
import { refKeyOf, type ProjectRef } from "../../shared/types/project";
import { forget } from "../identity";
import { onRefClosed } from "../ref-lifetime";
import { COMMENT_ACTION, onPill, PILL_ROOM, samePills, type AnnotateHover, type AnnotationPill } from "../ui/annotate/annotation";
import { askComment } from "../ui/annotate/ask-comment";
import { createStore } from "../ui/store";
import { editAt, formatFeedback, plainText, quoteOf, rangeContains, settled, type FileAnnotation } from "./annotate-feedback";
import { extendDiffMenu, linesRange, zoneLine, type DiffMenuEntry } from "./diff-menu";
import type { Monaco } from "./editor";

/**
 * The annotations of the working tree's files, kept outside React as the editors are
 * (editor-views.ts). They belong to the repository or worktree, not to a tab: the preview tab shows
 * the next file, and all of them are sent together. Unlike a terminal's (`tabs/annotate-views.ts`)
 * they need no mode: an editor's selection and keys are its own.
 */

/** The pills over one of a tab's editors. */
export interface AnnotateSurface {
  layer: HTMLElement;
  pills: readonly AnnotationPill[];
}

/** Replaced whole on every change — `useSyncExternalStore` compares identity. */
export interface AnnotatedTab {
  hover?: AnnotateHover;
  surfaces: readonly AnnotateSurface[];
}

/** A tab without an editor — one instance, so it compares equal. */
const NO_TAB: AnnotatedTab = { surfaces: [] };

const NO_ANNOTATIONS: readonly FileAnnotation[] = [];

/** One of a tab's two editors. */
interface AnnotatedEditor {
  editor: MonacoEditor.IStandaloneCodeEditor;
  /** The diff it is the modified side of. */
  diff?: MonacoEditor.IDiffEditor;
  layer: HTMLElement;
  /** It is the one of the two on screen. */
  isActive: () => boolean;
  /** `ANNOTATES`, for its menu's entries. */
  annotates: MonacoEditor.IContextKey<boolean>;
}

interface Session {
  ref: ProjectRef;
  tabId: string;
  monaco: Monaco;
  editors: AnnotatedEditor[];
  /** The file it shows, where that takes annotations: what both editors hold. */
  shown?: {
    path: string;
    model: MonacoEditor.ITextModel;
    /** The marks in the model, by their annotations' ids. */
    decorations: Map<number, string>;
    stop: () => void;
  };
  frame?: number;
}

/** The editor's context key: its file takes annotations. */
const ANNOTATES = "tetAnnotates";

/** By `refKey`. */
const annotationsByRef = createStore<Record<string, readonly FileAnnotation[]>>({});
/** By tab id, as `sessions`. */
const annotatedTabs = createStore<Record<string, AnnotatedTab>>({});
const sessions = new Map<string, Session>();

let nextId = 1;

function annotationsOf(ref: ProjectRef): readonly FileAnnotation[] {
  return annotationsByRef.get()[refKeyOf(ref)] ?? NO_ANNOTATIONS;
}

function annotatedTabOf(tabId: string): AnnotatedTab {
  return annotatedTabs.get()[tabId] ?? NO_TAB;
}

/** The repository's or worktree's annotations, in the order made. */
export function useAnnotations(ref: ProjectRef): readonly FileAnnotation[] {
  return useSyncExternalStore(annotationsByRef.subscribe, () => annotationsOf(ref));
}

export function useAnnotatedTab(tabId: string): AnnotatedTab {
  return useSyncExternalStore(annotatedTabs.subscribe, () => annotatedTabOf(tabId));
}

function publish({ tabId }: Session, patch: Partial<AnnotatedTab>): void {
  annotatedTabs.set({ ...annotatedTabs.get(), [tabId]: { ...annotatedTabOf(tabId), ...patch } });
}

/** Every tab of the repository or worktree marks its file anew: the numbers count over all of them. */
function change(ref: ProjectRef, annotations: readonly FileAnnotation[]): void {
  const refKey = refKeyOf(ref);
  annotationsByRef.set({ ...annotationsByRef.get(), [refKey]: annotations });
  for (const session of sessions.values()) {
    if (refKeyOf(session.ref) === refKey) {
      mark(session);
    }
  }
}

// The editors of one that closed are disposed on their own (editor-views.ts).
onRefClosed((ref) => annotationsByRef.set(forget(annotationsByRef.get(), refKeyOf(ref))));

/** Takes one of the tab's editors in: what marks its selection, and the layer its pills are drawn
 *  into. */
export function annotateEditor(
  ref: ProjectRef,
  tabId: string,
  monaco: Monaco,
  editor: MonacoEditor.IStandaloneCodeEditor,
  isActive: () => boolean,
): void {
  const session: Session = sessions.get(tabId) ?? { ref, tabId, monaco, editors: [] };
  sessions.set(tabId, session);
  const layer = document.createElement("div");
  layer.className = "annotation-layer";
  // A press on a pill is the pill's: monaco, listening further out, would move the cursor there.
  for (const type of ["pointerdown", "mousedown", "contextmenu"]) {
    layer.addEventListener(type, (event) => event.stopPropagation());
  }
  // Monaco makes its element anew for every model, and has none without one.
  editor.onDidChangeModel(() => editor.getDomNode()?.append(layer));
  const annotates = editor.createContextKey<boolean>(ANNOTATES, session.shown !== undefined);
  const diff = monaco.editor.getDiffEditors().find((candidate) => candidate.getModifiedEditor() === editor);
  session.editors.push({ editor, diff, layer, isActive, annotates });
  if (diff) {
    const takes = (): boolean => session.shown !== undefined;
    extendDiffMenu(monaco, diff, takes, (lineChange) => changeEntries(session, diff, lineChange));
    // Moves the removed lines.
    diff.onDidUpdateDiff(() => requestDraw(session));
  }

  editor.addAction({
    id: "tet.annotateComment",
    label: COMMENT_ACTION,
    precondition: `editorHasSelection && ${ANNOTATES}`,
    contextMenuGroupId: "2_annotate",
    run: () => void commentOnSelection(tabId),
  });

  editor.onMouseMove(({ event, target }) => {
    // The pill says for itself what it holds.
    if (onPill(event.browserEvent)) {
      return;
    }
    const at = target.type === monaco.editor.MouseTargetType.CONTENT_TEXT && event.browserEvent.buttons === 0 ? target.position : null;
    const found = at && annotationAt(session, at.lineNumber, at.column);
    setHover(tabId, found ? { id: found.id, x: event.browserEvent.clientX, y: event.browserEvent.clientY } : undefined);
  });
  editor.onMouseLeave(() => setHover(tabId, undefined));
  editor.onDidScrollChange(() => {
    setHover(tabId, undefined);
    requestDraw(session);
  });
  editor.onDidLayoutChange(() => requestDraw(session));
  // A fold, an unchanged region collapsed or expanded.
  editor.onDidContentSizeChange(() => requestDraw(session));
  publish(session, { surfaces: [...annotatedTabOf(tabId).surfaces, { layer, pills: [] }] });
  requestDraw(session);
}

/** The tab's editors show the working tree's file: its annotations are marked where their text stands
 *  now, the file having changed with no tab on it. */
export function showAnnotations(tabId: string, path: string, model: MonacoEditor.ITextModel): void {
  const session = sessions.get(tabId);
  if (!session) {
    return;
  }
  const listening = model.onDidChangeContent((event) => follow(session, event));
  session.shown = {
    path,
    model,
    decorations: new Map(),
    stop: () => listening.dispose(),
  };
  for (const { annotates } of session.editors) {
    annotates.set(true);
  }
  const content = plainText(model.getValue());
  change(
    session.ref,
    annotationsOf(session.ref).map((annotation) => (annotation.path === path ? settled(annotation, content) : annotation)),
  );
}

/** The tab's editors let go of their file; the model goes with its marks. */
export function hideAnnotations(tabId: string): void {
  const session = sessions.get(tabId);
  if (!session?.shown) {
    return;
  }
  session.shown.stop();
  session.shown = undefined;
  for (const { annotates } of session.editors) {
    annotates.set(false);
  }
  publish(session, { hover: undefined });
  requestDraw(session);
}

/** The tab closed, its editors gone with their layers. */
export function dropAnnotatedTab(tabId: string): void {
  const session = sessions.get(tabId);
  if (session?.frame !== undefined) {
    cancelAnimationFrame(session.frame);
  }
  sessions.delete(tabId);
  annotatedTabs.set(forget(annotatedTabs.get(), tabId));
}

/**
 * The shown file's annotations after an edit: moved by monaco's own tracking (`decorations`), with
 * the text they have now where a part of it was edited. One whose text was replaced as a whole is
 * looked for, as an outside change replaces the whole file (`foldIn`, editor-views.ts): monaco would
 * leave the mark in its place, on other text.
 */
function follow(session: Session, event: MonacoEditor.IModelContentChangedEvent): void {
  const { shown } = session;
  if (!shown) {
    return;
  }
  let content: string | undefined;
  const followed = (annotation: FileAnnotation): FileAnnotation => {
    if (annotation.removed) {
      return annotation;
    }
    const decoration = shown.decorations.get(annotation.id);
    const edits = event.isFlush ? [] : event.changes.map(({ range }) => editAt(annotation.range, range));
    const range = decoration === undefined || event.isFlush || edits.includes("across") ? null : shown.model.getDecorationRange(decoration);
    const text = range && plainText(shown.model.getValueInRange(range));
    if (!range || !text?.trim()) {
      return settled(annotation, (content ??= plainText(shown.model.getValue())));
    }
    const { startLineNumber, startColumn, endLineNumber, endColumn } = range;
    const moved = { ...annotation, text, range: { startLineNumber, startColumn, endLineNumber, endColumn } };
    return text === annotation.text && range.equalsRange(annotation.range) ? annotation : moved;
  };
  const annotations = annotationsOf(session.ref);
  const next = annotations.map((annotation) => (annotation.path === shown.path ? followed(annotation) : annotation));
  // One looked for may be where it was, its mark not.
  if (content !== undefined || next.some((annotation, index) => annotation !== annotations[index])) {
    change(session.ref, next);
  }
}

/** The annotations standing in the tab's file, each with the number it has among them all. */
function standing(session: Session): { annotation: FileAnnotation; number: number }[] {
  return annotationsOf(session.ref)
    .map((annotation, index) => ({ annotation, number: index + 1 }))
    .filter(({ annotation }) => annotation.path === session.shown?.path && !annotation.gone);
}

/** Of several, the latest, which lies on top. */
function annotationAt(session: Session, line: number, column: number): FileAnnotation | undefined {
  return standing(session)
    .filter(({ annotation }) => rangeContains(annotation.range, line, column))
    .pop()?.annotation;
}

/** The marks in the tab's model, which both editors draw, and the pills over each. */
function mark(session: Session): void {
  const { shown } = session;
  if (shown) {
    // What a change removed is drawn by the diff, out of reach of a decoration.
    const marked = standing(session).filter(({ annotation }) => !annotation.removed);
    const ids = shown.model.deltaDecorations(
      [...shown.decorations.values()],
      marked.map(({ annotation }) => ({
        range: annotation.range,
        options: {
          className: "annotation-mark annotation-kind-comment",
          stickiness: session.monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
          // Over the diff's own fill.
          zIndex: 1,
        },
      })),
    );
    shown.decorations = new Map(marked.map(({ annotation }, index) => [annotation.id, ids[index]]));
  }
  requestDraw(session);
}

function requestDraw(session: Session): void {
  session.frame ??= requestAnimationFrame(() => {
    session.frame = undefined;
    draw(session);
  });
}

/** Each pill right after its text, kept on screen where that ends at the edge; none where its line is
 *  folded or out of sight. Only moves the store when they differ: a draw follows every scroll. */
function draw(session: Session): void {
  const { surfaces } = annotatedTabOf(session.tabId);
  const next = session.editors.map((annotated, index): AnnotateSurface => {
    const pills = pillsOf(session, annotated);
    return samePills(surfaces[index].pills, pills) ? surfaces[index] : { layer: annotated.layer, pills };
  });
  if (next.some((surface, index) => surface !== surfaces[index])) {
    publish(session, { surfaces: next });
  }
}

function pillsOf(session: Session, annotated: AnnotatedEditor): AnnotationPill[] {
  const { contentLeft, contentWidth } = annotated.editor.getLayoutInfo();
  return standing(session).flatMap(({ annotation, number }): AnnotationPill[] => {
    const at = annotation.removed ? removedEnd(session.monaco, annotated, annotation) : textEnd(annotated, annotation);
    if (!at || at.left < contentLeft) {
      return [];
    }
    const left = Math.min(at.left, contentLeft + contentWidth - PILL_ROOM);
    return [{ id: annotation.id, number, kind: "comment", left, top: at.top + at.height / 2 }];
  });
}

type Place = { left: number; top: number; height: number };

function textEnd({ editor }: AnnotatedEditor, { range }: FileAnnotation): Place | undefined {
  const { endLineNumber: lineNumber, endColumn: column } = range;
  const visible = editor.getVisibleRanges().some((lines) => lines.startLineNumber <= lineNumber && lineNumber <= lines.endLineNumber);
  return visible ? (editor.getScrolledVisiblePosition({ lineNumber, column }) ?? undefined) : undefined;
}

/** Where the last of the removed lines ends, in the zone the diff draws them in: none without that
 *  change, or without a diff. */
function removedEnd(monaco: Monaco, { editor, diff }: AnnotatedEditor, { text, range }: FileAnnotation): Place | undefined {
  const distance = (lineChange: MonacoEditor.ILineChange): number => Math.abs(zoneLine(lineChange) - range.startLineNumber);
  const [found] = (diff?.getLineChanges() ?? [])
    .filter((lineChange) => diff && removedText(diff, lineChange) === text)
    .sort((a, b) => distance(a) - distance(b));
  const model = editor.getModel();
  if (!found || !model) {
    return undefined;
  }
  const { lineHeight: height, typicalHalfwidthCharacterWidth } = editor.getOption(
    monaco.editor.EditorOption.fontInfo,
  ) as MonacoEditor.FontInfo;
  const lines = text.split("\n");
  const after = zoneLine(found);
  const top = (after === 0 ? 0 : editor.getBottomForLineNumber(after)) + (lines.length - 1) * height - editor.getScrollTop();
  const width = lines[lines.length - 1].replace(/\t/g, " ".repeat(model.getOptions().tabSize)).length * typicalHalfwidthCharacterWidth;
  const left = editor.getLayoutInfo().contentLeft + width - editor.getScrollLeft();
  return top + height > 0 && top < editor.getLayoutInfo().height ? { left, top, height } : undefined;
}

/** The lines a change removed, as `plainText` has them: empty without any. */
function removedText(diff: MonacoEditor.IDiffEditor, { originalStartLineNumber, originalEndLineNumber }: MonacoEditor.ILineChange): string {
  const original = diff.getModel()?.original;
  return original && originalEndLineNumber > 0
    ? plainText(original.getValueInRange(linesRange(original, originalStartLineNumber, originalEndLineNumber)))
    : "";
}

/** The annotation the pointer came onto, or left. */
export function setHover(tabId: string, hover: AnnotateHover | undefined): void {
  const session = sessions.get(tabId);
  if (session && annotatedTabOf(tabId).hover?.id !== hover?.id) {
    publish(session, { hover });
  }
}

/** What an annotation is made of. */
type SelectedText = Pick<FileAnnotation, "path" | "range" | "text" | "removed">;

/** The text of the tab's file in `range`; undefined for nothing but whitespace. */
function textIn({ shown }: Session, range: IRange): SelectedText | undefined {
  const text = shown ? plainText(shown.model.getValueInRange(range)) : "";
  return shown && text.trim() !== "" ? { path: shown.path, range, text } : undefined;
}

/** What is selected in the tab's editor on screen. A selection of whole lines ends with the last of
 *  them, not at the start of the line after. */
function readSelection(session: Session): SelectedText | undefined {
  const selection = activeEditor(session)?.getSelection();
  if (!session.shown || !selection) {
    return undefined;
  }
  const { startLineNumber, startColumn, endLineNumber, endColumn } = selection;
  const wholeLines = endColumn === 1 && endLineNumber > startLineNumber;
  const end = wholeLines ? linesRange(session.shown.model, startLineNumber, endLineNumber - 1) : selection;
  return textIn(session, { startLineNumber, startColumn, endLineNumber: end.endLineNumber, endColumn: end.endColumn });
}

/** What a change is marked by: the lines it put in, or without any the removed ones. */
function readChange(session: Session, diff: MonacoEditor.IDiffEditor, lineChange: MonacoEditor.ILineChange): SelectedText | undefined {
  const { shown } = session;
  const { modifiedStartLineNumber, modifiedEndLineNumber } = lineChange;
  if (!shown) {
    return undefined;
  }
  const putIn =
    modifiedEndLineNumber > 0 ? textIn(session, linesRange(shown.model, modifiedStartLineNumber, modifiedEndLineNumber)) : undefined;
  if (putIn) {
    return putIn;
  }
  const text = removedText(diff, lineChange);
  const lineNumber = zoneLine(lineChange);
  const range = { startLineNumber: lineNumber, startColumn: 1, endLineNumber: lineNumber, endColumn: 1 };
  return text.trim() === "" ? undefined : { path: shown.path, range, text, removed: true };
}

function changeEntries(session: Session, diff: MonacoEditor.IDiffEditor, lineChange: MonacoEditor.ILineChange): DiffMenuEntry[] {
  const selected = readChange(session, diff, lineChange);
  return selected ? [{ id: "tet.annotateComment", label: COMMENT_ACTION, run: () => void commentOn(session, selected) }] : [];
}

function activeEditor(session: Session): MonacoEditor.IStandaloneCodeEditor | undefined {
  return session.editors.find(({ isActive }) => isActive())?.editor;
}

/** Asks for the comment on what is selected in the tab. The selection goes with it made, for its mark
 *  to show. */
export async function commentOnSelection(tabId: string): Promise<void> {
  const session = sessions.get(tabId);
  const selected = session && readSelection(session);
  if (selected && (await commentOn(session, selected))) {
    const editor = activeEditor(session);
    const end = editor?.getSelection()?.getEndPosition();
    if (end) {
      editor?.setPosition(end);
    }
  }
}

/** Asks for the comment and marks the text with it; false when cancelled. */
async function commentOn(session: Session, selected: SelectedText): Promise<boolean> {
  const comment = await askIn(session, selected.text);
  if (comment === null) {
    return false;
  }
  const annotation: FileAnnotation = { ...selected, id: nextId++, comment, gone: false };
  const { shown } = session;
  // The file may have changed while the comment was asked for.
  const added = shown?.path === selected.path ? settled(annotation, plainText(shown.model.getValue())) : annotation;
  change(session.ref, [...annotationsOf(session.ref), added]);
  return true;
}

export async function editComment(tabId: string, annotationId: number): Promise<void> {
  const session = sessions.get(tabId);
  const annotation = session && annotationsOf(session.ref).find(({ id }) => id === annotationId);
  const comment = annotation ? await askIn(session, annotation.text, annotation.comment) : null;
  if (session && comment !== null) {
    change(
      session.ref,
      annotationsOf(session.ref).map((other) => (other.id === annotationId ? { ...other, comment } : other)),
    );
  }
}

/** Asks for the comment, and gives the focus to the editor again: a menu's entry or a pill has it. */
async function askIn(session: Session, text: string, current?: string): Promise<string | null> {
  const comment = await askComment(quoteOf(text), current);
  activeEditor(session)?.focus();
  return comment;
}

export function removeAnnotation(tabId: string, annotationId: number): void {
  const session = sessions.get(tabId);
  if (session) {
    setHover(tabId, undefined);
    change(
      session.ref,
      annotationsOf(session.ref).filter(({ id }) => id !== annotationId),
    );
    activeEditor(session)?.focus();
  }
}

/** Every annotation of the repository or worktree goes. */
export function clearAnnotations(ref: ProjectRef): void {
  change(ref, NO_ANNOTATIONS);
}

/** An agent's tab the annotations can be sent to. */
export interface AnnotateTarget {
  tabId: string;
  agentId: AgentId;
  label: string;
  /** Its agent stands on a question: what is typed would land in a list of answers, so nothing is
   *  sent. */
  waiting: boolean;
}

/** The tabs of the repository or worktree the annotations can be sent to, and what types into one of
 *  them and shows it, false where it is none any longer. Set by `useAnnotateTargets`. */
export interface AnnotateTargets {
  list: (ref: ProjectRef) => AnnotateTarget[];
  type: (ref: ProjectRef, tabId: string, text: string) => boolean;
}

let targets: AnnotateTargets | undefined;

export function setAnnotateTargets(handler: AnnotateTargets): () => void {
  targets = handler;
  return () => {
    if (targets === handler) {
      targets = undefined;
    }
  };
}

/** The files the annotations are on. */
export function annotatedPaths(ref: ProjectRef): string[] {
  return [...new Set(annotationsOf(ref).map(({ path }) => path))];
}

export function annotateTargets(ref: ProjectRef): AnnotateTarget[] {
  return targets?.list(ref) ?? [];
}

/** Types the repository's or worktree's annotations into the agent's prompt, without Enter, and drops
 *  them. Their lines are read off the disk, as the agent will: a file no tab is on may have changed. */
export async function sendAnnotations(ref: ProjectRef, tabId: string): Promise<void> {
  const sent = annotationsOf(ref);
  const paths = annotatedPaths(ref);
  const contents = new Map(
    await Promise.all(paths.map(async (path) => [path, plainText((await window.tet.repository.readFile(ref, path)).content)] as const)),
  );
  const feedback = formatFeedback(sent.map((annotation) => settled(annotation, contents.get(annotation.path) ?? "")));
  if (sent.length > 0 && targets?.type(ref, tabId, feedback)) {
    change(
      ref,
      annotationsOf(ref).filter(({ id }) => !sent.some((annotation) => annotation.id === id)),
    );
  }
}
