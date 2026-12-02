import type { editor as MonacoEditor, IRange } from "monaco-editor";
import type { IAction } from "monaco-editor/base/common/actions.js";
import type { Monaco } from "./editor";

/** The first entry of monaco's menu, and of no other menu of its. */
const COPY_ACTION = "diff.clipboard.copyDeletedContent";

const LIGHTBULB = "diff-lightbulb";

export interface DiffMenuEntry {
  id: string;
  label: string;
  run: () => void;
}

/** What monaco's menu gets: the entries of the change whose removed lines the pointer is on. */
let zoneEntries: (() => DiffMenuEntry[]) | undefined;

let extended = false;

/**
 * Offers `entriesOf` a change in the menu of its lightbulb, while the file `takes` any: monaco's own,
 * which stands beside the lines the change removed in an inline diff, and one beside those it put in,
 * on the line under the pointer, which monaco has none for.
 */
export function extendDiffMenu(
  monaco: Monaco,
  diff: MonacoEditor.IDiffEditor,
  takes: () => boolean,
  entriesOf: (change: MonacoEditor.ILineChange) => DiffMenuEntry[],
): void {
  extendMonacoMenu(monaco);
  const editor = diff.getModifiedEditor();
  const decorations = editor.createDecorationsCollection();
  let shownLine: number | undefined;
  // The line the zone under the pointer stands after.
  let zone: number | undefined;
  // The changes of either text, and how many of them the diff is made with.
  let edits = 0;
  let diffed = 0;

  const changeWhere = (matches: (change: MonacoEditor.ILineChange) => boolean): MonacoEditor.ILineChange | undefined =>
    takes() && edits === diffed ? diff.getLineChanges()?.find(matches) : undefined;
  const changeAt = (lineNumber: number): MonacoEditor.ILineChange | undefined =>
    changeWhere((change) => change.modifiedStartLineNumber <= lineNumber && lineNumber <= change.modifiedEndLineNumber);
  const entriesInZone = (): DiffMenuEntry[] => {
    const change = changeWhere((candidate) => candidate.originalEndLineNumber > 0 && zoneLine(candidate) === zone);
    return change ? entriesOf(change) : [];
  };
  const show = (lineNumber: number | undefined): void => {
    if (lineNumber === shownLine) {
      return;
    }
    shownLine = lineNumber;
    const options = { firstLineDecorationClassName: `${LIGHTBULB} codicon codicon-light-bulb` };
    decorations.set(lineNumber === undefined ? [] : [{ range: new monaco.Range(lineNumber, 1, lineNumber, 1), options }]);
  };
  const edited = (): void => {
    edits++;
    show(undefined);
  };

  editor.onMouseMove(({ target }) => {
    const lineNumber = lineUnder(monaco, target);
    show(lineNumber !== undefined && changeAt(lineNumber) ? lineNumber : undefined);
    const left = zone;
    zone = zoneUnder(monaco, target);
    if (zone !== undefined) {
      zoneEntries = entriesInZone;
    }
    if (zone !== undefined || left !== undefined) {
      // Monaco moves its lightbulb after this.
      requestAnimationFrame(() => hideCoveredSigns(editor));
    }
  });
  editor.onMouseDown(({ event, target }) => {
    const { element, position } = target;
    const change = event.leftButton && element?.classList.contains(LIGHTBULB) && position ? changeAt(position.lineNumber) : undefined;
    if (!element || !change) {
      return;
    }
    // The menu closes on a press elsewhere, and would on this one.
    event.preventDefault();
    const { bottom, height } = element.getBoundingClientRect();
    const made = edits;
    // While the menu is open an agent may write the file, or open another in the tab.
    const revert = (): void => {
      if (edits === made) {
        revertChange(diff, change);
      }
    };
    const readOnly = editor.getOption(monaco.editor.EditorOption.readOnly);
    const reverts: DiffMenuEntry[] = readOnly ? [] : [{ id: "tet.revertChange", label: "Revert this change", run: revert }];
    monaco.contextMenus.showContextMenu({
      domForShadowRoot: editor.getDomNode() ?? undefined,
      getAnchor: () => ({ x: event.posx, y: bottom + Math.floor(height / 3) }),
      getActions: () => monaco.Separator.join(reverts.map(monaco.toAction), entriesOf(change).map(monaco.toAction)),
      autoSelectFirstItem: true,
    });
  });
  editor.onDidChangeModel(edited);
  editor.onDidChangeModelContent(edited);
  diff.getOriginalEditor().onDidChangeModelContent(edited);
  diff.onDidUpdateDiff(() => {
    diffed = edits;
  });
  diff.onDidDispose(() => {
    if (zoneEntries === entriesInZone) {
      zoneEntries = undefined;
    }
  });
}

/** Monaco builds the menu of its lightbulb without a way in, so it is extended as it is shown. */
function extendMonacoMenu({ contextMenus, Separator, toAction }: Monaco): void {
  if (extended) {
    return;
  }
  extended = true;
  const show = contextMenus.showContextMenu.bind(contextMenus);
  const withEntries = (actions: readonly IAction[]): readonly IAction[] =>
    actions.some(({ id }) => id === COPY_ACTION) ? Separator.join(actions, (zoneEntries?.() ?? []).map(toAction)) : actions;
  contextMenus.showContextMenu = (delegate) => {
    const { getActions } = delegate;
    show(getActions ? { ...delegate, getActions: () => withEntries(getActions()) } : delegate);
  };
}

/** The minus sign under monaco's lightbulb, as the plus sign under ours (`styles.css`): of these two
 *  only their place tells that they share a line. */
function hideCoveredSigns(editor: MonacoEditor.ICodeEditor): void {
  const bulbs = editor.getDomNode()?.querySelectorAll<HTMLElement>(".inline-deleted-margin-view-zone > .lightbulb-glyph");
  for (const { style, parentElement } of bulbs ?? []) {
    for (const sign of parentElement?.querySelectorAll<HTMLElement>(".delete-sign") ?? []) {
      sign.classList.toggle("covered", style.visibility === "visible" && style.top === sign.style.top);
    }
  }
}

/** None in a zone, nor below the last line. */
function lineUnder({ editor: { MouseTargetType } }: Monaco, target: MonacoEditor.IMouseTarget): number | undefined {
  const { GUTTER_LINE_NUMBERS, GUTTER_LINE_DECORATIONS, CONTENT_EMPTY, CONTENT_TEXT } = MouseTargetType;
  if (target.type === GUTTER_LINE_NUMBERS || target.type === GUTTER_LINE_DECORATIONS || target.type === CONTENT_EMPTY) {
    return target.detail.isAfterLines ? undefined : target.position.lineNumber;
  }
  return target.type === CONTENT_TEXT ? target.position.lineNumber : undefined;
}

/** The line the zone stands after, 0 for one before the first. Not its `afterLineNumber`, which monaco
 *  makes the first line there. */
function zoneUnder({ editor: { MouseTargetType } }: Monaco, target: MonacoEditor.IMouseTarget): number | undefined {
  return target.type === MouseTargetType.GUTTER_VIEW_ZONE || target.type === MouseTargetType.CONTENT_VIEW_ZONE
    ? (target.detail.positionBefore?.lineNumber ?? 0)
    : undefined;
}

/** The line the zone of a change's removed lines stands after. Of a change that put no lines in their
 *  place, monaco names the line before. */
export function zoneLine({ modifiedStartLineNumber, modifiedEndLineNumber }: MonacoEditor.ILineChange): number {
  return modifiedEndLineNumber === 0 ? modifiedStartLineNumber : modifiedStartLineNumber - 1;
}

/** Of a change that put lines in, as the entry of monaco's menu, which it keeps to itself. */
function revertChange(diff: MonacoEditor.IDiffEditor, change: MonacoEditor.ILineChange): void {
  const editor = diff.getModifiedEditor();
  const models = diff.getModel();
  if (!models) {
    return;
  }
  const { originalStartLineNumber, originalEndLineNumber, modifiedStartLineNumber, modifiedEndLineNumber } = change;
  const edit =
    originalEndLineNumber > 0
      ? {
          range: linesRange(models.modified, modifiedStartLineNumber, modifiedEndLineNumber),
          text: models.original.getValueInRange(linesRange(models.original, originalStartLineNumber, originalEndLineNumber)),
        }
      : { range: withLineBreak(models.modified, modifiedStartLineNumber, modifiedEndLineNumber), text: "" };
  editor.pushUndoStop();
  editor.executeEdits("diff-menu", [edit]);
  editor.pushUndoStop();
  editor.focus();
}

/** Whole lines, without the break after the last; what of them the model has. */
export function linesRange(model: MonacoEditor.ITextModel, startLineNumber: number, endLineNumber: number): IRange {
  return model.validateRange({ startLineNumber, startColumn: 1, endLineNumber, endColumn: Number.MAX_SAFE_INTEGER });
}

/** Whole lines and the break that goes with them: the one before where they end the file. */
function withLineBreak(model: MonacoEditor.ITextModel, startLineNumber: number, endLineNumber: number): IRange {
  const lines = linesRange(model, startLineNumber, endLineNumber);
  if (endLineNumber < model.getLineCount()) {
    return { ...lines, endLineNumber: endLineNumber + 1, endColumn: 1 };
  }
  return startLineNumber > 1
    ? { ...lines, startLineNumber: startLineNumber - 1, startColumn: model.getLineMaxColumn(startLineNumber - 1) }
    : lines;
}
