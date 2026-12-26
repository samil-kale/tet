import { AsyncLocalStorage } from "node:async_hooks";
import * as fs from "node:fs";
import * as path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { MAX_GRAPH_COMMITS } from "../../shared/types/git";
import { shell } from "electron";
import { errorMessage, failure } from "../../shared/errors";
import type { ActionRefused, ActionResult } from "../../shared/types/action";
import { ownValue } from "../../shared/own-value";
import { branchRemote, defaultRemote, EMPTY_REPOSITORY_STATE, fullRefName, headRemote, upstreamOf } from "../../shared/types/git";
import { refKeyOf } from "../../shared/types/project";
import type { NoticeSeverity } from "../../shared/types/app";
import { MISSING_MTIME_MS } from "../../shared/types/files";
import type {
  CommitFileContent,
  ExplorerListing,
  ExplorerSettings,
  FileContent,
  FileSearchQuery,
  FileSearchResult,
  FileWriteResult,
  HeadBlob,
} from "../../shared/types/files";
import type {
  CheckoutTarget,
  CommitSearch,
  FileChange,
  GitActionResult,
  GitCommandResult,
  GitLogin,
  GitRefused,
  GraphCommit,
  RepositoryState,
  StashCommand,
} from "../../shared/types/git";
import type { ProjectRef } from "../../shared/types/project";
import { PROJECT_FILE } from "../store/tet-json";
import type { ResolvedRef } from "../store/resolved-ref";
import { worktreeKeyOf as projectWorktreeKey } from "../store/project-dirs";
import {
  createDirectory,
  createFile,
  deletePath,
  listExplorer,
  OUTSIDE_REPOSITORY,
  renamePath,
  resolveInside,
  searchFiles,
} from "./explorer";
import { MAX_EDIT_BYTES } from "./explorer-read";
import { git } from "./git-client";
import { forgetIgnored, invalidateIgnored, listIgnored } from "./ignored";
import type { GitLoginStore } from "./git-logins";
import { readLinkedGitDir } from "../util/linked-git-dir";
import { openInside } from "../util/path-inside";
import { directoryMissing, watchedDirectoryGone } from "../util/watch-dir";
import type { DiscardTargets, NetworkLogin } from "./git";
import { isImage, toDataUrl } from "./image-type";
import { odfText } from "./odf-text";
import { logError } from "../util/error-log";

/** Filesystem events arrive in bursts (a build, a checkout, an agent editing files). */
const REFRESH_DEBOUNCE_MS = 250;
/** Least time between two finished refreshes, or continuous change runs them back to back. The git
 *  starts are the cost (git.ts's `readState`). */
const REFRESH_MIN_INTERVAL_MS = 2000;

/** Replaces `timer` with one running `run` once events settle, and at least REFRESH_MIN_INTERVAL_MS
 *  after `lastAt`, when it last ran. */
function settle(timer: ReturnType<typeof setTimeout> | undefined, lastAt: number, run: () => void): ReturnType<typeof setTimeout> {
  clearTimeout(timer);
  return setTimeout(run, Math.max(REFRESH_DEBOUNCE_MS, lastAt + REFRESH_MIN_INTERVAL_MS - Date.now()));
}

/** What the renderer asks the graph's reads about is a commit and nothing git could take for an
 *  option. */
const isObjectId = (value: string): boolean => /^[0-9a-f]{4,64}$/i.test(value);

/** The most files a refused commit names, the rest counted: a merge may leave dozens. */
const MAX_NAMED_CONFLICTS = 5;

/** A diff side the revision lacks: it diffs as all new, or all removed. */
export const MISSING_BLOB: HeadBlob = { content: "", binary: false, missing: true };

/**
 * What the Graph reads, as VS Code's "Auto": HEAD, the current branch's upstream and the default
 * branch. Only refs the state lists: git fails the whole log for one it lacks, as a remote branch
 * deleted since the last fetch.
 */
function graphRevisions(state: RepositoryState): string[] {
  const listed = (target: CheckoutTarget): boolean =>
    target.remote === undefined
      ? state.localBranches.includes(target.name)
      : state.remotes.some((remote) => remote.name === target.remote && remote.branches.includes(target.name));
  const targets = [state.upstream, state.defaultBranch].filter(
    (target): target is CheckoutTarget => target !== undefined && listed(target),
  );
  return [...new Set(["HEAD", ...targets.map(fullRefName)])];
}

/** More often than GitHub Desktop's hourly fetch, which it runs for GitHub repositories only: "Update
 *  from" merges what the last fetch brought, whatever the host. */
const AUTO_FETCH_INTERVAL_MS = 10 * 60_000;
/** How long the periodic fetch may hold back a click (runAction waits for it). Well past what git
 *  and ssh give a silent connection (git.ts's NETWORK_ENV): this catches a credential helper
 *  waiting on its own. */
const AUTO_FETCH_TIMEOUT_MS = 2 * 60_000;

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

/** What a Repository reports, about its own repository or worktree. */
export interface RepositoryCallbacks {
  onState: (state: RepositoryState) => void;
  onNotice: (severity: NoticeSeverity, message: string) => void;
  /** tet.json changed — an editor, an agent or a checkout may rewrite it. */
  onCommandsChanged: () => void;
  /** A path was created, deleted or renamed — for the Explorer, which also lists ignored files no
   *  refresh reports. */
  onFilesChanged: () => void;
  /** A `watchFiles` file was written — an edit to an already "modified" file changes nothing a
   *  refresh reports, so the editor tab would go stale. */
  onFileChanged: (filePath: string) => void;
  /** The repository's folder disappeared; closing its project belongs to the wiring. */
  onMissing: () => void;
}

/** What a RepositoryManager reports, of every repository and worktree it opened. */
export interface RepositoryManagerCallbacks {
  onState: (ref: ProjectRef, state: RepositoryState) => void;
  onNotice: (severity: NoticeSeverity, message: string) => void;
  /** The project's tet.json changed (only the repository's counts: tet-json.ts's configRoot). */
  onCommandsChanged: (projectId: string) => void;
  onFilesChanged: (ref: ProjectRef) => void;
  onFileChanged: (ref: ProjectRef, filePath: string) => void;
  onMissing: (projectId: string) => void;
}

/** The state of one repository or worktree, the single source of truth for the git lane and the
 *  terminals. Refreshed after filesystem changes, so a branch switched in a terminal shows up. */
export class Repository {
  private state: RepositoryState = EMPTY_REPOSITORY_STATE;
  /** What git ignores (ignored.ts), for the watcher to drop events under; empty until first read. */
  private ignored: ReadonlySet<string> = new Set();
  /** The newest `reloadIgnored`, so an older read finishing late is not taken. */
  private ignoredLoad = 0;
  /** `reloadIgnored`'s reads underway, for `dispose` to wait on: one may outlive a newer. */
  private readonly ignoredReads = new Set<Promise<void>>();
  private ignoredTimer: ReturnType<typeof setTimeout> | undefined;
  /** The Explorer's last listing showed ignored files: paths appearing under them re-list it. */
  private explorerShowsIgnored = false;
  private watcher: fs.FSWatcher | undefined;
  /** A linked worktree's or submodule's git directory — see watchLinkedGitDir. */
  private gitDirWatcher: fs.FSWatcher | undefined;
  private watchRetryTimer: ReturnType<typeof setTimeout> | undefined;
  private watchRetryDelay = WATCH_RETRY_MS;
  private debounceTimer: ReturnType<typeof setTimeout> | undefined;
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
  private inflight: Promise<RepositoryState> | undefined;
  private refreshPending = false;
  private lastRefreshAt = 0;
  private actionRunning = false;
  /** Set within `exclusive`'s steps, whose own calls to this repository's commands run in its hold. */
  private readonly holding = new AsyncLocalStorage<true>();
  /** The action underway (runAction), for `dispose` and `actionEnded` to wait on. */
  private action: Promise<GitActionResult> | undefined;
  /** `start`'s reads, for `dispose` to wait on. */
  private starting: Promise<void> | undefined;
  private autoFetchTimer: ReturnType<typeof setInterval> | undefined;
  /** The periodic fetch underway; an action waits for it rather than being refused. */
  private autoFetching: Promise<void> | undefined;
  /** Each remote's url, read on open and after `.git/config` changes — not on every refresh. */
  private remoteUrls: Record<string, string> = {};
  /** `init.defaultBranch`, or "main": the default branch where no remote names one (GitHub Desktop's
   *  fallback), handed to each read. Read with the urls, on open and after `.git/config` changes. */
  private defaultBranchName = "main";
  /** Each branch's `branch.<name>.base` TET recorded, read with the urls. */
  private branchBases: Record<string, string> = {};
  private configStale = false;
  /** The running `searchFiles`, aborted by the next one: the readers of one overtaken stop where they are. */
  private search?: AbortController;
  /** Checked once on open; if false, nothing is read or watched. */
  private isGit = false;
  /** The project was closed; anything still in flight doesn't report. */
  private disposed = false;

  constructor(
    /** The repository or worktree it reads and runs git in. */
    readonly at: ResolvedRef,
    /** TET's key of a worktree of this repository, by its path (project-dirs.ts's worktreeKeyOf). */
    private readonly worktreeKeyOf: (worktreePath: string) => string | undefined,
    /** The logins for the remotes, typed or kept (`network`). */
    private readonly logins: GitLoginStore,
    private readonly callbacks: RepositoryCallbacks,
    /** The project's other open repository and worktrees: one git directory, so the periodic fetch
     *  skips a turn while a command runs in any of them, and a command in any waits for it. */
    private readonly siblings: () => Repository[] = () => [],
  ) {}

  /** The files the project's editor tabs show. A pending report for a file just closed is
   *  harmless: nothing shows it any more. */
  watchFiles(paths: string[]): void {
    this.watchedFiles = new Set(paths.map((filePath) => filePath.replace(/\\/g, "/")));
  }

  /** Reports a read error, named by project, only when it changed — not again on every refresh. */
  private reportError(next: RepositoryState): void {
    if (next.error && next.error !== this.state.error) {
      this.callbacks.onNotice("error", `${this.at.name()}: ${next.error}`);
    }
  }

  getState(): RepositoryState {
    return this.state;
  }

  /** Once the first read is in, however it ended: before it `getState` is the empty state. */
  async started(): Promise<void> {
    await this.starting?.catch(() => undefined);
  }

  start(): Promise<void> {
    this.starting = this.startReading();
    return this.starting;
  }

  private async startReading(): Promise<void> {
    if (this.reportMissing()) {
      return;
    }
    // The check and the config at once, each a git start; the state after them, read once with the
    // remote names and the default branch the config gives.
    const [isGit] = await Promise.all([git.isRepository(this.at.path).catch(() => false), this.loadConfig()]);
    this.isGit = isGit;
    if (!this.isGit) {
      this.emit({ ...EMPTY_REPOSITORY_STATE, error: "Not a git repository" });
      return;
    }
    this.emit(await this.read());
    // Closed during the first read: a watcher started now would never be closed.
    if (this.disposed) {
      return;
    }
    this.startWatching();
    this.reloadIgnored();
    // The repository's alone: its worktrees share its refs, and their watchers see a fetch land.
    if (this.at.ref.worktree === undefined) {
      this.autoFetchTimer = setInterval(() => void this.autoFetch(), AUTO_FETCH_INTERVAL_MS);
    }
  }

  /** Everything read out of the repository's config rather than per refresh. */
  private async loadConfig(): Promise<void> {
    this.configStale = false;
    const [urls, branchConfig] = await Promise.all([
      git.readRemoteUrls(this.at.path).catch(() => ({})),
      git.readBranchConfig(this.at.path).catch(() => ({ defaultBranchName: "main", branchBases: {} })),
    ]);
    this.remoteUrls = urls;
    this.defaultBranchName = branchConfig.defaultBranchName;
    this.branchBases = branchConfig.branchBases;
  }

  /** The periodic fetch. Silent on failure, or an offline machine gets a notice at every turn.
   *  It doesn't take the action slot — a click during it waits, in a worktree too — and skips a
   *  turn while a command runs anywhere in the project. */
  private async autoFetch(): Promise<void> {
    const running = this.actionRunning || this.siblings().some((sibling) => sibling.actionRunning);
    if (running || this.autoFetching || this.state.remotes.length === 0) {
      return;
    }
    // With a kept login, never a typed one: nothing is asked in the background.
    const remote = headRemote(this.state);
    this.autoFetching = this.network(remote, undefined, (login) => git.fetch(this.at.path, remote, login, AUTO_FETCH_TIMEOUT_MS))
      .then(() => git.fastForwardBranches(this.at.path))
      .catch(() => undefined)
      .then(() => this.refresh())
      .then(
        () => undefined,
        () => undefined,
      )
      .finally(() => {
        this.autoFetching = undefined;
      });
    await this.autoFetching;
  }

  private read(): Promise<RepositoryState> {
    // readState reports errors in its result; a rejection is the git process gone.
    return git.readState(this.at.path, Object.keys(this.remoteUrls), this.defaultBranchName).catch((error: unknown) => ({
      ...EMPTY_REPOSITORY_STATE,
      error: errorMessage(error),
    }));
  }

  /** Refreshes now — *after* any refresh underway, which may have read a tree still changing: a
   *  commit's `add --all` wakes the watcher while `commit` runs, reporting the staged state. */
  async refresh(): Promise<RepositoryState> {
    // Until the first read is in, `isGit` says nothing yet and a refresh would answer the empty
    // state. A failed start leaves `isGit` as it was, which the refresh below answers by.
    await this.starting?.catch(() => undefined);
    while (this.inflight) {
      await this.inflight;
    }
    // This run covers whatever the watcher was waiting for, pending or scheduled: an action's own
    // writes wake the watcher, and its timer would read the same state a second time.
    this.refreshPending = false;
    clearTimeout(this.debounceTimer);
    return this.runRefresh();
  }

  /** A refresh for changes the watcher may have missed (the window regained focus), through the
   *  watcher's schedule: at least REFRESH_MIN_INTERVAL_MS after the last one. */
  refreshSoon(): void {
    if (this.isGit && !this.disposed) {
      this.scheduleRefresh();
    }
  }

  private runRefresh(): Promise<RepositoryState> {
    if (!this.isGit || this.disposed) {
      return Promise.resolve(this.state);
    }
    this.inflight = (async () => {
      if (this.configStale) {
        await this.loadConfig();
      }
      this.emit(await this.read());
      // What the views are given, not the bare read: `emit` lays the config over it (the remotes'
      // urls, each worktree's base and key).
      return this.state;
    })().finally(() => {
      this.inflight = undefined;
      this.lastRefreshAt = Date.now();
      if (this.refreshPending && !this.disposed) {
        this.refreshPending = false;
        // Back through the schedule: a direct rerun bypasses the debounce and chains git processes.
        this.scheduleRefresh();
      }
    });
    return this.inflight;
  }

  /** The read's state with remotes completed: each url, and a remote without remote-tracking refs
   *  (`for-each-ref` can't name it, leaving nothing to push to). `origin` first: commands use the
   *  first remote. */
  private emit(read: RepositoryState): void {
    if (this.disposed || (read.error !== undefined && this.reportMissing())) {
      return;
    }
    const names = new Set([...read.remotes.map((remote) => remote.name), ...Object.keys(this.remoteUrls)]);
    const remotes = [...names]
      .sort((a, b) => Number(b === "origin") - Number(a === "origin"))
      .map((name) => {
        const known = read.remotes.find((remote) => remote.name === name);
        return {
          name,
          branches: known?.branches ?? [],
          mergedBranches: known?.mergedBranches ?? [],
          url: this.remoteUrls[name],
        };
      });
    const worktrees = read.worktrees.map((worktree) => ({
      ...worktree,
      // Only a linked worktree carries a key; the repository's branch has a base where TET made it.
      base: worktree.branch === undefined ? undefined : ownValue(this.branchBases, worktree.branch),
      key: worktree.isRepository ? undefined : this.worktreeKeyOf(worktree.path),
    }));
    const next: RepositoryState = { ...read, remotes, worktrees };
    this.reportError(next);
    // Only on an actual change: the watcher fires for edits leaving the state identical, and every
    // emit re-renders the views.
    if (!this.disposed && !isDeepStrictEqual(next, this.state)) {
      this.state = next;
      this.callbacks.onState(next);
    }
  }

  /** For the watcher: refreshes once events settle, at least REFRESH_MIN_INTERVAL_MS after the last
   *  one finished. A refresh underway is not joined — it reschedules when it read too early. */
  private scheduleRefresh(): void {
    this.debounceTimer = settle(this.debounceTimer, this.lastRefreshAt, () => {
      if (this.inflight) {
        this.refreshPending = true;
        return;
      }
      void this.runRefresh();
    });
  }

  /** One command at a time, refreshing after: two race for the index lock. Another arriving
   *  meanwhile is refused. */
  private async runAction<T extends GitActionResult>(action: () => Promise<T>): Promise<T | ActionRefused> {
    if (this.holding.getStore()) {
      // Within `exclusive`: its hold is this command's, and it refreshes once all have run.
      return action().catch(failure);
    }
    // The periodic fetch holds the lock too, the repository's for its worktrees as well; a click
    // waits for it rather than fails.
    for (let fetching = this.fetchUnderway(); fetching; fetching = this.fetchUnderway()) {
      await fetching;
    }
    // Closed meanwhile: dispose() resolved once the fetch ended, and a worktree's folder may now be
    // being removed — git started in it would fail it on win32 ("Permission denied").
    if (this.disposed) {
      return { ok: false, error: "The repository was closed" };
    }
    if (this.actionRunning) {
      return { ok: false, error: "A git command is already running for this repository" };
    }
    this.actionRunning = true;
    try {
      // A rejection is the git process gone; reported like any failure.
      const running = action().catch(failure);
      this.action = running;
      const result = await running;
      await this.refresh();
      return result;
    } finally {
      this.actionRunning = false;
    }
  }

  /** `runAction` for a command that may stop on conflicts, its refusal then saying where they are:
   *  read off the state refreshed after it, never git's words. */
  private async conflictingAction<T extends GitActionResult>(action: () => Promise<T>): Promise<T | GitRefused> {
    const result: GitActionResult = await this.runAction(action);
    return !result.ok && result.needsConfirmation === undefined && this.hasConflicts()
      ? { ...result, conflicts: this.at.ref }
      : (result as T | GitRefused);
  }

  /** Whether the last state read lists a file in conflict. */
  hasConflicts(): boolean {
    return this.state.changes.some((change) => change.status === "conflicted");
  }

  /** The periodic fetch underway in this project, its own or the repository's. */
  private fetchUnderway(): Promise<void> | undefined {
    return this.autoFetching ?? this.siblings().find((sibling) => sibling.autoFetching !== undefined)?.autoFetching;
  }

  /**
   * Several commands, and what happens between them, in one hold of the slot: refused up front when
   * another command runs, never halfway. projects.ts's worktree delete closes the worktree midway,
   * which must not be for nothing. This repository's commands called from `steps` run in
   * the hold; a call from anywhere else meanwhile is refused as usual.
   */
  exclusive<T extends GitActionResult>(steps: () => Promise<T>): Promise<T | ActionRefused> {
    return this.runAction(() => this.holding.run(true, steps));
  }

  checkout(target: CheckoutTarget): Promise<GitCommandResult> {
    return this.runAction(() => git.checkout(this.at.path, target, this.state.localBranches));
  }

  fetch(login?: GitLogin): Promise<GitCommandResult> {
    return this.runAction(async () => {
      // The remote whose login is looked up, named: git's default could be another host's.
      const remote = headRemote(this.state);
      const fetched = await this.network(remote, login, (networkLogin) => git.fetch(this.at.path, remote, networkLogin));
      await git.fastForwardBranches(this.at.path);
      return fetched;
    });
  }

  /** Then, as GitHub Desktop does, the remote's HEAD is asked for again and the other branches only
   *  behind their upstreams are moved up. */
  pull(login?: GitLogin): Promise<GitCommandResult> {
    return this.conflictingAction(async () => {
      const remote = headRemote(this.state);
      const pulled = await this.network(remote, login, (networkLogin) => git.pull(this.at.path, networkLogin, remote));
      await git.fastForwardBranches(this.at.path);
      return pulled;
    });
  }

  /** Pushes the current branch (`pushBranch`). */
  push(login?: GitLogin): Promise<GitCommandResult> {
    return this.pushBranch(undefined, login);
  }

  /** Pushes a local branch, the current one unless named, to its upstream, or publishes it to
   *  `branchRemote` when it has none; one not checked out is pushed without a checkout. */
  pushBranch(name: string | undefined, login?: GitLogin): Promise<GitCommandResult> {
    return this.runAction(() => {
      const branch = name ?? this.state.head;
      const upstream = upstreamOf(this.state, branch);
      const remote = branchRemote(this.state, branch);
      if (!remote) {
        return Promise.resolve({ ok: false, error: "This repository has no remote to push to" });
      }
      if (name === undefined && this.state.detached) {
        return Promise.resolve({ ok: false, error: "HEAD is detached — check out a branch to push it" });
      }
      return this.network(remote, login, (networkLogin) => git.push(this.at.path, remote, branch, upstream?.branch, networkLogin));
    });
  }

  /** A command reaching `remote`, with the login typed for it or the one kept for its url
   *  (GitLoginStore.run); with no remote, or none whose url is known, the command as it is. */
  private network(
    remote: string | undefined,
    login: GitLogin | undefined,
    command: (login?: NetworkLogin) => Promise<GitCommandResult>,
  ): Promise<GitCommandResult> {
    const url = remote === undefined ? undefined : this.remoteUrls[remote];
    return url === undefined ? command() : this.logins.run(this.at.path, url, login, command);
  }

  /** The config is read again by the refresh after, since only this changes a url. */
  setRemoteUrl(remote: string, url: string): Promise<GitCommandResult> {
    return this.configAction(() => git.setRemoteUrl(this.at.path, remote, url));
  }

  /** `runAction` for a command writing the config, which the refresh after then reads again. */
  private configAction(action: () => Promise<GitCommandResult>): Promise<GitCommandResult> {
    return this.runAction(async () => {
      const result = await action();
      this.configStale = true;
      return result;
    });
  }

  /** The refresh after reads the config again, which holds the new branch's base. */
  createBranch(name: string, startPoint: CheckoutTarget): Promise<GitCommandResult> {
    return this.configAction(() => git.createBranch(this.at.path, name, startPoint));
  }

  /** A new branch at `base`, checked out at `target` (git.ts's worktreeAdd). The refresh after reads
   *  the config again: this is what records `branch.<name>.base`, and the new row shows it at once. */
  addWorktree(target: string, branch: string, base: CheckoutTarget): Promise<GitCommandResult> {
    return this.configAction(() => git.worktreeAdd(this.at.path, target, branch, base));
  }

  removeWorktree(target: string, force: boolean): Promise<GitCommandResult> {
    return this.runAction(() => git.worktreeRemove(this.at.path, target, force));
  }

  pruneWorktrees(): Promise<GitCommandResult> {
    return this.runAction(() => git.worktreePrune(this.at.path));
  }

  /** git moves the branch's whole config section with it, `branch.<name>.base` included, so the
   *  refresh after reads the config again. */
  renameBranch(from: string, to: string): Promise<GitCommandResult> {
    return this.configAction(() => git.renameBranch(this.at.path, from, to));
  }

  /** The second half of a rename on the remote, after `renameBranch`: publishes `name` there, which
   *  makes it the upstream, then deletes `previous` unless it is the same branch. Tried again with a
   *  login for the same two steps. */
  renameRemoteBranch(remote: string, name: string, previous: string, login?: GitLogin): Promise<GitCommandResult> {
    return this.configAction(async () => {
      const published = await this.network(remote, login, (networkLogin) => git.push(this.at.path, remote, name, undefined, networkLogin));
      if (!published.ok || previous === name) {
        return published;
      }
      return this.network(remote, login, (networkLogin) => git.deleteRemoteBranch(this.at.path, remote, previous, networkLogin));
    });
  }

  /** Locally and, if asked, its upstream on the remote. Local first: it can't fail for reasons off the
   *  machine. The checked-out branch gives way to the default branch first, as in GitHub Desktop. */
  deleteBranch(name: string, onRemote: boolean): Promise<GitCommandResult> {
    return this.runAction(async () => {
      const upstream = upstreamOf(this.state, name);
      if (!this.state.detached && name === this.state.head) {
        const fallback = this.state.defaultBranch;
        if (!fallback || (fallback.remote === undefined && fallback.name === name)) {
          return { ok: false, error: `There is no default branch to switch to before deleting ${name}` };
        }
        const switched = await git.checkout(this.at.path, fallback, this.state.localBranches);
        if (!switched.ok) {
          return switched;
        }
      }
      const local = await git.deleteBranch(this.at.path, name);
      if (!local.ok || !onRemote) {
        return local;
      }
      return upstream
        ? this.network(upstream.remote, undefined, (login) => git.deleteRemoteBranch(this.at.path, upstream.remote, upstream.branch, login))
        : { ok: false, error: `${name} has no upstream to delete on a remote` };
    });
  }

  /** A remote branch alone: from its row under the remote, and the second try of a `deleteBranch`
   *  whose remote half wanted a login. */
  deleteRemoteBranch(remote: string, name: string, login?: GitLogin): Promise<GitCommandResult> {
    return this.runAction(() =>
      this.network(remote, login, (networkLogin) => git.deleteRemoteBranch(this.at.path, remote, name, networkLogin)),
    );
  }

  /** `fastForwardOnto`: see git.ts's merge. */
  merge(target: CheckoutTarget, fastForwardOnto?: string): Promise<GitCommandResult> {
    return this.conflictingAction(() => git.merge(this.at.path, target, fastForwardOnto));
  }

  /** A read beside the actions, never on the refresh path. */
  conflictMarkers(base: CheckoutTarget): Promise<string[]> {
    return git.conflictMarkers(this.at.path, base);
  }

  /** Unless `confirmed`, refused with `rewrites-pushed` where it would rewrite commits the upstream
   *  has: the caller asks, since pushing them afterwards takes a force push. */
  rebase(target: CheckoutTarget, confirmed: boolean): Promise<GitActionResult> {
    return this.conflictingAction(async () => {
      if (!confirmed && (await git.rebaseRewritesPushed(this.at.path, target))) {
        return { ok: false, needsConfirmation: "rewrites-pushed" };
      }
      return git.rebase(this.at.path, target);
    });
  }

  abort(): Promise<GitCommandResult> {
    return this.runAction(() => {
      const operation = this.state.operation;
      return operation ? git.abortOperation(this.at.path, operation) : Promise.resolve({ ok: false, error: "Nothing is in progress here" });
    });
  }

  createTag(name: string, target: CheckoutTarget, message: string): Promise<GitCommandResult> {
    return this.runAction(() => git.createTag(this.at.path, name, target, message));
  }

  pushTag(name: string, login?: GitLogin): Promise<GitCommandResult> {
    return this.runAction(() => {
      const remote = defaultRemote(this.state);
      return remote
        ? this.network(remote, login, (networkLogin) => git.pushTag(this.at.path, remote, name, networkLogin))
        : Promise.resolve({ ok: false, error: "This repository has no remote to push the tag to" });
    });
  }

  deleteTag(name: string, onRemote: boolean): Promise<GitCommandResult> {
    return this.runAction(async () => {
      const local = await git.deleteTag(this.at.path, name);
      return !local.ok || !onRemote ? local : this.deleteTagOnRemote(name, undefined);
    });
  }

  /** The remote half alone: the second try of a `deleteTag` that wanted a login. */
  deleteRemoteTag(name: string, login?: GitLogin): Promise<GitCommandResult> {
    return this.runAction(() => this.deleteTagOnRemote(name, login));
  }

  private deleteTagOnRemote(name: string, login: GitLogin | undefined): Promise<GitCommandResult> {
    const remote = defaultRemote(this.state);
    return remote
      ? this.network(remote, login, (networkLogin) => git.deleteRemoteTag(this.at.path, remote, name, networkLogin))
      : Promise.resolve({ ok: false, error: "This repository has no remote to delete the tag from" });
  }

  checkoutTag(name: string): Promise<GitCommandResult> {
    return this.runAction(() => git.checkoutTag(this.at.path, name));
  }

  /** Why these paths, or all changes, cannot be committed, asked before the commit's question: a
   *  conflict left unresolved among them — `add` would take it as resolved. A read beside the
   *  actions, never on the refresh path, and no git process unless the list shows a conflict. */
  commitRefusal(paths?: string[]): Promise<string | undefined> {
    const changes = this.changesByPath();
    const listed = paths ?? [...changes.keys()];
    return listed.some((filePath) => changes.get(filePath)?.status === "conflicted")
      ? this.unresolvedRefusal(paths)
      : Promise.resolve(undefined);
  }

  /** `commitRefusal` asked of git alone: the commit's own check, which a list not yet refreshed
   *  must not let through. */
  private async unresolvedRefusal(paths?: string[]): Promise<string | undefined> {
    try {
      const unresolved = await git.unresolvedConflicts(this.at.path, paths);
      if (unresolved.length === 0) {
        return undefined;
      }
      const named = unresolved.length > MAX_NAMED_CONFLICTS ? unresolved.slice(0, MAX_NAMED_CONFLICTS - 1) : unresolved;
      const rest = unresolved.length - named.length;
      return `Resolve the conflicts in ${named.join(", ")}${rest > 0 ? ` and ${rest} more files` : ""} before committing`;
    } catch (error) {
      return errorMessage(error);
    }
  }

  /** Commits everything, untracked files included. */
  commitAll(message: string): Promise<GitCommandResult> {
    return this.runAction(async () => {
      const refusal = await this.unresolvedRefusal();
      return refusal ? { ok: false, error: refusal } : git.commitAll(this.at.path, message);
    });
  }

  /** Commits only these files, untracked ones included. */
  commitPaths(message: string, paths: string[]): Promise<GitCommandResult> {
    return this.runAction(async () => {
      const refusal = await this.unresolvedRefusal(paths);
      if (refusal) {
        return { ok: false, error: refusal };
      }
      const changes = this.changesByPath();
      const untracked = paths.filter((filePath) => changes.get(filePath)?.status === "untracked");
      return git.commitPaths(this.at.path, message, this.pathspec(paths), untracked);
    });
  }

  /** Stashes everything, untracked files included. */
  stashPush(message: string): Promise<GitCommandResult> {
    return this.runAction(() => git.stashPush(this.at.path, message));
  }

  /** These paths plus each rename's old one: a commit given only the new path takes half a rename. */
  pathspec(paths: string[]): string[] {
    const changes = this.changesByPath();
    const expanded = [...paths];
    const listed = new Set(paths);
    for (const filePath of paths) {
      const origPath = changes.get(filePath)?.origPath;
      if (origPath && !listed.has(origPath)) {
        expanded.push(origPath);
        listed.add(origPath);
      }
    }
    return expanded;
  }

  /** Each change by its path, the first where one is listed twice. */
  private changesByPath(): Map<string, FileChange> {
    const changes = new Map<string, FileChange>();
    for (const change of this.state.changes) {
      if (!changes.has(change.path)) {
        changes.set(change.path, change);
      }
    }
    return changes;
  }

  /** By the stash's commit, which a stash made meanwhile doesn't move. */
  stash(command: StashCommand, sha: string): Promise<GitCommandResult> {
    return this.conflictingAction(() => git.stash(this.at.path, command, sha));
  }

  /** Throws away changes to these files, each file on disk going to the trash first, as in GitHub
   *  Desktop, so an edit can be had back. A merge stays in progress: a conflict is only reset to HEAD.
   *  When the trash fails, what went to it before is still reset and the rest is left
   *  (`trash-failed`); `permanently` then deletes instead. */
  discard(paths: string[], permanently: boolean): Promise<GitActionResult> {
    // Through runAction: `git restore` takes the index lock, and failing on it during a fetch or
    // checkout would leave the files already trashed.
    return this.runAction(async () => {
      const targets: DiscardTargets = { restore: [], drop: [] };
      const byPath = this.changesByPath();
      const changes = paths.flatMap((filePath) => byPath.get(filePath) ?? []);
      const unsure = changes.filter((change) => change.status === "untracked" || change.status === "conflicted");
      const inHead = new Set(
        unsure.length > 0
          ? await git.readHeadPaths(
              this.at.path,
              unsure.map((change) => change.path),
            )
          : [],
      );
      for (const change of changes) {
        const filePath = change.path;
        // An untracked file HEAD has was untracked by `git rm --cached`: HEAD's version comes back.
        const notInHead = ["untracked", "added", "renamed", "conflicted"].includes(change.status) && !inHead.has(filePath);
        // Staged, then deleted on disk, still reads "added": nothing to trash. A tracked directory is
        // a submodule, which git restores and the trash must not take; an untracked one (a
        // repository inside this one) goes whole.
        const absolute = path.join(this.at.path, filePath);
        const stat = change.status === "deleted" ? undefined : await fs.promises.lstat(absolute).catch(() => undefined);
        if (stat && (change.status === "untracked" || !stat.isDirectory())) {
          try {
            await shell.trashItem(absolute);
          } catch (error) {
            if (!permanently) {
              // Reset what the trash already took, or it would be missing until asked again.
              const reset = await git.discard(this.at.path, targets);
              const message = errorMessage(error);
              return reset.ok ? { ok: false, error: message, needsConfirmation: "trash-failed" } : reset;
            }
            // What HEAD has is written over by the restore; the rest would stay behind untracked.
            if (notInHead) {
              await fs.promises.rm(absolute, { recursive: true, force: true });
            }
          }
        }
        // Only a rename's old path is in HEAD; the new one goes like an untracked file.
        if (change.status === "renamed" && change.origPath) {
          targets.restore.push(change.origPath);
        }
        (notInHead ? targets.drop : targets.restore).push(filePath);
      }

      return git.discard(this.at.path, targets);
    });
  }

  ignore(filePath: string, scope: "file" | "extension"): Promise<GitCommandResult> {
    return this.runAction(() => git.ignorePath(this.at.path, filePath, scope));
  }

  /** The Explorer's listing (explorer.ts): a filesystem walk off the index lock `runAction` holds. */
  listExplorer(settings: ExplorerSettings): Promise<ExplorerListing> {
    this.explorerShowsIgnored = !settings.excludeGitIgnore;
    return listExplorer(this.at.path, settings);
  }

  /** The Search section's matches (explorer.ts); a search is given up once the next one is asked for. */
  searchFiles(query: FileSearchQuery): Promise<FileSearchResult> {
    this.search?.abort();
    this.search = new AbortController();
    return searchFiles(this.at.path, query, this.search.signal);
  }

  createFile(filePath: string): Promise<ActionResult> {
    return createFile(this.at.path, filePath);
  }

  createDirectory(dirPath: string): Promise<ActionResult> {
    return createDirectory(this.at.path, dirPath);
  }

  deletePath(filePath: string): Promise<ActionResult> {
    return deletePath(this.at.path, filePath);
  }

  renamePath(fromPath: string, toPath: string): Promise<ActionResult> {
    return renamePath(this.at.path, fromPath, toPath);
  }

  /** A file for the editor tab: the working tree's text, plus HEAD's (the diff's original side)
   *  only where git reports a change — an unchanged file is its own original, a plain editor. A
   *  deleted, binary or too-large file is read-only (`isReadOnly` in editor-views.ts). */
  async readFile(filePath: string): Promise<FileContent> {
    const base = { path: filePath, content: "", mtimeMs: 0, binary: false, tooLarge: false };
    const absolute = resolveInside(this.at.path, filePath);
    if (!absolute) {
      return { ...base, error: OUTSIDE_REPOSITORY.error };
    }
    const change = this.state.changes.find((candidate) => candidate.path === filePath);
    try {
      const stat = await fs.promises.stat(absolute).catch(() => null);
      if (!stat) {
        // Missing: a file git reports deleted shows as all removed, anything else is an error.
        return change?.status === "deleted"
          ? { ...base, deleted: true, head: await this.headBlob(filePath, change) }
          : { ...base, error: "Not a file", notFound: true };
      }
      if (!stat.isFile()) {
        return { ...base, error: "Not a file" };
      }
      if (stat.size > MAX_EDIT_BYTES) {
        return { ...base, mtimeMs: stat.mtimeMs, tooLarge: true };
      }
      // Only a file inside, links resolved: a sandboxed agent writes into this folder, and a link it
      // leaves would show, and save into, any file of this machine.
      const handle = await openInside(this.at.path, absolute, "r");
      let buffer: Buffer;
      try {
        buffer = await handle.readFile();
      } finally {
        await handle.close();
      }
      const extracted = odfText(filePath, buffer, MAX_EDIT_BYTES);
      const binary = extracted === undefined && buffer.includes(0);
      const image = isImage(filePath) ? toDataUrl(filePath, buffer) : undefined;
      return {
        ...base,
        mtimeMs: stat.mtimeMs,
        binary,
        image,
        extracted: extracted !== undefined || undefined,
        content: extracted ?? (binary ? "" : buffer.toString("utf8")),
        // A non-image binary has nothing to compare; don't spend a git process on it.
        head: binary && !image ? undefined : await this.headBlob(filePath, change),
      };
    } catch (error) {
      return { ...base, error: errorMessage(error) };
    }
  }

  /** The diff editor's original side for a changed file. Untracked costs no git process. A dead git
   *  process leaves the side out rather than failing the open — the file just carries no marks. */
  private headBlob(filePath: string, change: FileChange | undefined): Promise<HeadBlob | undefined> {
    if (!change) {
      return Promise.resolve(undefined);
    }
    if (change.status === "untracked") {
      return Promise.resolve(MISSING_BLOB);
    }
    return git.readBlobAt(this.at.path, "HEAD", filePath, { origPath: change.origPath, maxBytes: MAX_EDIT_BYTES }).catch(() => undefined);
  }

  /** The Graph's commits, only those `search` finds if given. A read beside `runAction`: it touches
   *  neither index nor working tree. */
  log(limit: number, search?: CommitSearch, skip?: number): Promise<GraphCommit[]> {
    return git
      .readLog(
        this.at.path,
        Math.min(Math.max(Math.floor(limit) || 1, 1), MAX_GRAPH_COMMITS),
        graphRevisions(this.state),
        search,
        Math.min(Math.max(Math.floor(skip ?? 0) || 0, 0), MAX_GRAPH_COMMITS),
      )
      .catch(() => []);
  }

  /** What a Graph commit changed against its first parent (`parent` absent for a root commit). */
  commitFiles(sha: string, parent: string | undefined): Promise<FileChange[]> {
    if (!isObjectId(sha) || (parent !== undefined && !isObjectId(parent))) {
      return Promise.resolve([]);
    }
    return git.readCommitFiles(this.at.path, sha, parent).catch(() => []);
  }

  /** A commit's file against its first parent, both sides read-only. A side git cannot read is
   *  `missing`, so the diff shows the file added or deleted. */
  async readCommitFile(
    sha: string,
    parent: string | undefined,
    filePath: string,
    origPath: string | undefined,
  ): Promise<CommitFileContent> {
    const options = { maxBytes: MAX_EDIT_BYTES };
    if (!isObjectId(sha) || (parent !== undefined && !isObjectId(parent))) {
      return { original: MISSING_BLOB, modified: MISSING_BLOB };
    }
    const [original, modified] = await Promise.all([
      parent ? git.readBlobAt(this.at.path, parent, filePath, { ...options, origPath }).catch(() => MISSING_BLOB) : MISSING_BLOB,
      git.readBlobAt(this.at.path, sha, filePath, options).catch(() => MISSING_BLOB),
    ]);
    return { original, modified };
  }

  /** Refuses when the mtime changed since the read, so a save never silently overwrites another
   *  edit. Written in place: the user's source file, not one other processes read, and in place
   *  keeps mode and links. One deleted meanwhile is refused the same way, and made anew only when
   *  expected missing (`MISSING_MTIME_MS`) — never over one that came back. */
  async writeFile(filePath: string, content: string, expectedMtimeMs: number): Promise<FileWriteResult> {
    const absolute = resolveInside(this.at.path, filePath);
    if (!absolute) {
      return OUTSIDE_REPOSITORY;
    }
    const changed = "The file changed on disk since it was opened";
    const missing = expectedMtimeMs === MISSING_MTIME_MS;
    try {
      // Inside only, as readFile reads.
      const handle = await openInside(this.at.path, absolute, missing ? "wx" : "r+").catch(async (error: unknown) => {
        const code = (error as NodeJS.ErrnoException).code;
        if (!missing && code === "ENOENT") {
          return { ok: false as const, error: "The file was deleted on disk since it was opened", diskMtimeMs: MISSING_MTIME_MS };
        }
        if (missing && code === "EEXIST") {
          return { ok: false as const, error: changed, diskMtimeMs: (await fs.promises.stat(absolute)).mtimeMs };
        }
        throw error;
      });
      if ("ok" in handle) {
        return handle;
      }
      try {
        if (!missing) {
          const before = await handle.stat();
          if (before.mtimeMs !== expectedMtimeMs) {
            return { ok: false, error: changed, diskMtimeMs: before.mtimeMs };
          }
          await handle.truncate(0);
        }
        await handle.writeFile(content, "utf8");
        const after = await handle.stat();
        return { ok: true, mtimeMs: after.mtimeMs };
      } finally {
        await handle.close();
      }
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  private startWatching(): void {
    try {
      this.watcher = fs.watch(this.at.path, { recursive: true }, (event, filename) => this.onGitEvent(filename?.toString(), event));
      this.watcher.on("error", (error) => this.onWatchError(this.at.path, error));
      this.watchLinkedGitDir();
    } catch (error) {
      // A filesystem that can't watch recursively throws here instead of emitting an error. The
      // root's watcher may already stand when the git directory's threw.
      this.onWatchError(this.at.path, error);
    }
  }

  /**
   * A linked worktree's or a submodule's `.git` is a file naming the git directory elsewhere, where
   * a commit or checkout in a terminal writes HEAD, index and refs without an event under the root.
   * `gitdir`, and for a worktree the `commondir` holding it, whose events are named as the root's
   * `.git/` ones.
   */
  private watchLinkedGitDir(): void {
    const linked = readLinkedGitDir(this.at.path);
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
      if (watchedDirectoryGone(this.at.path, name)) {
        this.onWatchError(this.at.path);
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
      this.configStale = true;
    }
    // `git add -f` or `git rm --cached` makes a folder partly tracked or wholly ignored again.
    if (name && isIndexFile(name, ownWorktree)) {
      invalidateIgnored(this.at.path);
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
      invalidateIgnored(this.at.path);
      this.scheduleReloadIgnored();
      this.scheduleFilesChanged();
    }
    if (rootEvent !== undefined) {
      this.notifyWatchedFile(name);
    }
    this.scheduleRefresh();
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
    const read = listIgnored(this.at.path)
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

  /** Only a missing repository folder closes the project; a worktree belongs to syncWorktrees. */
  private reportMissing(): boolean {
    if (this.at.ref.worktree !== undefined || !directoryMissing(this.at.path)) {
      return false;
    }
    if (!this.disposed) {
      this.callbacks.onMissing();
    }
    return true;
  }

  /** A watcher failed, logged, or (no `error`) its directory went: both watchers are put back. */
  private onWatchError(dir: string, error?: unknown): void {
    const missing = this.reportMissing();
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
        invalidateIgnored(this.at.path);
        this.reloadIgnored();
        void this.refresh();
        this.scheduleFilesChanged();
      }
    }, delay);
  }

  /**
   * Resolves once the git commands this repository started have ended: a running one's working
   * directory is the folder, which Windows then keeps from being moved or removed — and a
   * worktree's is, right after it closes (projects.ts).
   */
  dispose(): Promise<void> {
    // Read by a refresh whose git call may outlive this.
    this.disposed = true;
    this.search?.abort();
    clearTimeout(this.debounceTimer);
    clearTimeout(this.commandsTimer);
    clearTimeout(this.filesTimer);
    clearTimeout(this.ignoredTimer);
    forgetIgnored(this.at.path);
    this.watchedFileTimers.forEach(clearTimeout);
    clearTimeout(this.watchRetryTimer);
    clearInterval(this.autoFetchTimer);
    this.closeWatchers();
    // The git process caches per-directory answers; on quit it is stopped after this.
    void git.forget(this.at.path).catch(() => undefined);
    return Promise.allSettled([this.starting, this.inflight, this.action, this.autoFetching, ...this.ignoredReads]).then(() => undefined);
  }

  /** Resolves once the action underway has ended, whatever else still runs. */
  actionEnded(): Promise<void> {
    return Promise.resolve(this.action).then(() => undefined);
  }
}

/** A Repository per open repository and worktree, by `refKey`. */
export class RepositoryManager {
  private readonly repositories = new Map<string, Repository>();

  constructor(
    private readonly dataRoot: string,
    private readonly logins: GitLoginStore,
    private readonly callbacks: RepositoryManagerCallbacks,
  ) {}

  open(resolved: ResolvedRef): Repository {
    const { ref } = resolved;
    const existing = this.repositories.get(refKeyOf(ref));
    if (existing) {
      return existing;
    }
    const repository: Repository = new Repository(
      resolved,
      (worktreePath) => projectWorktreeKey(this.dataRoot, ref.projectId, worktreePath),
      this.logins,
      {
        onState: (state) => this.callbacks.onState(ref, state),
        onNotice: this.callbacks.onNotice,
        // A worktree's own copy of tet.json counts for nothing.
        onCommandsChanged: () => {
          if (ref.worktree === undefined) {
            this.callbacks.onCommandsChanged(ref.projectId);
          }
        },
        onFilesChanged: () => this.callbacks.onFilesChanged(ref),
        onFileChanged: (filePath) => this.callbacks.onFileChanged(ref, filePath),
        onMissing: () => this.callbacks.onMissing(ref.projectId),
      },
      () => [...this.repositories.values()].filter((other) => other !== repository && other.at.ref.projectId === ref.projectId),
    );
    this.repositories.set(refKeyOf(ref), repository);
    void repository.start();
    return repository;
  }

  get(ref: ProjectRef): Repository | undefined {
    return this.repositories.get(refKeyOf(ref));
  }

  /** Every open repository and worktree lists its files anew, e.g. after a setting of the Explorer's
   *  listing changed. */
  announceFilesChanged(): void {
    for (const repository of this.repositories.values()) {
      this.callbacks.onFilesChanged(repository.at.ref);
    }
  }

  /** Resolves once its git commands have ended (Repository.dispose); it is gone at once. */
  close(ref: ProjectRef): Promise<void> {
    const closing = this.repositories.get(refKeyOf(ref))?.dispose();
    this.repositories.delete(refKeyOf(ref));
    return closing ?? Promise.resolve();
  }

  /**
   * For quitting; all are gone at once. Resolves once every one's action has ended (a commit, a
   * push): nothing uses their folders again, and a read or a periodic fetch cut short leaves
   * nothing behind, so unlike `close` this does not wait for those.
   */
  disposeAll(): Promise<void> {
    const repositories = [...this.repositories.values()];
    this.repositories.clear();
    for (const repository of repositories) {
      void repository.dispose();
    }
    return Promise.all(repositories.map((repository) => repository.actionEnded())).then(() => undefined);
  }
}
