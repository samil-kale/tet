import * as fs from "node:fs";
import * as path from "node:path";
import { Minimatch } from "minimatch";
import { errorMessage } from "../../shared/errors";
import type { ExplorerRoot, FileSearchFile, FileSearchMatch, FileSearchQuery, FileSearchResult } from "../../shared/types/files";
import { PLATFORM } from "../util/host-platform";

/**
 * What the Explorer and its search read off the disk, in the Explorer's process
 * (explorer-host.ts). Both are handed the project's view and git's ignore list by explorer.ts,
 * where tet.json and the git process are.
 */

/** Above this, the editor shows "too large" instead of reading the file into the renderer
 *  (`Repository.readFile`), and the search skips the file. */
export const MAX_EDIT_BYTES = 4 * 1024 * 1024;

/** A search's cap, counted in matches, since every one of them is a row the renderer draws. */
const MAX_SEARCH_MATCHES = 2000;
/** Files read at once; beyond a handful only file handles are spent. */
const SEARCH_READERS = 8;
/** The longest result row, and how much of the line is kept before a match far to the right. */
const MAX_MATCH_TEXT = 400;

/** How much of a line a regex is matched against: an expression like `.*foo` takes time by the square
 *  of the line's length, and a minified file's one line would hold the process for minutes. */
const MAX_REGEX_LINE = 10_000;
const MATCH_LEAD = 40;

/** What a walk takes of the project's Explorer view (tet-json.ts's `ExplorerView`). */
export interface WalkView {
  folders: ExplorerRoot[];
  exclude: string[];
}

/** What a result row shows: the line without its indent, cut to a window holding the match — which
 *  may itself start inside the indent, and then keeps it. */
function matchText(line: string, index: number): { text: string; textColumn: number } {
  const indent = line.length - line.trimStart().length;
  const start = Math.min(index, Math.max(indent, index - MATCH_LEAD));
  return { text: line.slice(start, start + MAX_MATCH_TEXT), textColumn: index - start };
}

/**
 * The query as a regex, `flags` on top of the case flag. Throws on an invalid regex, which
 * `searchFiles` answers as the result's `error`.
 */
function searchPattern(query: FileSearchQuery, flags: string): RegExp {
  const escaped = query.regex ? query.text : query.text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // As ripgrep's `-w`, which VS Code searches with: the whole expression between word boundaries.
  const source = query.wholeWord ? `\\b(?:${escaped})\\b` : escaped;
  return new RegExp(source, query.matchCase ? flags : `${flags}i`);
}

/** An `exclude` glob, compiled once per walk rather than per entry: `path.matchesGlob`'s options,
 *  case as the platform's paths compare. */
function excludeMatcher(pattern: string): Minimatch {
  return new Minimatch(pattern, {
    nocase: PLATFORM.pathsIgnoreCase,
    nocaseMagicOnly: true,
    windowsPathsNoEscape: true,
    nonegate: true,
    nocomment: true,
    optimizationLevel: 2,
  });
}

/**
 * The Explorer's entries under one view, each list sorted. A filesystem walk, not a git process:
 * off the index lock `runAction` serialises. Skips `exclude` globs and `ignored` (git's ignore
 * list, directories ending in `/`); walks only the outermost `folders`; mtimes cost a `stat` per
 * entry, so only `wantMtimes` reads them.
 */
export async function walkExplorer(
  root: string,
  view: WalkView,
  ignored: string[],
  wantMtimes: boolean,
): Promise<{ files: string[]; emptyDirs: string[]; mtimes: Record<string, number> | undefined }> {
  const ignoredFiles = new Set(ignored.filter((entry) => !entry.endsWith("/")));
  const ignoredDirs = new Set(ignored.filter((entry) => entry.endsWith("/")).map((entry) => entry.slice(0, -1)));
  const excludes = view.exclude.map(excludeMatcher);
  const skip = (relativePath: string, isDirectory: boolean): boolean =>
    (isDirectory ? ignoredDirs : ignoredFiles).has(relativePath) || excludes.some((exclude) => exclude.match(relativePath));

  const files: string[] = [];
  const emptyDirs: string[] = [];
  const mtimes: Record<string, number> = {};
  const stat = async (absolutePath: string, relativePath: string): Promise<void> => {
    try {
      mtimes[relativePath] = (await fs.promises.stat(absolutePath)).mtimeMs;
    } catch {
      // Vanished: sorts with the oldest until the next listing.
    }
  };
  const walk = async (absoluteDir: string, relativeDir: string): Promise<void> => {
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(absoluteDir, { withFileTypes: true });
    } catch {
      return;
    }
    if (entries.length === 0) {
      if (relativeDir) {
        emptyDirs.push(relativeDir);
      }
      return;
    }
    const pending: Promise<void>[] = [];
    for (const entry of entries) {
      // Hidden regardless of `exclude`.
      if (entry.name === ".git") {
        continue;
      }
      const relativePath = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
      const absolutePath = path.join(absoluteDir, entry.name);
      const isDirectory = entry.isDirectory();
      if (!isDirectory && !entry.isFile() && !entry.isSymbolicLink()) {
        continue;
      }
      if (skip(relativePath, isDirectory)) {
        continue;
      }
      if (isDirectory) {
        pending.push(walk(absolutePath, relativePath));
      } else {
        // A symlink is a file row, never descended into, so a link cycle is harmless.
        files.push(relativePath);
      }
      if (wantMtimes) {
        pending.push(stat(absolutePath, relativePath));
      }
    }
    // In parallel; the sort below keeps the listing deterministic.
    await Promise.all(pending);
  };
  const roots = view.folders;
  const outermost = roots.filter(
    (entry) => !roots.some((other) => other !== entry && (other.path === "" || entry.path.startsWith(`${other.path}/`))),
  );
  if (outermost.length === 0) {
    await walk(root, "");
  } else {
    await Promise.all(outermost.map((entry) => walk(path.join(root, entry.path), entry.path)));
  }
  return { files: files.sort(), emptyDirs: emptyDirs.sort(), mtimes: wantMtimes ? mtimes : undefined };
}

/**
 * The Search section's matches: every line the query matches in the Explorer's own file set, always
 * without what git ignores (VS Code's `search.useIgnoreFiles`), whatever the tree's
 * `excludeGitIgnore` says: a search must not read `node_modules`.
 *
 * The match cap bounds what is listed, not the reading: a query matching nothing still costs the
 * whole repository. So a search gives up as soon as `signal` says the next one was asked for
 * (`Repository.searchFiles`), or typing would run several full scans at once.
 */
export async function searchFiles(
  root: string,
  view: WalkView,
  ignored: string[],
  query: FileSearchQuery,
  signal: AbortSignal,
): Promise<FileSearchResult> {
  let matcher: RegExp;
  try {
    matcher = searchPattern(query, "g");
  } catch (error) {
    return { files: [], truncated: false, error: errorMessage(error) };
  }
  const { files: wanted } = await walkExplorer(root, view, ignored, false);

  const found: (FileSearchFile | undefined)[] = new Array<FileSearchFile | undefined>(wanted.length);
  let next = 0;
  let matches = 0;
  let truncated = false;
  const read = async (): Promise<void> => {
    while (next < wanted.length && !truncated && !signal.aborted) {
      const index = next++;
      const filePath = wanted[index];
      const lines = await matchesIn(root, filePath, matcher, query.regex ? MAX_REGEX_LINE : undefined);
      if (matches + lines.length > MAX_SEARCH_MATCHES) {
        lines.length = MAX_SEARCH_MATCHES - matches;
        truncated = true;
      }
      // Empty, or emptied by the cap another reader reached meanwhile.
      if (lines.length === 0) {
        continue;
      }
      matches += lines.length;
      found[index] = { path: filePath, matches: lines };
    }
  };
  await Promise.all(Array.from({ length: Math.min(SEARCH_READERS, wanted.length) }, read));
  // The cap is only ever reached mid-file, so it always left matches out.
  return { files: found.filter((file) => file !== undefined), truncated };
}

/**
 * One file's matches, empty for a file too large, binary or unreadable, none of which the editor
 * would show either. The readers share `matcher`, whose `lastIndex` carries from one match to the
 * next: nothing in the loop below may await, or a second reader would reach it.
 */
async function matchesIn(root: string, filePath: string, matcher: RegExp, lineLimit?: number): Promise<FileSearchMatch[]> {
  const absolute = path.join(root, filePath);
  let content: string;
  try {
    // Not through a link: it may lead out of the repository, where the editor would not open it
    // either, and one leading inside is read at its own path.
    const stat = await fs.promises.lstat(absolute);
    if (!stat.isFile() || stat.size > MAX_EDIT_BYTES) {
      return [];
    }
    const buffer = await fs.promises.readFile(absolute);
    if (buffer.includes(0)) {
      return [];
    }
    content = buffer.toString("utf8");
  } catch {
    // Vanished or unreadable between the walk and the read.
    return [];
  }
  const matches: FileSearchMatch[] = [];
  content.split(/\r?\n/).forEach((whole, index) => {
    const line = whole.slice(0, lineLimit);
    matcher.lastIndex = 0;
    for (let match = matcher.exec(line); match; match = matcher.exec(line)) {
      if (match[0].length === 0) {
        // A pattern that can match nothing (`a*`) would never advance on its own.
        matcher.lastIndex++;
        continue;
      }
      matches.push({ line: index + 1, column: match.index + 1, length: match[0].length, ...matchText(line, match.index) });
    }
  });
  return matches;
}
