import * as fs from "node:fs";
import * as path from "node:path";
import { PROJECT_FILE } from "../store/tet-json";
import { logError } from "../util/error-log";
import { readLinkedGitDir } from "../util/linked-git-dir";
import { watchedDirectoryGone } from "../util/watch-dir";
import { forgetIgnored, invalidateIgnored, listIgnored } from "./ignored";

/** Filesystem events arrive in bursts (a build, a checkout, an agent editing files). */
const REFRESH_DEBOUNCE_MS = 250;
/** Least time between two finished refreshes, or continuous change runs them back to back. The git
 *  starts are the cost (git.ts's `readState`). */
const REFRESH_MIN_INTERVAL_MS = 2000;

/** Replaces `timer` with one running `run` once events settle, and at least REFRESH_MIN_INTERVAL_MS
 *  after `lastAt`, when it last ran. */
export function settle(timer: ReturnType<typeof setTimeout> | undefined, lastAt: number, run: () => void): ReturnType<typeof setTimeout> {
  clearTimeout(timer);
  return setTimeout(run, Math.max(REFRESH_DEBOUNCE_MS, lastAt + REFRESH_MIN_INTERVAL_MS - Date.now()));
}

/** Delay before a failed watcher is put back, doubling up to the max. */
const WATCH_RETRY_MS = 1000;
const WATCH_RETRY_MAX_MS = 60_000;
/** Paths that change constantly without affecting the UI; otherwise every object git writes costs a
 *  `git status`. Not the place for status's own index write: `--no-optional-locks` (readStatus).
 *  `ownWorktree` is the name of a linked worktree's admin folder under `.git/worktrees/` (git's, not
 *  an id of TET's), undefined for the repository. */
function isIgnoredEvent(relativePath: string, ownWorktree?: string): boolean {
  const normalized = relativePath.replace(/\\/g, "/");
  // Another worktree's admin directory: of it, a refresh reads only `HEAD` and `gitdir`
  // (git.ts's readWorktrees) — an agent's `git status` there rewrites its index.
  const linked = /^\.git\/worktrees\/([^/]+)\/(.+)$/.exec(normalized);
  if (linked && linked[1] !== ownWorktree && linked[2] !== "HEAD" && linked[2] !== "gitdir") {
    return true;
  }
  return (
    // A linked worktree's own index is under `worktrees/<id>`; the common one is the repository's.
    (ownWorktree !== undefined && normalized === ".git/index") ||
    // git's own locks; a lockfile in the tree (yarn.lock, Cargo.lock) is a change like any other.
    (normalized.startsWith(".git/") && normalized.endsWith(".lock")) ||
    normalized.startsWith(".git/objects/") ||
    normalized.startsWith(".git/logs/") ||
    // Bookkeeping git rewrites on nearly every command, invisible in status and branches. Not
    // `.git/index`: the status letters would go stale.
    /^\.git\/(COMMIT_EDITMSG|ORIG_HEAD|FETCH_HEAD|MERGE_MSG|rebase-)/.test(normalized) ||
    normalized.includes("node_modules/")
  );
}

/** Whether git ignores the path or a folder above it, as `ignored` lists them (git.ts's
 *  `listIgnored`: an ignored folder is one entry with a trailing "/"). A folder holding a tracked
 *  file is not one entry, so what is tracked inside an otherwise ignored folder is still seen; an
 *  ignored folder's own contents are not, whether tracked or not, once it is listed whole. */
function isUnderIgnored(relativePath: string, ignored: ReadonlySet<string>): boolean {
  if (ignored.size === 0) {
    return false;
  }
  const normalized = relativePath.replace(/\\/g, "/");
  if (ignored.has(normalized) || ignored.has(`${normalized}/`)) {
    return true;
  }
  for (let slash = normalized.indexOf("/"); slash !== -1; slash = normalized.indexOf("/", slash + 1)) {
    if (ignored.has(normalized.slice(0, slash + 1))) {
      return true;
    }
  }
  return false;
}

/** This checkout's index: the repository's, or a linked worktree's under its admin folder. */
function isIndexFile(relativePath: string, ownWorktree?: string): boolean {
  const normalized = relativePath.replace(/\\/g, "/");
  return ownWorktree === undefined ? normalized === ".git/index" : normalized === `.git/worktrees/${ownWorktree}/index`;
}

/** A `.gitignore` anywhere in the tree, or the repository's own exclude file. */
function isIgnoreFile(relativePath: string): boolean {
  return /(?:^|[\\/])\.gitignore$|^\.git[\\/]info[\\/]exclude$/.test(relativePath);
}

/** What a RepositoryWatcher reports to its Repository. */
export interface RepositoryWatcherCallbacks {
  /** tet.json changed — an editor, an agent or a checkout may rewrite it. */
  onCommandsChanged: () => void;
  /** A path was created, deleted or renamed — for the Explorer, which also lists ignored files no
   *  refresh reports. */
  onFilesChanged: () => void;
  /** A `watchFiles` file was written — an edit to an already "modified" file changes nothing a
   *  refresh reports, so the editor tab would go stale. */
  onFileChanged: (filePath: string) => void;
  /** Something a refresh reads may have changed; told on every such event, for the caller to debounce. */
  onChanged: () => void;
  /** `.git/config` changed, told before `onChanged`. */
  onConfigChanged: () => void;
  /** A failed watcher stands again: what changed meanwhile went unseen. */
  onRestored: () => void;
  /** Reports the folder if it is gone, answering whether it is. */
  reportMissing: () => boolean;
}

/** Watches the folder of a repository or worktree, and the git directory where it lies elsewhere, and
 *  sorts what happens there: git state, the project's file, the Explorer's paths, an open file. */
export class RepositoryWatcher {
  /** What git ignores (ignored.ts), for the watcher to drop events under; empty until first read. */
  private ignored: ReadonlySet<string> = new Set();
  /** The newest `reloadIgnored`, so an older read finishing late is not taken. */
  private ignoredLoad = 0;
  /** `reloadIgnored`'s reads underway, for `dispose` to wait on: one may outlive a newer. */
  private readonly ignoredReads = new Set<Promise<void>>();
  private ignoredTimer: ReturnType<typeof setTimeout> | undefined;
  /** The Explorer's last listing showed ignored files: paths appearing under them re-list it. */
  explorerShowsIgnored = false;
  private watcher: fs.FSWatcher | undefined;
  /** A linked worktree's or submodule's git directory — see watchLinkedGitDir. */
  private gitDirWatcher: fs.FSWatcher | undefined;
  private watchRetryTimer: ReturnType<typeof setTimeout> | undefined;
  private watchRetryDelay = WATCH_RETRY_MS;
  /** Debounce for tet.json, the one watched file that is not git state. */
  private commandsTimer: ReturnType<typeof setTimeout> | undefined;
  /** Debounce for a path appearing or disappearing. */
  private filesTimer: ReturnType<typeof setTimeout> | undefined;
  /** When the Explorer was last told, spaced like the refresh: each tells it to walk the tree. */
  private lastFilesChangedAt = 0;
  /** The files the project's editor tabs show, repository-relative with "/" — see watchFiles. */
  private watchedFiles = new Set<string>();
  /** Debounce for a write, per file: one timer would swallow a second file's write. */
  private readonly watchedFileTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private disposed = false;

  constructor(
    private readonly root: string,
    private readonly callbacks: RepositoryWatcherCallbacks,
  ) {}

  start(): void {
    this.startWatching();
    this.reloadIgnored();
  }

  /** The files the project's editor tabs show. A pending report for a file just closed is
   *  harmless: nothing shows it any more. */
  watchFiles(paths: string[]): void {
    this.watchedFiles = new Set(paths.map((filePath) => filePath.replace(/\\/g, "/")));
  }

  private startWatching(): void {
    try {
      this.watcher = fs.watch(this.root, { recursive: true }, (event, filename) => this.onGitEvent(filename?.toString(), event));
      this.watcher.on("error", (error) => this.onWatchError(this.root, error));
      this.watchLinkedGitDir();
    } catch (error) {
      // A filesystem that can't watch recursively throws here instead of emitting an error. The
      // root's watcher may already stand when the git directory's threw.
      this.onWatchError(this.root, error);
    }
  }

  /**
   * A linked worktree's or a submodule's `.git` is a file naming the git directory elsewhere, where
   * a commit or checkout in a terminal writes HEAD, index and refs without an event under the root.
   * `gitdir`, and for a worktree the `commondir` holding it, whose events are named as the root's
   * `.git/` ones.
   */
  private watchLinkedGitDir(): void {
    const linked = readLinkedGitDir(this.root);
    if (!linked) {
      return;
    }
    const dir = linked.commonDir ?? linked.gitDir;
    const ownWorktree = linked.commonDir === undefined ? undefined : path.basename(linked.gitDir);
    this.gitDirWatcher = fs.watch(dir, { recursive: true }, (_event, filename) =>
      this.onGitEvent(filename === null ? undefined : `.git/${filename.replace(/\\/g, "/")}`, undefined, ownWorktree),
    );
    this.gitDirWatcher.on("error", (error) => this.onWatchError(dir, error));
  }

  /**
   * An event of either watcher: `name` relative to the root, the linked git directory's as
   * `.git/…`. `rootEvent` is the root watcher's event type, undefined for the git directory's;
   * `ownWorktree` as `isIgnoredEvent` takes it.
   */
  private onGitEvent(name: string | undefined, rootEvent?: fs.WatchEventType, ownWorktree?: string): void {
    if (name && isIgnoredEvent(name, ownWorktree)) {
      return;
    }
    if (rootEvent !== undefined) {
      if (watchedDirectoryGone(this.root, name)) {
        this.onWatchError(this.root);
        return;
      }
      // Events arrive, so the next failure backs off from the start.
      this.watchRetryDelay = WATCH_RETRY_MS;
      // Under an ignored folder nothing a refresh reports changes: a build's output costs no status
      // read, and no re-list of a tree that leaves it out. tet.json and the ignore files count
      // wherever they are.
      if (name && name !== PROJECT_FILE && !isIgnoreFile(name) && isUnderIgnored(name, this.ignored)) {
        if (rootEvent === "rename" && this.explorerShowsIgnored) {
          this.scheduleFilesChanged();
        }
        this.notifyWatchedFile(name);
        return;
      }
    }
    if (name && /^\.git[\\/]config$/.test(name)) {
      this.callbacks.onConfigChanged();
    }
    // `git add -f` or `git rm --cached` makes a folder partly tracked or wholly ignored again.
    if (name && isIndexFile(name, ownWorktree)) {
      invalidateIgnored(this.root);
      this.scheduleReloadIgnored();
    }
    if (name === PROJECT_FILE) {
      // Debounced: the file is written in place, and a read mid-write finds half of it.
      clearTimeout(this.commandsTimer);
      this.commandsTimer = setTimeout(() => this.callbacks.onCommandsChanged(), REFRESH_DEBOUNCE_MS);
    }
    // A path appearing or going is "rename", a write only "change", so an edit never re-lists the
    // tree. Nothing under .git is in it. An ignore file's edit re-lists whatever the event, as it
    // hides or shows other paths (listIgnored) — a worktree's exclude file is the common one, which
    // only the git directory's watcher sees.
    if (name && ((rootEvent === "rename" && !/^\.git(?:[\\/]|$)/.test(name)) || isIgnoreFile(name))) {
      // The ignore list moves with the paths and the ignore files: asked again, for the Explorer too.
      invalidateIgnored(this.root);
      this.scheduleReloadIgnored();
      this.scheduleFilesChanged();
    }
    if (rootEvent !== undefined) {
      this.notifyWatchedFile(name);
    }
    this.callbacks.onChanged();
  }

  /** Any event on a `watchFiles` file: writing beside and renaming into place reports "rename", not
   *  "change". The size check first: this runs for every event under the root, mostly with no file
   *  open. */
  private notifyWatchedFile(name: string | undefined): void {
    const watchedFile = this.watchedFiles.size > 0 ? name?.replace(/\\/g, "/") : undefined;
    if (watchedFile === undefined || !this.watchedFiles.has(watchedFile)) {
      return;
    }
    clearTimeout(this.watchedFileTimers.get(watchedFile));
    this.watchedFileTimers.set(
      watchedFile,
      setTimeout(() => {
        this.watchedFileTimers.delete(watchedFile);
        this.callbacks.onFileChanged(watchedFile);
      }, REFRESH_DEBOUNCE_MS),
    );
  }

  /** Debounced like the refresh: a checkout renames many paths at once. */
  private scheduleReloadIgnored(): void {
    clearTimeout(this.ignoredTimer);
    this.ignoredTimer = setTimeout(() => this.reloadIgnored(), REFRESH_DEBOUNCE_MS);
  }

  /** Takes the ignore list the Explorer's listing shares (ignored.ts); a failed read keeps the last. */
  private reloadIgnored(): void {
    if (this.disposed) {
      return;
    }
    const load = ++this.ignoredLoad;
    const read = listIgnored(this.root)
      .then(
        (entries) => {
          if (load === this.ignoredLoad && !this.disposed) {
            this.ignored = new Set(entries);
          }
        },
        () => undefined,
      )
      .finally(() => this.ignoredReads.delete(read));
    this.ignoredReads.add(read);
  }

  /** A watcher failed, logged, or (no `error`) its directory went: both watchers are put back. */
  private onWatchError(dir: string, error?: unknown): void {
    const missing = this.callbacks.reportMissing();
    if (!missing && error !== undefined) {
      logError(`watcher failed for ${dir}`, error);
    }
    this.closeWatchers();
    this.retryWatching();
  }

  /** Tells the Explorer to re-list, debounced and spaced like the refresh. */
  private scheduleFilesChanged(): void {
    this.filesTimer = settle(this.filesTimer, this.lastFilesChangedAt, () => {
      this.lastFilesChangedAt = Date.now();
      this.callbacks.onFilesChanged();
    });
  }

  private closeWatchers(): void {
    this.watcher?.close();
    this.watcher = undefined;
    this.gitDirWatcher?.close();
    this.gitDirWatcher = undefined;
  }

  /** Puts a failed watcher back, then refreshes and re-lists the Explorer to catch what changed
   *  unwatched. */
  private retryWatching(): void {
    clearTimeout(this.watchRetryTimer);
    const delay = this.watchRetryDelay;
    this.watchRetryDelay = Math.min(delay * 2, WATCH_RETRY_MAX_MS);
    this.watchRetryTimer = setTimeout(() => {
      if (this.disposed) {
        return;
      }
      this.startWatching();
      if (this.watcher) {
        // Changes while unwatched may include ignore files.
        invalidateIgnored(this.root);
        this.reloadIgnored();
        this.callbacks.onRestored();
        this.scheduleFilesChanged();
      }
    }, delay);
  }

  /** Resolves once the reads of the ignore list have ended, whose git runs in the folder. */
  dispose(): Promise<void> {
    this.disposed = true;
    clearTimeout(this.commandsTimer);
    clearTimeout(this.filesTimer);
    clearTimeout(this.ignoredTimer);
    forgetIgnored(this.root);
    this.watchedFileTimers.forEach(clearTimeout);
    clearTimeout(this.watchRetryTimer);
    this.closeWatchers();
    return Promise.allSettled(this.ignoredReads).then(() => undefined);
  }
}
