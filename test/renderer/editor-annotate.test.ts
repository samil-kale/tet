import * as assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  editAt,
  formatFeedback,
  locateText,
  plainText,
  quoteOf,
  rangeContains,
  settled,
  type FileAnnotation,
} from "../../src/renderer/editor/annotate-feedback";

/** editor/annotate-feedback.ts: what annotated files keep and say, apart from monaco. */

function range(startLineNumber: number, startColumn: number, endLineNumber: number, endColumn: number): FileAnnotation["range"] {
  return { startLineNumber, startColumn, endLineNumber, endColumn };
}

function annotation(partial: Partial<FileAnnotation>): FileAnnotation {
  return { id: 1, path: "src/a.ts", text: "b", comment: "Why?", range: range(2, 1, 2, 2), gone: false, ...partial };
}

describe("plainText", () => {
  it("drops the BOM and makes every line break one character", () => {
    assert.equal(plainText("\uFEFFa\r\nb\rc\n"), "a\nb\nc\n");
  });
});

describe("locateText", () => {
  it("answers its own place while the text stands there, however often it stands elsewhere", () => {
    assert.deepEqual(locateText("x\nx\nx\n", range(2, 1, 2, 2), "x"), range(2, 1, 2, 2));
  });

  it("finds a text that moved down or up, by the fewest lines", () => {
    assert.deepEqual(locateText("a\nb\nc\nfail", range(2, 1, 2, 5), "fail"), range(4, 1, 4, 5));
    assert.deepEqual(locateText("fail\na\nb", range(3, 1, 3, 5), "fail"), range(1, 1, 1, 5));
    assert.equal(locateText("fail\na\na\na\nfail", range(4, 1, 4, 5), "fail")?.startLineNumber, 5);
  });

  it("moves a range of several lines as a whole", () => {
    assert.deepEqual(locateText("new\n  one\n  two three", range(1, 3, 2, 6), "one\n  two"), range(2, 3, 3, 6));
  });

  it("takes the text in its own column alone", () => {
    assert.equal(locateText("  fail", range(1, 1, 1, 5), "fail"), undefined);
    assert.deepEqual(locateText("fail fail", range(1, 6, 1, 10), "fail"), range(1, 6, 1, 10));
  });

  it("finds nothing where the text is gone", () => {
    assert.equal(locateText("a\nb", range(1, 1, 1, 5), "fail"), undefined);
    assert.equal(locateText("", range(1, 1, 1, 5), "fail"), undefined);
  });
});

describe("settled", () => {
  it("stays itself where nothing changed", () => {
    const held = annotation({});
    assert.equal(settled(held, "a\nb"), held);
    const gone = annotation({ gone: true });
    assert.equal(settled(gone, "a"), gone);
  });

  it("follows its text, and is gone without it until it is back", () => {
    assert.deepEqual(settled(annotation({}), "a\nc\nb").range, range(3, 1, 3, 2));
    const gone = settled(annotation({}), "a");
    assert.equal(gone.gone, true);
    assert.deepEqual(settled(gone, "a\nb"), annotation({}));
  });

  it("leaves what a change removed where it stood", () => {
    const removed = annotation({ range: range(2, 1, 2, 1), removed: true });
    assert.equal(settled(removed, "a"), removed);
  });
});

describe("editAt", () => {
  const marked = range(2, 5, 4, 3);

  it("is beside where the edit ends at the range's start or starts at its end, and beyond", () => {
    assert.equal(editAt(marked, range(1, 1, 2, 5)), "beside");
    assert.equal(editAt(marked, range(2, 5, 2, 5)), "beside");
    assert.equal(editAt(marked, range(4, 3, 4, 3)), "beside");
    assert.equal(editAt(marked, range(9, 1, 9, 4)), "beside");
  });

  it("is inside for a part of the range", () => {
    assert.equal(editAt(marked, range(3, 1, 3, 1)), "inside");
    assert.equal(editAt(marked, range(2, 5, 3, 1)), "inside");
    assert.equal(editAt(marked, range(3, 1, 4, 3)), "inside");
  });

  it("is across for the whole of it, and for what reaches over its end", () => {
    assert.equal(editAt(marked, marked), "across");
    assert.equal(editAt(marked, range(1, 1, 9, 1)), "across");
    assert.equal(editAt(marked, range(3, 1, 5, 1)), "across");
    assert.equal(editAt(marked, range(1, 1, 3, 1)), "across");
  });
});

describe("rangeContains", () => {
  it("includes the start and excludes the end, taking every column of the lines between", () => {
    const marked = range(1, 5, 3, 3);
    assert.equal(rangeContains(marked, 1, 5), true);
    assert.equal(rangeContains(marked, 1, 4), false);
    assert.equal(rangeContains(marked, 2, 1), true);
    assert.equal(rangeContains(marked, 3, 2), true);
    assert.equal(rangeContains(marked, 3, 3), false);
    assert.equal(rangeContains(marked, 4, 1), false);
  });
});

describe("quoteOf", () => {
  it("is the first line with something on it", () => {
    assert.equal(quoteOf("\n  const a = 1;  \nconst b = 2;"), "const a = 1;");
  });
});

describe("formatFeedback", () => {
  it("names the lines and quotes the first of them, in the order made", () => {
    const text = formatFeedback([
      annotation({ path: "src/git.ts", text: "const a = 1;\nconst b = 2;", range: range(12, 1, 13, 13), comment: "One call." }),
      annotation({ text: "log(a)", range: range(44, 3, 44, 9) }),
    ]);
    assert.equal(
      text,
      ["Annotations on files", "", '1 (comment) src/git.ts:12-13 "const a = 1;": One call.', '2 (comment) src/a.ts:44 "log(a)": Why?'].join(
        "\n",
      ),
    );
  });

  it("quotes the whole of a text that stands in the file no longer", () => {
    assert.equal(
      formatFeedback([annotation({ text: "const a = 1;\n  const b = 2;", comment: "Why?", gone: true })]),
      ["Annotations on files", "", '1 (comment) src/a.ts (text changed) "const a = 1; const b = 2;": Why?'].join("\n"),
    );
  });

  it("quotes the whole of what a change removed", () => {
    assert.equal(
      formatFeedback([annotation({ text: "a();\n  b();", comment: "Why?", removed: true })]),
      ["Annotations on files", "", '1 (comment) src/a.ts (removed) "a(); b();": Why?'].join("\n"),
    );
  });
});
