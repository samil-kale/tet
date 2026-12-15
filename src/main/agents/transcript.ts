import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";
import { mapLimited } from "../util/async";
import { isRecord } from "../util/json-file";
import type { AgentSessionInfo, SessionWatch } from "./agent";
import { PLATFORM } from "../util/host-platform";
import { logError } from "../util/error-log";
import { watchedDirectoryGone } from "../util/watch-dir";

/**
 * Shared reading of append-only JSONL transcripts from either end: the chunked read, title rules,
 * directory lookup. Entry types and the stop test live in each agent's `sessions.ts`.
 */

/**
 * How much of a transcript either scan reads. Bounds a pathological single line; forwards it also
 * has to hold what the agent writes before the first prompt (Codex's `session_meta` carries the
 * whole base instructions).
 */
export const TRANSCRIPT_SCAN_BYTES = 256 * 1024;

/** Transcripts read at once: a listing opens every transcript of a repository (Codex's: of the
 *  machine), and all at once exceeds a low `ulimit -n`. */
export const READ_CONCURRENCY = 32;

/**
 * The directory `root/<encoded>` of an agent keeping one per repository (Claude Code, pi), or
 * undefined. The CLIs keep the path casing they saw (pi's drive letter, Claude Code's whole
 * path), so where paths ignore case the match does too. A missing root means no sessions, not a failure.
 */
export async function findEncodedDir(root: string, encoded: string): Promise<string | undefined> {
  const ignoreCase = PLATFORM.pathsIgnoreCase;
  const wanted = ignoreCase ? encoded.toLowerCase() : encoded;
  let entries: string[];
  try {
    entries = await fs.promises.readdir(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
  for (const entry of entries) {
    if ((ignoreCase ? entry.toLowerCase() : entry) === wanted) {
      return path.join(root, entry);
    }
  }
  return undefined;
}

/**
 * A listing's shared frame: the sessions `list` resolves, oldest first, or [] on any failure
 * (SessionStore.list), logged under `label`. Undefined entries are files that are no session.
 */
export async function collectSessions(label: string, list: () => Promise<(AgentSessionInfo | undefined)[]>): Promise<AgentSessionInfo[]> {
  try {
    const sessions = (await list()).filter((entry): entry is AgentSessionInfo => entry !== undefined);
    sessions.sort((a, b) => a.createdAt - b.createdAt);
    return sessions;
  } catch (error) {
    logError(`${label} session listing failed`, error);
    return [];
  }
}

/**
 * Lists an agent keeping one directory of `.jsonl` transcripts per repository (Claude Code, pi):
 * evicts what left the directory from `caches`, then hands `readOne` every transcript. No
 * directory means no sessions.
 */
export function listTranscriptDir(
  findDir: () => Promise<string | undefined>,
  caches: Map<string, unknown>[],
  label: string,
  readOne: (filePath: string, file: string) => Promise<AgentSessionInfo | undefined>,
): Promise<AgentSessionInfo[]> {
  return collectSessions(label, async () => {
    const dir = await findDir();
    if (!dir) {
      return [];
    }
    const files = (await fs.promises.readdir(dir)).filter((file) => file.endsWith(".jsonl"));
    forgetMissing(
      dir,
      files.map((file) => path.join(dir, file)),
      caches,
    );
    return mapLimited(files, READ_CONCURRENCY, (file) => unlessDeleted(() => readOne(path.join(dir, file), file)));
  });
}

/**
 * A listing's read of one transcript, undefined where it rejects with ENOENT: a transcript deleted
 * since the listing found it (the agent's picker does it behind TET's back) is no session.
 */
export async function unlessDeleted<T>(read: () => Promise<T>): Promise<T | undefined> {
  try {
    return await read();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}

/**
 * Evicts cached transcripts under `root` no longer among `present` (the agent's picker deletes
 * them behind TET's back); both are absolute paths. Scoped to `root`: a sandbox root
 * (AgentSandbox.sessions) shares these caches, and each pass would evict the other root's
 * entries. A prefix, so it serves an agent keeping its transcripts in one directory and one
 * nesting them (Codex's `YYYY/MM/DD`) alike.
 */
export function forgetMissing(root: string, present: string[], caches: Map<string, unknown>[]): void {
  const kept = new Set(present);
  const prefix = root + path.sep;
  for (const cache of caches) {
    for (const filePath of cache.keys()) {
      if (filePath.startsWith(prefix) && !kept.has(filePath)) {
        cache.delete(filePath);
      }
    }
  }
}

/** Transcript and hook fields are untrusted JSON — a value only counts if it's a non-blank string. */
export function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

/** One JSONL entry, or undefined for a line that is not an object — a half-written last line, or
 *  a `.jsonl` that is not a transcript at all. */
export function parseLine(line: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(line);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** An entry's ISO timestamp as ms, or undefined where it is missing or unparseable. */
export function timestampOf(value: unknown): number | undefined {
  const ms = Date.parse(nonEmptyString(value) ?? "");
  return Number.isNaN(ms) ? undefined : ms;
}

/** A title the user typed, or the refusal every `SessionStore.rename` answers for a blank one. */
export function requireTitle(title: string): string {
  const trimmed = title.trim();
  if (!trimmed) {
    throw new Error("title must be non-empty");
  }
  return trimmed;
}

/**
 * Opens `filePath` for reading only as a plain file: a sandbox writes into its session folders, and a
 * pipe planted there would hold the open, and a thread of the main process with it, forever.
 */
export async function openPlainFile(filePath: string): Promise<fs.promises.FileHandle> {
  const handle = await fs.promises.open(filePath, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
  if (!(await handle.stat()).isFile()) {
    await handle.close();
    throw new Error(`${filePath} is not a plain file`);
  }
  return handle;
}

/**
 * Hands `onLine` the transcript's lines from the start until it returns true or the window ends —
 * the forward counterpart to `readLinesBackwards`, for what only the head of a file says (the
 * session's id, when it began, the first prompt).
 *
 * Answers whether the read itself held up: false means it failed (logged under `label`) and
 * `onLine` saw only part of the window, so a caller caching by size must not keep that answer. A
 * file that is gone rejects with ENOENT instead: to a listing it is no session (`unlessDeleted`).
 */
export async function readHeadLines(filePath: string, label: string, onLine: (line: string) => boolean): Promise<boolean> {
  let handle: fs.promises.FileHandle;
  try {
    handle = await openPlainFile(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw error;
    }
    logError(`${label} transcript head scan failed`, error);
    return false;
  }
  const stream = handle.createReadStream({ encoding: "utf8", end: TRANSCRIPT_SCAN_BYTES });
  const lines = readline.createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      if (onLine(line)) {
        return true;
      }
    }
    return true;
  } catch (error) {
    logError(`${label} transcript head scan failed`, error);
    return false;
  } finally {
    lines.close();
    stream.destroy();
  }
}

/** The per-agent, format-specific half of a cached head scan; `scanTranscriptHead` handles the file. */
interface HeadScan<T> {
  /** Names the agent in a failed scan's log. */
  label: string;
  create: () => T;
  /** Takes one line into `head`; true once nothing further is wanted. */
  read: (line: string, head: T) => boolean;
}

/**
 * Reads a transcript's head window for the agent's `read`, answering from `cache` while the file
 * fills as much of the window as it did: transcripts are append-only, so a full window never
 * changes. A failed read is not cached; a file that is gone rejects (`readHeadLines`). The caller
 * owns and evicts the cache.
 */
export async function scanTranscriptHead<T>(
  filePath: string,
  fileSize: number,
  cache: Map<string, { size: number; head: T }>,
  scan: HeadScan<T>,
): Promise<T> {
  const size = Math.min(fileSize, TRANSCRIPT_SCAN_BYTES);
  const cached = cache.get(filePath);
  if (cached?.size === size) {
    return cached.head;
  }
  const head = scan.create();
  const read = await readHeadLines(filePath, scan.label, (line) => scan.read(line, head));
  if (read) {
    cache.set(filePath, { size, head });
  }
  return head;
}

/** What the tab strip has room for. */
const TITLE_MAX_LENGTH = 60;

export function truncateTitle(text: string): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  return normalized.length > TITLE_MAX_LENGTH ? `${normalized.slice(0, TITLE_MAX_LENGTH - 1)}…` : normalized;
}

/**
 * Hands `onLines` the file's lines from `size` down to `floor`, last chunk (TRANSCRIPT_SCAN_BYTES)
 * first, until it returns true. Lines arrive whole: bytes before a chunk's first newline carry (as
 * bytes, so a cut character survives) into the next chunk — except at `floor`, where the partial
 * line is handed over as is; a `floor` at a line's start (`lineStart`) cuts none. Answers where the
 * file's last line begins (`size` for one ending in a newline), undefined where it began before
 * the chunk read first.
 */
async function readLinesBackwards(
  handle: fs.promises.FileHandle,
  size: number,
  floor: number,
  onLines: (lines: string[]) => boolean,
): Promise<number | undefined> {
  let end = size;
  let carry = Buffer.alloc(0);
  let lastLineStart: number | undefined;
  let first = true;
  while (end > floor) {
    const start = Math.max(floor, end - TRANSCRIPT_SCAN_BYTES);
    const buffer = Buffer.alloc(end - start);
    await handle.read(buffer, 0, buffer.length, start);
    if (first) {
      first = false;
      const newline = buffer.lastIndexOf(10);
      lastLineStart = newline === -1 ? (start === 0 ? 0 : undefined) : start + newline + 1;
    }
    let chunk = Buffer.concat([buffer, carry]);
    if (start > floor) {
      const cut = chunk.indexOf(10);
      carry = cut === -1 ? chunk : chunk.subarray(0, cut);
      chunk = cut === -1 ? Buffer.alloc(0) : chunk.subarray(cut + 1);
    }
    if (onLines(chunk.toString("utf8").split("\n"))) {
      return lastLineStart;
    }
    end = start;
  }
  return lastLineStart;
}

/** The per-agent, format-specific half of a cached tail scan; `scanTranscriptTail` handles the file. */
interface TailScan<T> {
  /** Names the agent in a failed scan's log. */
  label: string;
  create: () => T;
  /** Takes one chunk's lines into `tail`; true once nothing further is wanted. */
  read: (lines: string[], tail: T) => boolean;
  /** After a scan of the new lines alone: true where what they leave open depends on lines below
   *  them, so the answer needs the whole window scanned (as for a first scan). */
  undecided?: (tail: T) => boolean;
  /** Runs after the backward read, before `merge`. */
  finish?: (tail: T) => void;
  /** Fills what this scan did not find from the previous one. */
  merge: (tail: T, previous: T) => void;
}

/** A tail scan's answer, with the file's size and mtime from its own stat — a listing stats no further. */
export interface ScannedTail<T> {
  tail: T;
  size: number;
  mtimeMs: number;
}

/**
 * Reads a transcript backwards for the agent's `read`, answering an unchanged file from `cache` by
 * a stat, without opening it: an open costs far more than a stat, and most files are unchanged.
 * A grown file is read only from the start of the line the previous scan ended in (whole lines, so
 * one caught half-written is read again complete), the rest merged from the old answer; where that
 * line's start is unknown, or the reader finds the new lines `undecided`, from a window below the
 * previous end, as a first scan. The caller owns and evicts the cache.
 *
 * A file that cannot be opened or stat'ed rejects, failing the listing; a failed read is logged
 * and answers what it found.
 */
export async function scanTranscriptTail<T>(
  filePath: string,
  cache: Map<string, { size: number; tail: T; lineStart?: number }>,
  scan: TailScan<T>,
): Promise<ScannedTail<T>> {
  const known = await fs.promises.stat(filePath);
  const hit = cache.get(filePath);
  if (hit?.size === known.size) {
    return { tail: hit.tail, size: known.size, mtimeMs: known.mtimeMs };
  }
  const handle = await openPlainFile(filePath);
  try {
    const { size, mtimeMs } = await handle.stat();
    const cached = cache.get(filePath);
    if (cached?.size === size) {
      return { tail: cached.tail, size, mtimeMs };
    }
    let tail = scan.create();
    try {
      const previous = cached && cached.size < size ? cached : undefined;
      const windowFloor = previous ? Math.max(0, previous.size - TRANSCRIPT_SCAN_BYTES) : 0;
      // A last line begun before the window is cut by it anyway; its start is no use then.
      const lineStart = previous?.lineStart !== undefined && previous.lineStart >= windowFloor ? previous.lineStart : undefined;
      const readFrom = (floor: number): Promise<number | undefined> =>
        readLinesBackwards(handle, size, floor, (lines) => scan.read(lines, tail));
      let lastLineStart = await readFrom(lineStart ?? windowFloor);
      if (lineStart !== undefined && scan.undecided?.(tail)) {
        tail = scan.create();
        lastLineStart = await readFrom(windowFloor);
      }
      scan.finish?.(tail);
      if (previous) {
        scan.merge(tail, previous.tail);
      }
      cache.set(filePath, { size, tail, lineStart: lastLineStart });
    } catch (error) {
      logError(`${scan.label} transcript scan failed`, error);
    }
    return { tail, size, mtimeMs };
  } finally {
    await handle.close();
  }
}

/**
 * Watches the directory an agent keeps a repository's transcripts in, or the root above it while
 * that is missing — fs.watch throws ENOENT on one, and the agent creates it with the first
 * transcript. Non-recursive on purpose: writes in a session's subdirectory (Claude's `subagents/`)
 * don't fire, the rest are filtered by `wanted`. `find` may reject when the root itself is absent
 * (a fresh install), read as "not yet".
 */
export function watchTranscriptDir(
  root: string,
  find: () => Promise<string | undefined>,
  wanted: (filename: string) => boolean,
  onChange: () => void,
): SessionWatch {
  let dirWatcher: fs.FSWatcher | undefined;
  let rootWatcher: fs.FSWatcher | undefined;
  let stopped = false;

  const armDirWatcher = async (): Promise<void> => {
    if (stopped || dirWatcher) {
      return;
    }
    const dir = await find().catch(() => undefined);
    if (!dir || stopped || dirWatcher) {
      return;
    }
    // Directory deleted: back to watching the root until the agent recreates it.
    const gone = (): void => {
      dirWatcher?.close();
      dirWatcher = undefined;
      armRootWatcher();
    };
    const onEvent = (_eventType: string, filename: string | null): void => {
      if (watchedDirectoryGone(dir, filename)) {
        gone();
        return;
      }
      // A null filename means "something changed" — reconcile to be safe.
      if (filename === null || wanted(filename)) {
        onChange();
      }
    };
    try {
      // Its deletion may come as an error instead (EPERM on Windows), which unheard would throw.
      dirWatcher = fs.watch(dir, onEvent).on("error", gone);
    } catch {
      // Gone again since the lookup, or no descriptor left: output schedules the listing instead.
      return;
    }
    // Made while only the root was watched: its first transcript may be written already, which no
    // event of the new watcher reports.
    const appeared = rootWatcher !== undefined;
    rootWatcher?.close();
    rootWatcher = undefined;
    if (appeared) {
      onChange();
    }
  };

  const armRootWatcher = (): void => {
    if (stopped || dirWatcher || rootWatcher) {
      return;
    }
    try {
      // The same for the root: watched again where it still is, else output schedules the listing.
      rootWatcher = fs
        .watch(root, () => void armDirWatcher())
        .on("error", () => {
          rootWatcher?.close();
          rootWatcher = undefined;
          armRootWatcher();
        });
    } catch {
      // The agent never ran on this machine: output schedules the listing instead.
    }
  };

  void armDirWatcher().then(armRootWatcher);

  return {
    stop: () => {
      stopped = true;
      dirWatcher?.close();
      rootWatcher?.close();
    },
    watching: () => !stopped && (dirWatcher !== undefined || rootWatcher !== undefined),
  };
}
