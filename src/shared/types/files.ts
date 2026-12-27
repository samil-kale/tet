import type { ActionDone, ActionRefused } from "./action";

/** The file at HEAD: the diff editor's original side. */
export interface HeadBlob {
  content: string;
  /** Binary, image or too large; `content` is empty. */
  binary: boolean;
  /** Not in HEAD (untracked, added, unborn branch); diffs as all new. */
  missing: boolean;
  /** An image's committed version as a data URL, instead of `content`. */
  image?: string;
}

/** A file of a commit against its first parent. */
export interface CommitFileContent {
  original: HeadBlob;
  modified: HeadBlob;
}

/** The working tree's text plus HEAD's, read once per open. */
export interface FileContent {
  path: string;
  content: string;
  /** Checked on save so an outside edit is never overwritten. 0 for a deleted file, never saved. */
  mtimeMs: number;
  binary: boolean;
  tooLarge: boolean;
  /** An image as a data URL, instead of `content`. */
  image?: string;
  /** `content` is text taken out of a document (ODF), not the file itself; the editor is read-only. */
  extracted?: boolean;
  /** The file is no UTF-8, so `content` lacks what could not be read as such and a save would lose it;
   *  the editor is read-only. */
  otherEncoding?: boolean;
  /** Absent for an unchanged file: the diff editor mirrors its own content. */
  head?: HeadBlob;
  /** Missing from the working tree; the editor is read-only. */
  deleted?: boolean;
  /** A commit's file against its parent (`CommitSide`): never saved. */
  readOnly?: boolean;
  error?: string;
  /** With `error`: nothing at the path and nothing git knows deleted there, so the tab can create
   *  the file (`createMissingFile`). */
  notFound?: boolean;
}

/** The mtime of a missing file: what a save expects of one deleted on disk, which it then creates
 *  again, and what a refused save answers for one. */
export const MISSING_MTIME_MS = 0;

/** A stale `mtimeMs` never overwrites silently. */
export type FileWriteResult =
  | (ActionDone & { mtimeMs: number })
  | (ActionRefused & {
      /** Refused as changed on disk since `expectedMtimeMs`: its mtime now, to overwrite against
       *  once the user agreed; `MISSING_MTIME_MS` if deleted. */
      diskMtimeMs?: number;
    });

/**
 * The Explorer tree's files: a filesystem scan, as `git ls-files` cannot represent an empty
 * directory. `emptyDirs` holds only directories no file implies. `.git` is always left out.
 * Carries the view settings too, for one read; `roots` is absent without a `folders` list. Paths
 * are repository-relative, each file listed once whatever roots contain it.
 */
export interface ExplorerListing {
  files: string[];
  emptyDirs: string[];
  roots?: ExplorerRoot[];
  compactFolders: boolean;
  sortOrder: ExplorerSortOrder;
  /** Per listed file and directory; only read for `modified`. */
  mtimes?: Record<string, number>;
}

/** A `folders` entry: a top-level tree node labelled `name`. */
export interface ExplorerRoot {
  name: string;
  /** Repository-relative, forward slashes; "" for the root. */
  path: string;
}

/** VS Code's `explorer.sortOrder`. `foldersNestsFiles` is `default` without file nesting. */
export const EXPLORER_SORT_ORDERS = ["default", "mixed", "filesFirst", "type", "modified", "foldersNestsFiles"] as const;

export type ExplorerSortOrder = (typeof EXPLORER_SORT_ORDERS)[number];

/** The settings dialog's Files tab (`FilesSettings`), for every project. */
export interface ExplorerSettings {
  /** Hide what git ignores too. */
  excludeGitIgnore: boolean;
  /** Compact `src/main/java` into one row. */
  compactFolders: boolean;
  sortOrder: ExplorerSortOrder;
}

/**
 * What the Search section's field asks for: VS Code's search box with its three toggles, over the
 * files' lines (`Repository.searchFiles`).
 */
export interface FileSearchQuery {
  /** A regex when `regex` is on. */
  text: string;
  matchCase: boolean;
  wholeWord: boolean;
  regex: boolean;
}

/** One match, not one line: two matches in a line are two rows, as in VS Code. */
export interface FileSearchMatch {
  /** 1-based. */
  line: number;
  /** 1-based, in the line. */
  column: number;
  length: number;
  /** The line without its indent, cut to a window that holds the match. */
  text: string;
  /** Where the match starts inside `text`, 0-based. */
  textColumn: number;
}

export interface FileSearchFile {
  path: string;
  matches: FileSearchMatch[];
}

/** `Repository.searchFiles`'s answer, files in path order. */
export interface FileSearchResult {
  files: FileSearchFile[];
  /** The match cap was reached: only a part is listed. */
  truncated: boolean;
  /** An invalid regex; nothing was searched. */
  error?: string;
}
