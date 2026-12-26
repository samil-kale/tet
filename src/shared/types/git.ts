import type { ActionDone, ActionRefused } from "./action";
import type { ProjectRef } from "./project";
import { ownValue } from "../own-value";

/** A username and password (or token) typed into TET for a git host. */
export interface GitLogin {
  username: string;
  password: string;
}

export interface RemoteInfo {
  name: string;
  /** Without the remote prefix, e.g. "development". */
  branches: string[];
  /** Those merged into the default branch. */
  mergedBranches: string[];
  /** e.g. "git@github.com:owner/repo.git"; read when the project opens, not on every refresh. */
  url?: string;
}

export type StashCommand = "apply" | "pop" | "drop";

export interface StashEntry {
  /** e.g. "stash@{0}". Not stable: dropping one renumbers the rest. */
  ref: string;
  /** The stash's commit, which the commands take. */
  sha: string;
  /** git's line, e.g. "WIP on main: 1a2b3c the last commit's subject". */
  message: string;
}

/** A merge or rebase stopped half-way, which the UI offers to abort. */
export type GitOperation = "merge" | "rebase";

export type ChangeStatus = "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflicted";

export interface FileChange {
  /** Repository-relative path, forward slashes. */
  path: string;
  status: ChangeStatus;
  /** Set for renames. */
  origPath?: string;
}

export interface GraphRef {
  /** Without `refs/heads/`, `refs/remotes/` or `refs/tags/`. */
  name: string;
  kind: "local" | "remote" | "tag";
}

export interface GraphCommit {
  sha: string;
  /** First parent first; empty for a root commit. */
  parents: string[];
  subject: string;
  author: string;
  /** Unix seconds. */
  date: number;
  refs: GraphRef[];
  /** HEAD itself, detached or not. */
  head?: true;
}

/** A fixed string, case ignored. */
export interface CommitSearch {
  text: string;
  field: "message" | "author" | "path";
}

export interface RepositoryState {
  /** Branch name, or the short commit id while HEAD is detached. */
  head: string;
  detached: boolean;
  /** The branch's commit; absent while detached (`head` is the id then) or unborn. Tells a pull or
   *  reset apart from the branch standing still. */
  headCommit?: string;
  /** The checked-out branch's upstream, which may be a local branch; absent without one or where
   *  its ref is gone. */
  upstream?: CheckoutTarget;
  /** Relative to the upstream; both 0 without one. */
  ahead: number;
  behind: number;
  localBranches: string[];
  /** Ahead/behind of non-current branches, only where `%(upstream:trackshort)` says they differ. */
  branchTrack: Record<string, { ahead: number; behind: number }>;
  /** Each local branch's upstream on a remote: what a push goes to and "Also delete on the remote"
   *  deletes. Absent without one. */
  branchUpstreams: Record<string, BranchUpstream>;
  /** The repository first, then its worktrees (git.ts's readWorktrees). A branch checked out in another
   *  one is shown there on a checkout, as git refuses it here. */
  worktrees: WorktreeInfo[];
  remotes: RemoteInfo[];
  /** What "Update from" merges and a deleted current branch gives way to, found as in GitHub
   *  Desktop: the local branch tracking the remote's HEAD branch, else the local branch of that
   *  name, else the remote branch. */
  defaultBranch?: CheckoutTarget;
  /** The local branches whose commit the default branch contains, but the default branch and the
   *  remote branches standing for it; a remote's are its `RemoteInfo.mergedBranches`. */
  mergedBranches: string[];
  /** In `for-each-ref` order. */
  tags: string[];
  stashes: StashEntry[];
  changes: FileChange[];
  operation?: GitOperation;
  /** git could not run or the folder is no repository; the rest is then empty. */
  error?: string;
}

export interface WorktreeInfo {
  /** In on-disk spelling, as a project's path. */
  path: string;
  /** Absent while detached. */
  branch?: string;
  /** The branch its checked-out branch was made from, as TET records it (`branch.<name>.base` in the
   *  repository's config, git.ts's createBranch and worktreeAdd), where its pull or merge request
   *  goes; absent for one made elsewhere. Added by `Repository.emit`, like the remote urls, not read
   *  per refresh. */
  base?: string;
  /** The one holding `.git`, which is never renamed or deleted. */
  isRepository: boolean;
  /** TET's key for a worktree it made (project-dirs.ts's worktreeKeyOf); absent for the repository
   *  and for one made elsewhere. Added by `Repository.emit`, like `base`. */
  key?: string;
  /** The worktree this state was read in. */
  current: boolean;
}

/** Nothing read yet. Never mutated, only spread from. */
export const EMPTY_REPOSITORY_STATE: RepositoryState = {
  head: "",
  detached: false,
  ahead: 0,
  behind: 0,
  localBranches: [],
  mergedBranches: [],
  branchTrack: {},
  branchUpstreams: {},
  worktrees: [],
  remotes: [],
  tags: [],
  stashes: [],
  changes: [],
};

/** Done, refused, or waiting on a question (GitQuestion). */
export type GitActionResult = GitCommandResult | GitQuestion;

/** The answer of a command that never asks. */
export type GitCommandResult = (ActionDone & NoQuestion) | GitRefused;

interface NoQuestion {
  needsConfirmation?: undefined;
}

export interface GitRefused extends ActionRefused, NoQuestion {
  /** git wanted credentials; set only by network commands (git.ts's runNetwork). */
  authRequired?: boolean;
  /** The http(s) remote that wants a login, set by main from `authRequired`: the view that offered
   *  the action asks for one and runs it again with it. Never for an ssh remote or a local path,
   *  where there is nothing to type. */
  loginUrl?: string;
  /** The repository or worktree a merge, rebase, pull or stash left with conflicts, for an agent to
   *  resolve them there (`Notice.conflicts`). */
  conflicts?: ProjectRef;
}

/**
 * Nothing was done: the command waits on a question, which the view that offered the action words
 * itself and then runs the action again confirmed (AGENTS.md: main asks nothing). Not a refusal:
 * `error` only where what stopped it said something the question shows.
 */
export interface GitQuestion {
  ok: false;
  /**
   * - `trash-failed`: a discard could not move a file to the trash; nothing was reset. Confirmed,
   *   it deletes.
   * - `rewrites-pushed`: a rebase would rewrite commits already on the upstream.
   * - `uncommitted`: a worktree has changes, so neither it nor its terminals were touched.
   */
  needsConfirmation: "trash-failed" | "rewrites-pushed" | "uncommitted";
  error?: string;
}

/** A local branch, or a remote-tracking one like "origin/development". */
export interface CheckoutTarget {
  name: string;
  remote?: string;
}

/** Why a worktree cannot be created with an older git (worktreesSupported). */
export const WORKTREES_NEED_GIT = "needs git 2.48 or newer";

/** The most commits the Graph shows, paged or read at once. */
export const MAX_GRAPH_COMMITS = 5000;

/**
 * Whether git has `worktree add --relative-paths`, which TET's worktrees are made with (git.ts's
 * worktreeAdd). Renaming and deleting need nothing new.
 */
export function worktreesSupported(version: string | undefined): boolean {
  const [major = 0, minor = 0] = (version ?? "").split(".").map((part) => parseInt(part, 10) || 0);
  return major > 2 || (major === 2 && minor >= 48);
}

/**
 * Where a new worktree's branch starts: the default branch, else (no remote HEAD and no local
 * branch named as `init.defaultBranch`) what the repository has checked out. Undefined only while
 * that is detached or unborn.
 */
export function worktreeBase(state: RepositoryState): CheckoutTarget | undefined {
  if (state.defaultBranch) {
    return state.defaultBranch;
  }
  const head = state.worktrees.find((worktree) => worktree.isRepository)?.branch;
  return head === undefined ? undefined : { name: head };
}

/** The remote used where no branch names one (tags, publishing a branch): the first, which
 *  `Repository.emit` makes "origin" where there is one. */
export function defaultRemote(state: RepositoryState): string | undefined {
  return state.remotes[0]?.name;
}

/** The remote a push of a local branch reaches: its upstream's, else `defaultRemote`. */
export function branchRemote(state: RepositoryState, branch: string): string | undefined {
  return upstreamOf(state, branch)?.remote ?? defaultRemote(state);
}

/** A local branch's name on `branchRemote`: its upstream's, else its own, as a push publishes it. */
export function branchRemoteBranch(state: RepositoryState, branch: string): string {
  return upstreamOf(state, branch)?.branch ?? branch;
}

/** The remote a fetch, pull or push of the checked-out branch reaches (`branchRemote`). */
export function headRemote(state: RepositoryState): string | undefined {
  return branchRemote(state, state.head);
}

export function upstreamOf(state: RepositoryState, branch: string): BranchUpstream | undefined {
  return ownValue(state.branchUpstreams, branch);
}

/** How far a local branch is ahead of and behind its upstream; `branchTrack` holds only branches
 *  differing from it. */
export function trackOf(state: RepositoryState, branch: string): { ahead: number; behind: number } | undefined {
  return !state.detached && branch === state.head ? { ahead: state.ahead, behind: state.behind } : ownValue(state.branchTrack, branch);
}

/** No sync without a remote, nor from a detached HEAD. */
export function syncRemote(state: RepositoryState): { remote: string | undefined; canSync: boolean } {
  const remote = headRemote(state);
  return { remote, canSync: remote !== undefined && !state.detached };
}

/** `remote/name` for a remote branch. */
export function refName(target: CheckoutTarget): string {
  return target.remote ? `${target.remote}/${target.name}` : target.name;
}

export function localBranchRef(name: string): string {
  return `refs/heads/${name}`;
}

export function remoteBranchRef(remote: string, name: string): string {
  return `refs/remotes/${remote}/${name}`;
}

export function tagRef(name: string): string {
  return `refs/tags/${name}`;
}

/**
 * What a command reading a commit is given: `refName` is ambiguous beside a tag of the same name,
 * and git then takes the tag.
 */
export function fullRefName(target: CheckoutTarget): string {
  return target.remote ? remoteBranchRef(target.remote, target.name) : localBranchRef(target.name);
}

/** On a remote, e.g. `{ remote: "origin", branch: "main" }`. */
export interface BranchUpstream {
  remote: string;
  branch: string;
}

/** As git names it: "origin/main". */
export function upstreamName(upstream: BranchUpstream): string {
  return refName({ name: upstream.branch, remote: upstream.remote });
}
