import type { IRange } from "monaco-editor";
import { feedbackLine } from "../ui/annotate/annotation";

/** What annotated files keep and say, apart from monaco: pure, so a test needs no editor. */

export interface FileAnnotation {
  /** Identity across removals; the number a view shows is the position in the list. */
  id: number;
  /** Repository-relative path of its file. */
  path: string;
  /** The marked text as `plainText` has it. */
  text: string;
  comment: string;
  /** Where the text stands in the file, or last stood. */
  range: IRange;
  /** The text stands in the file no longer: it shows no more, and stays in the list. */
  gone: boolean;
  /** The text is what a change removed from the file; `range` is empty, where it stood. */
  removed?: boolean;
}

/** A file's text as monaco counts it: without the BOM, a line break one character. */
export function plainText(content: string): string {
  return content.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
}

/**
 * Where an annotation's text stands in `content` (`plainText`): where it was, else in the same
 * column, moved by the fewest lines. Undefined where it stands nowhere.
 */
export function locateText(content: string, range: IRange, text: string): IRange | undefined {
  let found: { line: number; distance: number } | undefined;
  let line = 1;
  let lineStart = 0;
  for (let at = content.indexOf(text); at >= 0; at = content.indexOf(text, at + 1)) {
    for (let end = content.indexOf("\n", lineStart); end >= 0 && end < at; end = content.indexOf("\n", lineStart)) {
      line++;
      lineStart = end + 1;
    }
    if (at - lineStart + 1 !== range.startColumn) {
      continue;
    }
    const distance = Math.abs(line - range.startLineNumber);
    if (found && distance >= found.distance) {
      break;
    }
    found = { line, distance };
  }
  if (!found) {
    return undefined;
  }
  const lines = text.split("\n");
  return {
    startLineNumber: found.line,
    startColumn: range.startColumn,
    endLineNumber: found.line + lines.length - 1,
    endColumn: (lines.length === 1 ? range.startColumn : 1) + lines[lines.length - 1].length,
  };
}

/** The annotation with its place in `content`, itself where nothing changed. */
export function settled(annotation: FileAnnotation, content: string): FileAnnotation {
  if (annotation.removed) {
    return annotation;
  }
  const range = locateText(content, annotation.range, annotation.text);
  if (!range) {
    return annotation.gone ? annotation : { ...annotation, gone: true };
  }
  return !annotation.gone && range.startLineNumber === annotation.range.startLineNumber
    ? annotation
    : { ...annotation, range, gone: false };
}

/** A text's first line with something on it. */
export function quoteOf(text: string): string {
  return text.trimStart().split("\n")[0].trimEnd();
}

/** How an edit lies to a range, both in the text before it: `beside` leaves the range its text,
 *  `inside` edits a part of it, `across` replaces the whole of it or more. */
export function editAt(range: IRange, edit: IRange): "beside" | "inside" | "across" {
  const start = comparePosition(edit.startLineNumber, edit.startColumn, range.startLineNumber, range.startColumn);
  const end = comparePosition(edit.endLineNumber, edit.endColumn, range.endLineNumber, range.endColumn);
  if (
    comparePosition(edit.endLineNumber, edit.endColumn, range.startLineNumber, range.startColumn) <= 0 ||
    comparePosition(edit.startLineNumber, edit.startColumn, range.endLineNumber, range.endColumn) >= 0
  ) {
    return "beside";
  }
  return start >= 0 && end <= 0 && (start > 0 || end < 0) ? "inside" : "across";
}

function comparePosition(line: number, column: number, otherLine: number, otherColumn: number): number {
  return line - otherLine || column - otherColumn;
}

export function rangeContains(range: IRange, line: number, column: number): boolean {
  if (line < range.startLineNumber || line > range.endLineNumber) {
    return false;
  }
  if (line === range.startLineNumber && column < range.startColumn) {
    return false;
  }
  return line !== range.endLineNumber || column < range.endColumn;
}

/** Where the agent finds an annotation's text, and what says it: its first line, for the rest stands
 *  there; all of it where it stands there no longer. */
function quotedPlace({ path, range, text, gone, removed }: FileAnnotation): string {
  if (gone || removed) {
    return `${path} (${removed ? "removed" : "text changed"}) "${text.replace(/\s+/g, " ").trim()}"`;
  }
  const { startLineNumber: start, endLineNumber: end } = range;
  return `${path}:${start === end ? start : `${start}-${end}`} "${quoteOf(text)}"`;
}

/** The feedback typed into the agent's prompt: one numbered line per annotation, in the order made. */
export function formatFeedback(annotations: readonly FileAnnotation[]): string {
  const lines = annotations.map((annotation, index) =>
    feedbackLine(index, { kind: "comment", comment: annotation.comment }, quotedPlace(annotation)),
  );
  return `Annotations on files\n\n${lines.join("\n")}`;
}
