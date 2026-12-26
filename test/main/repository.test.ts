import * as assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";
import { shell } from "electron";
import { GitLoginStore } from "../../src/main/git/git-logins";
import * as git_ from "../../src/main/git/git";
import { Repository, RepositoryManager } from "../../src/main/git/repository";
import { readRepositoryPath } from "../../src/main/util/linked-git-dir";
import type { ActionResult } from "../../src/shared/types/action";
import { type GitActionResult, type GitCommandResult, type GitLogin, worktreeBase } from "../../src/shared/types/git";
import { MISSING_MTIME_MS, type FileSearchQuery, type FileSearchResult } from "../../src/shared/types/files";
import {
  commitFiles,
  eventually,
  fakeSafeStorage,
  forkUtilitiesInProcess,
  git,
  type HttpRemote,
  initBare,
  initRepository,
  isolateGitConfig,
  serveOverHttp,
  sleep,
  tempDir,
} from "../helpers";

/**
 * Repository against the real git, for what it composes beyond git.ts: the trash, the branch it
 * switches to, the question it hands back. electron's three pieces are faked: `utilityProcess` serves
 * git.ts and the search in this process as their hosts would, `shell.trashItem` moves a file into a
 * folder or fails, and `safeStorage` (helpers/index.ts's fakeSafeStorage).
 */

isolateGitConfig("tet-repository-noglobal");

forkUtilitiesInProcess();

const trash = tempDir("tet-trash-");

/** Which paths the trash refuses. */
let trashRefuses: (absolute: string) => boolean = () => false;

let trashed = 0;

Object.assign(shell, {
  trashItem: async (absolute: string) => {
    if (trashRefuses(absolute)) {
      throw new Error("The trash is not available");
    }
    fs.renameSync(absolute, path.join(trash, `${++trashed}-${path.basename(absolute)}`));
  },
});

/** What the trash holds, oldest first. */
const trashContents = (): string[] =>
  fs
    .readdirSync(trash)
    .sort((a, b) => parseInt(a) - parseInt(b))
    .map((name) => fs.readFileSync(path.join(trash, name), "utf8"));

const opened: Repository[] = [];

/** A started Repository on `dir`, disposed after the file. `worktreeKeyOf` stands in for
 *  project-dirs.ts's: which worktrees TET made. */
async function open(
  dir: string,
  // The remotes are mostly folders, which take no login.
  logins = new GitLoginStore(tempDir("tet-logins-")),
  worktreeKeyOf: (worktreePath: string) => string | undefined = () => undefined,
): Promise<Repository> {
  const repository = new Repository(
    { ref: { projectId: path.basename(dir) }, path: dir, name: () => path.basename(dir) },
    worktreeKeyOf,
    logins,
    {
      onState: () => undefined,
      onNotice: () => undefined,
      onCommandsChanged: () => undefined,
      onFilesChanged: () => undefined,
      onFileChanged: () => undefined,
      onMissing: () => undefined,
    },
  );
  opened.push(repository);
  await repository.start();
  return repository;
}

after(() => Promise.all(opened.map((repository) => repository.dispose())));

/** The login a refusal asks for; none for a command that went through. */
function loginUrlOf(result: GitCommandResult): string | undefined {
  return result.ok ? undefined : result.loginUrl;
}

/** What a result refused; nothing for one that went through. */
function errorOf(result: ActionResult): string | undefined {
  return result.ok ? undefined : result.error;
}

/** Whether `promise` has settled once everything ready to run has run. */
async function settled(promise: Promise<unknown>): Promise<boolean> {
  let ended = false;
  void promise.then(() => (ended = true));
  await new Promise((resolve) => setImmediate(resolve));
  return ended;
}

describe("a discard, through the trash as in GitHub Desktop", () => {
  let dir: string;
  let repository: Repository;
  const edit = async (): Promise<void> => {
    fs.writeFileSync(path.join(dir, "a.txt"), "edited\n");
    fs.writeFileSync(path.join(dir, "new.txt"), "new\n");
    await repository.refresh();
  };

  before(async () => {
    dir = initRepository("tet-repository-discard-");
    repository = await open(dir);
  });

  it("puts an edited file in the trash as well as an untracked one, and resets to HEAD", async () => {
    await edit();
    assert.deepEqual(await repository.discard(["a.txt", "new.txt"], false), { ok: true });
    assert.equal(fs.readFileSync(path.join(dir, "a.txt"), "utf8"), "committed\n");
    assert.equal(fs.existsSync(path.join(dir, "new.txt")), false);
    assert.deepEqual(trashContents(), ["edited\n", "new\n"]);
    assert.deepEqual(repository.getState().changes, []);
  });

  it("resets nothing where the trash fails, and deletes when asked again", async () => {
    await edit();
    trashRefuses = () => true;
    try {
      const refused = await repository.discard(["a.txt", "new.txt"], false);
      assert.deepEqual(refused, { ok: false, error: "The trash is not available", needsConfirmation: "trash-failed" });
      assert.equal(fs.readFileSync(path.join(dir, "a.txt"), "utf8"), "edited\n");
      assert.equal(fs.existsSync(path.join(dir, "new.txt")), true);

      assert.deepEqual(await repository.discard(["a.txt", "new.txt"], true), { ok: true });
      assert.equal(fs.readFileSync(path.join(dir, "a.txt"), "utf8"), "committed\n");
      assert.equal(fs.existsSync(path.join(dir, "new.txt")), false);
      assert.deepEqual(repository.getState().changes, []);
    } finally {
      trashRefuses = () => false;
    }
  });

  it("still resets what went to the trash before the trash failed", async () => {
    await edit();
    trashRefuses = (absolute) => path.basename(absolute) === "new.txt";
    try {
      const refused = await repository.discard(["a.txt", "new.txt"], false);
      assert.deepEqual(refused, { ok: false, error: "The trash is not available", needsConfirmation: "trash-failed" });
      // Asked no further: a.txt is in the trash and back to HEAD, not missing.
      assert.equal(fs.readFileSync(path.join(dir, "a.txt"), "utf8"), "committed\n");
      assert.equal(fs.existsSync(path.join(dir, "new.txt")), true);
      assert.deepEqual(repository.getState().changes, [{ path: "new.txt", status: "untracked" }]);
    } finally {
      trashRefuses = () => false;
    }
    assert.deepEqual(await repository.discard(["new.txt"], false), { ok: true });
  });

  it("puts an untracked repository inside it in the trash, whole", async () => {
    const outer = initRepository("tet-repository-nested-");
    const nested = path.join(outer, "nested");
    fs.mkdirSync(nested);
    git(nested, "init", "-q");
    fs.writeFileSync(path.join(nested, "n.txt"), "n\n");
    const holder = await open(outer);
    // A directory, not its files, even with --untracked-files=all.
    assert.deepEqual(holder.getState().changes, [{ path: "nested/", status: "untracked" }]);
    assert.deepEqual(await holder.discard(["nested/"], false), { ok: true });
    assert.equal(fs.existsSync(nested), false);
    assert.ok(fs.readdirSync(trash).some((name) => name.endsWith("-nested")));
    assert.deepEqual(holder.getState().changes, []);
  });
});

describe("a repository with a remote, as GitHub Desktop drives it", () => {
  let dir: string;
  let bare: string;
  let other: string;
  let repository: Repository;

  before(async () => {
    bare = initBare("tet-repository-bare-");
    dir = initRepository("tet-repository-remote-");
    commitFiles(dir, "second", { "b.txt": "b\n" });
    git(dir, "remote", "add", "origin", bare);
    git(dir, "push", "-q", "--set-upstream", "origin", "main");
    git(dir, "remote", "set-head", "origin", "main");
    other = tempDir("tet-repository-other-");
    git(other, "clone", "-q", bare, ".");
    repository = await open(dir);
  });

  it("hands a rebase over pushed commits back to be asked, and runs it once confirmed", async () => {
    git(dir, "branch", "older", "HEAD~1");
    await repository.refresh();
    const head = git(dir, "rev-parse", "HEAD");
    assert.deepEqual(await repository.rebase({ name: "older" }, false), { ok: false, needsConfirmation: "rewrites-pushed" });
    assert.equal(git(dir, "rev-parse", "HEAD"), head, "nothing was rebased");
    assert.deepEqual(await repository.rebase({ name: "older" }, true), { ok: true });
    git(dir, "branch", "-D", "older");
  });

  it("moves a branch only behind its upstream on a fetch", async () => {
    git(dir, "branch", "--track", "behind", "origin/main");
    commitFiles(other, "third", { "c.txt": "c\n" });
    git(other, "push", "-q");
    await repository.refresh();
    assert.deepEqual(await repository.fetch(), { ok: true });
    assert.equal(git(dir, "rev-parse", "behind"), git(dir, "rev-parse", "origin/main"));
    assert.equal(repository.getState().branchTrack.behind, undefined, "level with its upstream");
    git(dir, "branch", "-D", "behind");
  });

  it("switches to the default branch before deleting the checked-out one, and deletes its upstream", async () => {
    git(dir, "switch", "-q", "--create", "feature");
    git(dir, "push", "-q", "--set-upstream", "origin", "feature");
    await repository.refresh();
    assert.deepEqual(repository.getState().defaultBranch, { name: "main" });
    assert.deepEqual(await repository.deleteBranch("feature", true), { ok: true });
    const state = repository.getState();
    assert.equal(state.head, "main");
    assert.deepEqual(state.localBranches, ["main"]);
    assert.equal(git(bare, "branch", "--list", "feature"), "", "gone from the remote too");
  });

  it("renames a branch on the remote: publishes the new name as its upstream, then deletes the old one", async () => {
    git(dir, "switch", "-q", "--create", "before");
    git(dir, "push", "-q", "--set-upstream", "origin", "before");
    assert.deepEqual(await repository.renameBranch("before", "after"), { ok: true });
    assert.deepEqual(await repository.renameRemoteBranch("origin", "after", "before"), { ok: true });
    assert.equal(git(bare, "branch", "--list", "before"), "");
    assert.match(git(bare, "branch", "--list", "after"), /after/);
    assert.equal(git(dir, "config", "branch.after.merge"), "refs/heads/after");
    git(dir, "switch", "-q", "main");
    await repository.refresh();
  });

  it("keeps the remote branch when its name already is the new one", async () => {
    git(dir, "switch", "-q", "--create", "tracking");
    git(dir, "push", "-q", "origin", "tracking:target");
    git(dir, "branch", "--set-upstream-to=origin/target");
    assert.deepEqual(await repository.renameBranch("tracking", "target"), { ok: true });
    assert.deepEqual(await repository.renameRemoteBranch("origin", "target", "target"), { ok: true });
    assert.match(git(bare, "branch", "--list", "target"), /target/);
    git(dir, "switch", "-q", "main");
    await repository.refresh();
  });

  it("refuses to delete the checked-out branch with no default branch to switch to", async () => {
    git(dir, "remote", "set-head", "origin", "--delete");
    git(dir, "branch", "-m", "main", "trunk");
    git(dir, "switch", "-q", "--create", "lonely");
    await repository.refresh();
    assert.equal(repository.getState().defaultBranch, undefined);
    const refused = await repository.deleteBranch("lonely", false);
    assert.equal(refused.ok, false);
    assert.match(refused.error ?? "", /no default branch/);
    assert.ok(repository.getState().localBranches.includes("lonely"));
  });
});

describe("a command clicked during the periodic fetch", () => {
  it("does not run once the repository closed meanwhile", async () => {
    const dir = initRepository("tet-repository-closed-");
    const repository = await open(dir);
    let fetched = (): void => undefined;
    // The fetch underway, held and cleared as autoFetch does.
    Object.assign(repository, { autoFetching: new Promise<void>((resolve) => (fetched = resolve)) });
    const clicked = repository.createBranch("late", { name: "main" });
    const closed = repository.dispose();
    fetched();
    Object.assign(repository, { autoFetching: undefined });
    await closed;
    assert.equal((await clicked).ok, false);
    assert.equal(git(dir, "branch", "--list", "late"), "", "no git started in the closed folder");
  });
});

describe("a repository closed", () => {
  it("resolves once its read of the ignore list has ended, whose git runs in its folder", async () => {
    const repository = await open(initRepository("tet-repository-closed-ignored-"));
    let read: () => void = () => undefined;
    // A read underway, as the first read's end starts one.
    Object.assign(Reflect.get(repository, "watcher") as object, {
      ignoredReads: new Set([new Promise<void>((resolve) => (read = resolve))]),
    });
    const closed = repository.dispose();
    assert.equal(await settled(closed), false);
    read();
    await closed;
  });
});

describe("every repository disposed on quitting", () => {
  /** An open repository of a manager of its own, its first read done. */
  async function openInManager(prefix: string): Promise<{ manager: RepositoryManager; repository: Repository }> {
    const dir = initRepository(prefix);
    const manager = new RepositoryManager(tempDir("tet-repository-data-"), new GitLoginStore(tempDir("tet-logins-")), {
      onState: () => undefined,
      onNotice: () => undefined,
      onCommandsChanged: () => undefined,
      onFilesChanged: () => undefined,
      onFileChanged: () => undefined,
      onMissing: () => undefined,
    });
    const repository = manager.open({ ref: { projectId: path.basename(dir) }, path: dir, name: () => path.basename(dir) });
    await repository.refresh();
    return { manager, repository };
  }

  it("waits for the action underway", async () => {
    const { manager, repository } = await openInManager("tet-repository-quit-action-");
    let release: () => void = () => undefined;
    const action = repository.exclusive(() => new Promise<{ ok: true }>((resolve) => (release = () => resolve({ ok: true }))));
    const quit = manager.disposeAll();
    assert.equal(await settled(quit), false);
    release();
    await quit;
    assert.deepEqual(await action, { ok: true });
  });

  it("does not wait for a periodic fetch, which leaves nothing behind", async () => {
    const { manager, repository } = await openInManager("tet-repository-quit-fetch-");
    let fetched: () => void = () => undefined;
    Object.assign(repository, { autoFetching: new Promise<void>((resolve) => (fetched = resolve)) });
    const quit = manager.disposeAll();
    const ended = await settled(quit);
    fetched();
    Object.assign(repository, { autoFetching: undefined });
    assert.equal(ended, true);
  });
});

describe("a commit while conflicts stay unresolved, refused as GitHub Desktop warns of it", () => {
  const names = ["c1.txt", "c2.txt", "c3.txt", "c4.txt", "c5.txt", "c6.txt"];
  let dir: string;
  let repository: Repository;

  before(async () => {
    dir = initRepository("tet-repository-unresolved-", Object.fromEntries(names.map((name) => [name, "base\n"])));
    git(dir, "switch", "-q", "--create", "feature");
    names.forEach((name) => fs.writeFileSync(path.join(dir, name), "feature\n"));
    git(dir, "commit", "-q", "--all", "-m", "feature");
    git(dir, "switch", "-q", "main");
    names.forEach((name) => fs.writeFileSync(path.join(dir, name), "main\n"));
    git(dir, "commit", "-q", "--all", "-m", "main");
    repository = await open(dir);
  });

  it("refuses the commit itself, though the list was read before the conflicts came", async () => {
    assert.deepEqual(repository.getState().changes, []);
    assert.equal(spawnSync("git", ["merge", "feature"], { cwd: dir }).status, 1, "stopped on conflicts");
    const head = git(dir, "rev-parse", "HEAD");
    const refused = await repository.commitAll("markers");
    assert.equal(refused.ok, false);
    assert.equal(git(dir, "rev-parse", "HEAD"), head, "nothing was committed");
  });

  it("names five files at most, the rest counted", async () => {
    await repository.refresh();
    assert.equal(
      await repository.commitRefusal(),
      "Resolve the conflicts in c1.txt, c2.txt, c3.txt, c4.txt and 2 more files before committing",
    );
    assert.equal(await repository.commitRefusal(["c6.txt"]), "Resolve the conflicts in c6.txt before committing");
  });

  it("commits once every conflict is resolved", async () => {
    names.forEach((name) => fs.writeFileSync(path.join(dir, name), "resolved\n"));
    assert.equal(await repository.commitRefusal(), undefined);
    assert.deepEqual(await repository.commitAll("resolved"), { ok: true });
    assert.equal(git(dir, "show", "HEAD:c1.txt"), "resolved");
  });
});

describe("a command stopped on conflicts, which says where they are", () => {
  let dir: string;
  let repository: Repository;
  const write = (text: string): void => fs.writeFileSync(path.join(dir, "a.txt"), text);
  /** Where a result says the conflicts are. */
  const conflictsOf = (result: GitActionResult) => (result.ok || result.needsConfirmation !== undefined ? undefined : result.conflicts);

  before(async () => {
    dir = initRepository("tet-repository-conflicts-", { "a.txt": "base\n" });
    git(dir, "switch", "-q", "--create", "feature");
    commitFiles(dir, "feature", { "a.txt": "feature\n" });
    git(dir, "switch", "-q", "main");
    commitFiles(dir, "main", { "a.txt": "main\n" });
    repository = await open(dir);
  });

  it("names the repository for a merge and a rebase", async () => {
    assert.deepEqual(conflictsOf(await repository.merge({ name: "feature" })), repository.at.ref);
    assert.equal(repository.hasConflicts(), true);
    await repository.abort();
    assert.equal(repository.hasConflicts(), false);
    assert.deepEqual(conflictsOf(await repository.rebase({ name: "feature" }, true)), repository.at.ref);
    await repository.abort();
  });

  it("names it for a stash, which leaves no operation underway", async () => {
    write("stashed\n");
    assert.deepEqual(await repository.stashPush(""), { ok: true });
    commitFiles(dir, "main again", { "a.txt": "main again\n" });
    await repository.refresh();
    const stash = repository.getState().stashes[0];
    assert.ok(stash);
    assert.deepEqual(conflictsOf(await repository.stash("pop", stash.sha)), repository.at.ref);
    git(dir, "reset", "-q", "--hard");
    await repository.refresh();
  });

  it("names none for a merge refused before it began", async () => {
    write("in the way\n");
    const refused = await repository.merge({ name: "feature" });
    assert.equal(refused.ok, false);
    assert.equal(conflictsOf(refused), undefined);
  });
});

describe("worktrees, each with a branch of its own", () => {
  let dir: string;
  let worktrees: string;
  let repository: Repository;
  const at = (name: string): string => path.join(worktrees, name);
  const real = (folder: string): string => fs.realpathSync.native(folder);

  before(async () => {
    dir = initRepository("tet-repository-wt-");
    // A base behind HEAD, so a worktree's start is told from HEAD.
    git(dir, "branch", "base");
    commitFiles(dir, "ahead of base", { "b.txt": "b\n" });
    worktrees = tempDir("tet-repository-wts-");
    // "second" stands for one TET made, the others for ones made elsewhere.
    repository = await open(dir, undefined, (worktreePath) => (path.basename(worktreePath) === "second" ? "k2" : undefined));
  });

  it("makes a new branch at its base, untracked, recorded, linked relatively", async () => {
    assert.deepEqual(await repository.addWorktree(at("fresh"), "fresh", { name: "base" }), { ok: true });
    assert.equal(git(at("fresh"), "branch", "--show-current"), "fresh");
    assert.equal(git(at("fresh"), "rev-parse", "HEAD"), git(dir, "rev-parse", "base"));
    assert.equal(git(dir, "config", "branch.fresh.base"), "base");
    assert.equal(spawnSync("git", ["config", "branch.fresh.merge"], { cwd: dir }).status, 1, "no upstream");
    assert.match(fs.readFileSync(path.join(at("fresh"), ".git"), "utf8"), /^gitdir: \.\./);
    assert.equal(readRepositoryPath(at("fresh")), real(dir));
    assert.equal(readRepositoryPath(dir), undefined, "the repository has none");
  });

  it("never takes a branch that exists", async () => {
    const refused = await repository.addWorktree(at("taken"), "fresh", { name: "main" });
    assert.equal(refused.ok, false);
    assert.ok(!fs.existsSync(at("taken")));
  });

  it("lists the worktrees off the disk, main first, with their branches, bases and TET's keys", async () => {
    assert.deepEqual(await repository.addWorktree(at("second"), "second", { name: "main" }), { ok: true });
    // One made outside TET has no base.
    git(dir, "worktree", "add", "-q", "-b", "third", at("third"));
    const { worktrees: listed } = await repository.refresh();
    assert.deepEqual(listed[0], { path: real(dir), branch: "main", base: undefined, key: undefined, isRepository: true, current: true });
    assert.deepEqual(listed.slice(1), [
      { path: real(at("fresh")), branch: "fresh", base: "base", key: undefined, isRepository: false, current: false },
      { path: real(at("second")), branch: "second", base: "main", key: "k2", isRepository: false, current: false },
      { path: real(at("third")), branch: "third", base: undefined, key: undefined, isRepository: false, current: false },
    ]);
    git(dir, "worktree", "remove", at("third"));
    git(at("fresh"), "switch", "-q", "--detach");
    assert.equal((await repository.refresh()).worktrees[1]?.branch, undefined, "a detached one has none");
    git(at("fresh"), "switch", "-q", "fresh");
  });

  it("gives the repository's row the base of a branch TET made there", async () => {
    assert.deepEqual(await repository.createBranch("topic", { name: "main" }), { ok: true });
    assert.equal(repository.getState().worktrees[0]?.base, "main", "where its pull or merge request goes");
    git(dir, "switch", "-q", "main");
    git(dir, "branch", "-q", "-D", "topic");
    await repository.refresh();
  });

  it("is the current one when read in a linked worktree", async () => {
    const linked = await open(at("second"));
    const current = linked.getState().worktrees.filter((worktree) => worktree.current);
    assert.deepEqual(
      current.map((worktree) => worktree.branch),
      ["second"],
    );
    assert.equal(linked.getState().worktrees[0]?.path, real(dir), "main still first");
    await linked.dispose();
  });

  it("removes a worktree with changes only when forced", async () => {
    fs.writeFileSync(path.join(at("second"), "new.txt"), "new\n");
    const refused = await repository.removeWorktree(at("second"), false);
    assert.equal(refused.ok, false);
    assert.ok(fs.existsSync(at("second")));
    assert.deepEqual(await repository.removeWorktree(at("second"), true), { ok: true });
    assert.ok(!fs.existsSync(at("second")));
    assert.ok(!repository.getState().worktrees.some((worktree) => worktree.branch === "second"));
  });

  // A worktree's rename: its folder stays (worktree-questions.ts).
  it("renames a branch checked out in a worktree, which follows it with its base", async () => {
    assert.deepEqual(await repository.renameBranch("fresh", "renamed"), { ok: true });
    assert.equal(git(at("fresh"), "branch", "--show-current"), "renamed");
    assert.equal(git(dir, "config", "branch.renamed.base"), "base");
  });

  it("forgets a worktree whose folder is gone", async () => {
    fs.rmSync(at("fresh"), { recursive: true, force: true });
    assert.deepEqual(await repository.pruneWorktrees(), { ok: true });
    assert.deepEqual(
      repository.getState().worktrees.map((worktree) => worktree.branch),
      ["main"],
    );
  });
});

describe("where a worktree starts without a remote HEAD", () => {
  it("is the repository's branch when no default branch is known", async () => {
    // No remote, and a branch other than init.defaultBranch's ("main" while unset): as `git init`
    // with an older git or another default leaves it.
    const dir = tempDir("tet-repository-trunk-");
    git(dir, "init", "-q", "--initial-branch=trunk");
    git(dir, "commit", "-q", "--allow-empty", "-m", "base");
    const repository = await open(dir);
    assert.equal(repository.getState().defaultBranch, undefined);
    assert.deepEqual(worktreeBase(repository.getState()), { name: "trunk" });
  });
});

describe("an editor tab's file", () => {
  it("reads and saves a file inside, and neither through a link out of the repository", async () => {
    const dir = initRepository("tet-repository-editor-");
    const outside = tempDir("tet-repository-outside-");
    fs.writeFileSync(path.join(outside, "secret.txt"), "host\n");
    // A junction on win32, where a file symlink needs developer mode; ignored elsewhere.
    fs.symlinkSync(outside, path.join(dir, "leak"), "junction");
    const repository = await open(dir);

    const inside = await repository.readFile("a.txt");
    assert.equal(inside.content, "committed\n");
    assert.equal((await repository.writeFile("a.txt", "saved\n", inside.mtimeMs)).ok, true);
    assert.equal(fs.readFileSync(path.join(dir, "a.txt"), "utf8"), "saved\n");

    const leaked = await repository.readFile("leak/secret.txt");
    assert.match(leaked.error ?? "", /leads outside/);
    assert.equal(leaked.content, "");
    const mtimeMs = fs.statSync(path.join(outside, "secret.txt")).mtimeMs;
    const written = await repository.writeFile("leak/secret.txt", "overwritten\n", mtimeMs);
    assert.equal(written.ok, false);
    assert.equal(fs.readFileSync(path.join(outside, "secret.txt"), "utf8"), "host\n");
  });
});

describe("an editor tab's file deleted on disk", () => {
  it("is saved again only once expected missing, never over one that came back", async () => {
    const dir = initRepository("tet-repository-deleted-");
    const file = path.join(dir, "a.txt");
    const repository = await open(dir);
    const { mtimeMs } = await repository.readFile("a.txt");
    fs.rmSync(file);
    const refused = await repository.writeFile("a.txt", "edited\n", mtimeMs);
    assert.ok(!refused.ok);
    assert.equal(refused.diskMtimeMs, MISSING_MTIME_MS);
    assert.equal(fs.existsSync(file), false, "nothing is made unasked");
    assert.equal((await repository.writeFile("a.txt", "edited\n", MISSING_MTIME_MS)).ok, true);
    assert.equal(fs.readFileSync(file, "utf8"), "edited\n");
    const back = await repository.writeFile("a.txt", "again\n", MISSING_MTIME_MS);
    assert.ok(!back.ok);
    assert.equal(back.diskMtimeMs, fs.statSync(file).mtimeMs);
    assert.equal(fs.readFileSync(file, "utf8"), "edited\n");
  });
});

describe("an editor tab's file that is not there", () => {
  it("is not found where git knows nothing of it, and deleted where git does", async () => {
    const dir = initRepository("tet-repository-not-found-");
    const repository = await open(dir);
    const unknown = await repository.readFile("never.txt");
    assert.equal(unknown.notFound, true);
    assert.ok(unknown.error);
    fs.rmSync(path.join(dir, "a.txt"));
    await repository.refresh();
    const deleted = await repository.readFile("a.txt");
    assert.deepEqual([deleted.deleted, deleted.notFound], [true, undefined]);
  });
});

describe("the Explorer's search, VS Code's search in files", () => {
  let dir: string;
  let repository: Repository;

  /** A search with every toggle off but those `query` sets, in this describe's repository unless `on`. */
  const search = (query: Partial<FileSearchQuery>, on = repository): Promise<FileSearchResult> =>
    on.searchFiles({
      text: "",
      matchCase: false,
      wholeWord: false,
      regex: false,
      ...query,
    });
  /** Files and their matches as `path:line:column`, which is what the row opens. */
  const found = (result: FileSearchResult): string[] =>
    result.files.flatMap((file) => file.matches.map((match) => `${file.path}:${match.line}:${match.column}`));

  before(async () => {
    dir = initRepository("tet-repository-search-");
    fs.mkdirSync(path.join(dir, "src"));
    fs.writeFileSync(path.join(dir, "src", "a.ts"), "const needle = 1;\n  needle();\n");
    fs.writeFileSync(path.join(dir, "src", "b.txt"), "NEEDLE haystack\nneedless\n");
    // Ignored and binary: the tree lists both, the search reads neither.
    fs.writeFileSync(path.join(dir, ".gitignore"), "out/\n");
    fs.mkdirSync(path.join(dir, "out"));
    fs.writeFileSync(path.join(dir, "out", "built.js"), "needle\n");
    fs.writeFileSync(path.join(dir, "src", "bin.dat"), Buffer.from([0x6e, 0x00, 0x65]));
    repository = await open(dir);
  });

  it("finds every match in the listed files, and hands the row the line without its indent", async () => {
    const result = await search({ text: "needle" });
    assert.deepEqual(found(result), ["src/a.ts:1:7", "src/a.ts:2:3", "src/b.txt:1:1", "src/b.txt:2:1"]);
    assert.equal(result.truncated, false);
    assert.deepEqual(result.files[0].matches[1], { line: 2, column: 3, length: 6, text: "needle();", textColumn: 0 });
  });

  it("reads no file through a link, which may lead out of the repository", async (t) => {
    const linked = initRepository("tet-repository-search-link-");
    const outside = tempDir("tet-repository-search-outside-");
    fs.writeFileSync(path.join(outside, "secret.txt"), "needle outside\n");
    try {
      fs.symlinkSync(path.join(outside, "secret.txt"), path.join(linked, "leak.txt"), "file");
    } catch {
      t.skip("this account may not make a file symlink");
      return;
    }
    assert.deepEqual(found(await search({ text: "needle outside" }, await open(linked))), []);
  });

  it("keeps the indent in the row where the match reaches into it", async () => {
    const result = await search({ text: "^\\s+needle", regex: true });
    assert.deepEqual(result.files[0].matches, [{ line: 2, column: 1, length: 8, text: "  needle();", textColumn: 0 }]);
  });

  it("reads neither what git ignores nor a binary file, both of which the tree lists", async () => {
    assert.deepEqual(
      found(await search({ text: "needle" })).filter((match) => match.startsWith("out/")),
      [],
    );
    assert.deepEqual(
      found(await search({ text: "n" })).filter((match) => match.startsWith("src/bin")),
      [],
    );
    const listing = await repository.listExplorer({ excludeGitIgnore: false, compactFolders: true, sortOrder: "default" });
    assert.deepEqual(listing.files.includes("out/built.js") && listing.files.includes("src/bin.dat"), true);
  });

  it("takes the case, whole-word and regex toggles, and reports a regex that will not parse", async () => {
    assert.deepEqual(found(await search({ text: "needle", matchCase: true })), ["src/a.ts:1:7", "src/a.ts:2:3", "src/b.txt:2:1"]);
    assert.deepEqual(found(await search({ text: "needle", wholeWord: true })), ["src/a.ts:1:7", "src/a.ts:2:3", "src/b.txt:1:1"]);
    assert.deepEqual(found(await search({ text: "n..dle\\(", regex: true })), ["src/a.ts:2:3"]);
    const broken = await search({ text: "(", regex: true });
    assert.deepEqual(broken.files, []);
    assert.equal(typeof broken.error, "string");
  });

  it("stops at the match cap without listing a file it then has no match for", async () => {
    // Three files read at once, each more than half the cap: the two that land after it is reached
    // are cut, and a file cut to nothing is no result.
    const capped = tempDir("tet-repository-capped-");
    git(capped, "init", "-q", "--initial-branch=main");
    for (const name of ["a.txt", "b.txt", "c.txt"]) {
      fs.writeFileSync(path.join(capped, name), "needle\n".repeat(1500));
    }
    const result = await search({ text: "needle" }, await open(capped));
    assert.equal(result.truncated, true);
    assert.equal(
      result.files.reduce((count, file) => count + file.matches.length, 0),
      2000,
    );
    assert.deepEqual(
      result.files.filter((file) => file.matches.length === 0),
      [],
    );
  });
});

describe("a remote over http that wants a login", () => {
  const login = { username: "saka", password: "right" };
  before(() => fakeSafeStorage());

  /** A repository whose origin is served over http, opened with its own login store. git runs
   *  against the remote only asynchronously here: a sync spawn would stop the server answering it. */
  async function openWithHttpRemote(): Promise<{
    dir: string;
    bare: string;
    repository: Repository;
    logins: GitLoginStore;
    remote: HttpRemote;
  }> {
    const bare = initBare("tet-http-remote-");
    const remote = await serveOverHttp(bare, login);
    const dir = initRepository("tet-http-work-");
    git(dir, "remote", "add", "origin", remote.url);
    const logins = new GitLoginStore(tempDir("tet-logins-"));
    const repository = await open(dir, logins);
    return { dir, bare, repository, logins, remote };
  }

  it("asks where git has no login, keeps the one that worked, and uses it from then on", async () => {
    const { dir, repository, logins, remote } = await openWithHttpRemote();
    try {
      const asked = await repository.push();
      assert.equal(asked.ok, false);
      assert.equal(asked.loginUrl, remote.url);

      const refused = await repository.push({ username: "saka", password: "wrong" });
      assert.equal(loginUrlOf(refused), remote.url, "a wrong login is asked for again");
      assert.equal(await logins.get(remote.url), undefined, "and not kept");

      assert.deepEqual(await repository.push(login), { ok: true });
      assert.deepEqual(await logins.get(remote.url), login, "no credential helper: TET keeps it");
      assert.equal(git(dir, "rev-parse", "origin/main"), git(dir, "rev-parse", "main"));

      commitFiles(dir, "b", { "b.txt": "b\n" });
      await repository.refresh();
      assert.deepEqual(await repository.push(), { ok: true }, "the kept login, unasked");
      assert.deepEqual(await repository.fetch(), { ok: true });
      assert.deepEqual(await repository.pull(), { ok: true });
    } finally {
      remote.close();
    }
  });

  it("forgets a kept login the host refuses, and asks again", async () => {
    const { repository, logins, remote } = await openWithHttpRemote();
    try {
      await logins.set(remote.url, login);
      assert.deepEqual(await repository.push(), { ok: true });
      remote.login.password = "rotated";
      const asked = await repository.fetch();
      assert.equal(loginUrlOf(asked), remote.url);
      assert.equal(await logins.get(remote.url), undefined);
      assert.deepEqual(await repository.fetch({ username: "saka", password: "rotated" }), { ok: true });
      assert.equal((await logins.get(remote.url))?.password, "rotated");
    } finally {
      remote.close();
      remote.login.password = login.password;
    }
  });

  it("leaves a login to the credential helper where there is one", async () => {
    const { dir, repository, logins, remote } = await openWithHttpRemote();
    const helperFile = path.join(tempDir("tet-helper-"), "credentials");
    git(dir, "config", "credential.helper", `store --file=${helperFile.replace(/\\/g, "/")}`);
    try {
      assert.equal(loginUrlOf(await repository.push()), remote.url);
      assert.deepEqual(await repository.push(login), { ok: true });
      assert.equal(await logins.get(remote.url), undefined, "TET keeps nothing");
      assert.match(fs.readFileSync(helperFile, "utf8"), /saka:right@127\.0\.0\.1/, "git stored it in the helper");
      assert.deepEqual(await repository.fetch(), { ok: true }, "the helper answers from then on");

      remote.login.password = "rotated";
      assert.equal(loginUrlOf(await repository.fetch()), remote.url);
      assert.doesNotMatch(fs.readFileSync(helperFile, "utf8"), /saka:right/, "git erased the refused one from the helper");
    } finally {
      remote.close();
      remote.login.password = login.password;
    }
  });

  it("tries only the remote half again after a delete that wanted a login", async () => {
    const { dir, bare, repository, logins, remote } = await openWithHttpRemote();
    try {
      await logins.set(remote.url, login);
      git(dir, "tag", "-a", "-m", "v", "v1");
      assert.deepEqual(await repository.createBranch("gone", { name: "main" }), { ok: true });
      assert.deepEqual(await repository.push(), { ok: true }, "publishes gone, tracking it");
      assert.deepEqual(await repository.checkout({ name: "main" }), { ok: true });
      assert.deepEqual(await repository.pushTag("v1"), { ok: true });
      logins.delete(remote.url, login.username);

      const branch = await repository.deleteBranch("gone", true);
      assert.equal(loginUrlOf(branch), remote.url, "the local branch went, its upstream wants a login");
      assert.deepEqual(await repository.deleteRemoteBranch("origin", "gone", login), { ok: true });
      assert.deepEqual(await logins.get(remote.url), login, "kept again once it worked");
      logins.delete(remote.url, login.username);
      const tag = await repository.deleteTag("v1", true);
      assert.equal(loginUrlOf(tag), remote.url);
      assert.deepEqual(await repository.deleteRemoteTag("v1", login), { ok: true });
      assert.doesNotMatch(git(bare, "for-each-ref"), /refs\/heads\/gone|refs\/tags\/v1/);
    } finally {
      remote.close();
    }
  });

  it("clones with a login, as the add-repository dialog does", async () => {
    const bare = initBare("tet-http-clone-remote-");
    const seed = initRepository("tet-http-seed-");
    git(seed, "push", "-q", bare, "main");
    const remote = await serveOverHttp(bare, login);
    const logins = new GitLoginStore(tempDir("tet-logins-"));
    const target = path.join(tempDir("tet-http-clone-"), "app");
    const clone = (typed?: typeof login) =>
      logins.run(os.homedir(), remote.url, typed, (networkLogin) => git_.clone(remote.url, target, networkLogin));
    try {
      assert.equal(loginUrlOf(await clone()), remote.url);
      assert.deepEqual(await clone(login), { ok: true });
      assert.equal(fs.readFileSync(path.join(target, "a.txt"), "utf8"), "committed\n");
      assert.deepEqual(await logins.get(remote.url), login);
    } finally {
      remote.close();
    }
  });
});

describe("the git logins kept in TET", () => {
  const tempRoot = (): string => tempDir("tet-git-logins-");

  it("keep one login per origin, never in the clear", async () => {
    fakeSafeStorage(true);
    const root = tempRoot();
    const store = new GitLoginStore(root);
    await store.set("https://git.example.com/team/app.git", { username: "old", password: "one" });
    await store.set("https://git.example.com:443/other.git", { username: "saka", password: "two" });
    assert.deepEqual(await store.get("https://git.example.com/elsewhere.git"), { username: "saka", password: "two" });
    assert.equal(await store.get("https://git.example.com:8443/team/app.git"), undefined, "another port is another origin");
    assert.doesNotMatch(fs.readFileSync(path.join(root, "git-logins.json"), "utf8"), /"two"/);
    assert.deepEqual(await new GitLoginStore(root).get("https://git.example.com/"), { username: "saka", password: "two" });
    assert.deepEqual(await store.get("https://old@git.example.com/team/app.git"), { username: "old", password: "one" }, "the url's user");
    assert.equal(await store.get("https://nobody@git.example.com/"), undefined, "no login of another user for it");
    store.delete("https://git.example.com/team/app.git", "saka");
    assert.deepEqual(await store.get("https://git.example.com/team/app.git"), { username: "old", password: "one" });
    store.delete("https://git.example.com/team/app.git", "old");
    assert.equal(await store.get("https://git.example.com/team/app.git"), undefined);
  });

  it("keep nothing for an ssh remote, or where the OS offers no encryption", async () => {
    fakeSafeStorage(true);
    const store = new GitLoginStore(tempRoot());
    await store.set("git@git.example.com:team/app.git", { username: "saka", password: "x" });
    assert.equal(await store.get("git@git.example.com:team/app.git"), undefined);
    fakeSafeStorage(false);
    await store.set("https://git.example.com/app.git", { username: "saka", password: "x" });
    assert.equal(await store.get("https://git.example.com/app.git"), undefined);
  });

  it("offer a kept login, and forget it once the host refuses it", async () => {
    fakeSafeStorage(true);
    const store = new GitLoginStore(tempRoot());
    await store.set("https://git.example.com/app.git", { username: "saka", password: "revoked" });
    let offered: string | undefined;
    const refusing = async (login?: GitLogin) => {
      offered = login && `${login.username}:${login.password}`;
      return { ok: false as const, error: "Authentication failed", authRequired: true };
    };
    const result = await store.run("/nowhere", "https://saka@git.example.com/app.git", undefined, refusing);
    assert.equal(offered, "saka:revoked");
    assert.equal(loginUrlOf(result), "https://saka@git.example.com/app.git");
    assert.equal(await store.get("https://git.example.com/app.git"), undefined);

    // A url with a password of its own: git uses that one, so nothing is offered or asked.
    await store.set("https://git.example.com/app.git", { username: "saka", password: "kept" });
    offered = "untouched";
    const withPassword = await store.run("/nowhere", "https://saka:wrong@git.example.com/app.git", undefined, refusing);
    assert.equal(offered, undefined);
    assert.equal(loginUrlOf(withPassword), undefined);
    assert.equal((await store.get("https://git.example.com/app.git"))?.password, "kept");
  });

  it("pass an ssh remote's command through untouched", async () => {
    const store = new GitLoginStore(tempRoot());
    const result = await store.run("/nowhere", "git@git.example.com:app.git", undefined, async (login) => ({
      ok: false as const,
      error: login === undefined ? "Permission denied" : "a login was offered",
      authRequired: true,
    }));
    assert.deepEqual(result, { ok: false, error: "Permission denied", authRequired: true }, "no login offered, and none asked for");
  });
});

describe("tags, as GitHub Desktop offers them", () => {
  let dir: string;
  let repository: Repository;

  before(async () => {
    dir = initRepository("tet-repository-tags-");
    commitFiles(dir, "second", { "b.txt": "b\n" });
    repository = await open(dir);
  });

  it("creates an annotated tag at a commit, and refuses one that exists", async () => {
    git(dir, "branch", "older", "HEAD~1");
    await repository.refresh();
    assert.deepEqual(await repository.createTag("v1", { name: "older" }, "first release"), { ok: true });
    assert.equal(git(dir, "cat-file", "-t", "v1"), "tag");
    assert.equal(git(dir, "rev-parse", "v1^{commit}"), git(dir, "rev-parse", "HEAD~1"));
    assert.deepEqual((await repository.refresh()).tags, ["v1"]);
    assert.equal((await repository.createTag("v1", { name: "main" }, "again")).ok, false);
  });

  it("checks a tag out, detached at its commit", async () => {
    assert.deepEqual(await repository.checkoutTag("v1"), { ok: true });
    assert.equal(git(dir, "rev-parse", "HEAD"), git(dir, "rev-parse", "v1^{commit}"));
    assert.equal(git(dir, "branch", "--show-current"), "");
    git(dir, "switch", "-q", "main");
  });

  it("has no remote to push a tag to, nor to delete one from, and says so", async () => {
    const pushed = await repository.pushTag("v1");
    assert.equal(pushed.ok, false);
    assert.match(pushed.error ?? "", /no remote to push the tag to/);
    git(dir, "tag", "local-only");
    await repository.refresh();
    const deleted = await repository.deleteTag("local-only", true);
    assert.equal(deleted.ok, false);
    assert.match(deleted.error ?? "", /no remote to delete the tag from/);
  });

  it("deletes a tag that is only local", async () => {
    git(dir, "tag", "scratch");
    await repository.refresh();
    assert.deepEqual(await repository.deleteTag("scratch", false), { ok: true });
    assert.equal(git(dir, "tag", "--list", "scratch"), "");
  });
});

describe("a stash of all changes", () => {
  let dir: string;
  let repository: Repository;

  before(async () => {
    dir = initRepository("tet-repository-stash-");
    repository = await open(dir);
  });

  const dirty = (): void => {
    fs.writeFileSync(path.join(dir, "a.txt"), "edited\n");
    fs.writeFileSync(path.join(dir, "new.txt"), "untracked\n");
  };

  it("takes the untracked files along, and leaves a clean tree", async () => {
    dirty();
    await repository.refresh();
    assert.deepEqual(await repository.stashPush("wip"), { ok: true });
    const state = await repository.refresh();
    assert.deepEqual(state.changes, []);
    assert.equal(state.stashes.length, 1);
    assert.match(state.stashes[0].message, /wip/);
    assert.equal(fs.existsSync(path.join(dir, "new.txt")), false);
  });

  it("applies it and keeps it, then pops it, each by the stash's commit", async () => {
    const [{ sha }] = repository.getState().stashes;
    assert.deepEqual(await repository.stash("apply", sha), { ok: true });
    assert.equal(fs.readFileSync(path.join(dir, "a.txt"), "utf8"), "edited\n");
    assert.equal((await repository.refresh()).stashes.length, 1, "apply keeps it");

    git(dir, "reset", "-q", "--hard");
    git(dir, "clean", "-fdq");
    // A stash made meanwhile renumbers the refs, never moves the commit.
    fs.writeFileSync(path.join(dir, "a.txt"), "newer\n");
    git(dir, "stash", "push", "-q", "-m", "newer");
    await repository.refresh();
    assert.deepEqual(await repository.stash("pop", sha), { ok: true });
    const state = await repository.refresh();
    assert.equal(state.stashes.length, 1, "only the one popped is gone");
    assert.match(state.stashes[0].message, /newer/);
    assert.equal(fs.readFileSync(path.join(dir, "a.txt"), "utf8"), "edited\n");
    git(dir, "reset", "-q", "--hard");
    git(dir, "clean", "-fdq");
  });

  it("drops one without touching the working tree", async () => {
    const [{ sha }] = (await repository.refresh()).stashes;
    assert.deepEqual(await repository.stash("drop", sha), { ok: true });
    const state = await repository.refresh();
    assert.deepEqual([state.stashes.length, state.changes.length], [0, 0]);
  });
});

describe("a commit of the checked changes", () => {
  let dir: string;
  let repository: Repository;

  before(async () => {
    dir = initRepository("tet-repository-commit-", {
      "old.txt": "content that is long enough to be recognized as a rename\n",
      "keep.txt": "keep\n",
    });
    repository = await open(dir);
  });

  it("takes a rename whole, its old path with the new one, and leaves the unchecked changes", async () => {
    git(dir, "mv", "old.txt", "new.txt");
    fs.writeFileSync(path.join(dir, "keep.txt"), "edited\n");
    fs.writeFileSync(path.join(dir, "fresh.txt"), "untracked\n");
    await repository.refresh();
    assert.deepEqual(repository.pathspec(["new.txt"]), ["new.txt", "old.txt"]);
    assert.deepEqual(await repository.commitPaths("rename", ["new.txt", "fresh.txt"]), { ok: true });
    assert.match(git(dir, "show", "--name-status", "--format=", "-M", "HEAD"), /R\d*\s+old\.txt\s+new\.txt/);
    assert.match(git(dir, "show", "--name-status", "--format=", "HEAD"), /A\s+fresh\.txt/);
    assert.deepEqual(
      (await repository.refresh()).changes.map((change) => change.path),
      ["keep.txt"],
    );
  });

  it("commits everything, untracked files included", async () => {
    fs.writeFileSync(path.join(dir, "another.txt"), "x\n");
    await repository.refresh();
    assert.deepEqual(await repository.commitAll("all"), { ok: true });
    assert.deepEqual((await repository.refresh()).changes, []);
    const committed = git(dir, "show", "--name-only", "--format=", "HEAD");
    assert.match(committed, /another\.txt/);
    assert.match(committed, /keep\.txt/);
  });
});

describe("what git is told to ignore", () => {
  it("writes a file's own line, or its extension's, into .gitignore", async () => {
    const dir = initRepository("tet-repository-ignore-");
    const repository = await open(dir);
    assert.deepEqual(await repository.ignore("debug.log", "file"), { ok: true });
    assert.deepEqual(await repository.ignore("sub/trace.tmp", "extension"), { ok: true });
    const lines = fs.readFileSync(path.join(dir, ".gitignore"), "utf8").split(/\r?\n/);
    assert.ok(lines.includes("debug.log"), lines.join("|"));
    assert.ok(
      lines.some((line) => line.includes("*.tmp")),
      lines.join("|"),
    );
  });
});

describe("a remote's url", () => {
  it("is changed in the config and read again by the refresh after", async () => {
    const dir = initRepository("tet-repository-url-");
    const [first, second] = [initBare("tet-repository-url-a-"), initBare("tet-repository-url-b-")];
    git(dir, "remote", "add", "origin", first);
    const repository = await open(dir);
    assert.equal(repository.getState().remotes[0].url, first);
    assert.deepEqual(await repository.setRemoteUrl("origin", second), { ok: true });
    assert.equal((await repository.refresh()).remotes[0].url, second);
  });
});

describe("the Graph's commits and their files", () => {
  let dir: string;
  let repository: Repository;
  let first: string;
  let second: string;

  before(async () => {
    dir = initRepository("tet-repository-graph-", { "a.txt": "one\n" });
    first = git(dir, "rev-parse", "HEAD");
    commitFiles(dir, "second", { "a.txt": "two\n", "b.txt": "b\n" });
    second = git(dir, "rev-parse", "HEAD");
    repository = await open(dir);
  });

  it("lists the commits newest first with their parents, and clamps a nonsense limit", async () => {
    const commits = await repository.log(10);
    assert.deepEqual(
      commits.map((commit) => commit.sha),
      [second, first],
    );
    assert.deepEqual(commits[0].parents, [first]);
    assert.deepEqual(commits[1].parents, []);
    assert.equal((await repository.log(Number.NaN)).length, 1, "a limit that is no number is one commit");
    assert.deepEqual(
      (await repository.log(10, { text: "second", field: "message" })).map((commit) => commit.sha),
      [second],
    );
    assert.deepEqual(
      (await repository.log(10, undefined, 1)).map((commit) => commit.sha),
      [first],
      "skip leaves out the newest",
    );
    assert.deepEqual(await repository.log(10, undefined, 2), [], "skipping past the end is empty");
  });

  it("lists what a commit changed against its first parent, and answers nothing for what is no commit id", async () => {
    const files = await repository.commitFiles(second, first);
    assert.deepEqual(files.map((file) => `${file.status}:${file.path}`).sort(), ["added:b.txt", "modified:a.txt"]);
    assert.deepEqual(await repository.commitFiles("not-a-sha", first), []);
    assert.deepEqual(await repository.commitFiles(second, "--option"), []);
  });

  it("reads both sides of a commit's file, a missing one as missing", async () => {
    const changed = await repository.readCommitFile(second, first, "a.txt", undefined);
    assert.deepEqual([changed.original.content, changed.modified.content], ["one\n", "two\n"]);
    const added = await repository.readCommitFile(second, first, "b.txt", undefined);
    assert.equal(added.original.missing, true);
    assert.equal(added.modified.content, "b\n");
    const root = await repository.readCommitFile(first, undefined, "a.txt", undefined);
    assert.equal(root.original.missing, true);
    const invalid = await repository.readCommitFile("nope", first, "a.txt", undefined);
    assert.deepEqual([invalid.original.missing, invalid.modified.missing], [true, true]);
  });
});

describe("the Explorer's own edits", () => {
  let dir: string;
  let repository: Repository;

  before(async () => {
    dir = initRepository("tet-repository-edits-");
    repository = await open(dir);
  });

  it("creates a file with its folders, and a folder, never over what is there", async () => {
    assert.deepEqual(await repository.createFile("src/deep/new.txt"), { ok: true });
    assert.equal(fs.readFileSync(path.join(dir, "src", "deep", "new.txt"), "utf8"), "");
    const again = await repository.createFile("src/deep/new.txt");
    assert.equal(again.ok, false);
    assert.match(again.error ?? "", /already exists/);
    assert.deepEqual(await repository.createFolder("empty/inner"), { ok: true });
    assert.ok(fs.statSync(path.join(dir, "empty", "inner")).isDirectory());
    assert.equal((await repository.createFolder("a.txt")).ok, false);
  });

  it("refuses a path that leads out of the repository, whatever it is asked to do", async () => {
    const outside = "../escaped.txt";
    for (const result of [
      await repository.createFile(outside),
      await repository.createFolder(outside),
      await repository.deletePath(outside),
      await repository.renamePath(outside, "x.txt"),
      await repository.renamePath("a.txt", outside),
    ]) {
      assert.deepEqual(result, { ok: false, error: "Path is outside the repository" });
    }
    assert.equal(fs.existsSync(path.join(dir, "..", "escaped.txt")), false);
  });

  it("renames and moves, creating the folders the target needs, but not into itself", async () => {
    fs.mkdirSync(path.join(dir, "folder"));
    fs.writeFileSync(path.join(dir, "folder", "f.txt"), "f\n");
    assert.deepEqual(await repository.renamePath("folder", "moved/to/here"), { ok: true });
    assert.equal(fs.readFileSync(path.join(dir, "moved", "to", "here", "f.txt"), "utf8"), "f\n");
    const into = await repository.renamePath("moved", "moved/inner");
    assert.equal(into.ok, false);
    assert.match(into.error ?? "", /into itself/);
    const taken = await repository.renamePath("moved", "a.txt");
    assert.match(errorOf(taken) ?? "", /already exists/);
  });

  it("deletes through the trash, so an edit can be had back", async () => {
    fs.writeFileSync(path.join(dir, "gone.txt"), "precious\n");
    const trashed = (): string[] => fs.readdirSync(trash).sort((a, b) => parseInt(a) - parseInt(b));
    const before = trashed().length;
    assert.deepEqual(await repository.deletePath("gone.txt"), { ok: true });
    assert.equal(fs.existsSync(path.join(dir, "gone.txt")), false);
    // Earlier tests may have trashed folders, which trashContents would not read as text.
    const added = trashed().slice(before);
    assert.equal(added.length, 1);
    assert.equal(fs.readFileSync(path.join(trash, added[0]), "utf8"), "precious\n");
  });
});

describe("the watcher under a folder git ignores", () => {
  it("reports nothing for a build's writes, but what is tracked or new elsewhere as before", async () => {
    const dir = initRepository("tet-repository-ignored-");
    fs.writeFileSync(path.join(dir, ".gitignore"), "out/\n");
    fs.mkdirSync(path.join(dir, "out"));
    fs.writeFileSync(path.join(dir, "out", "first.js"), "1\n");
    let states = 0;
    let listings = 0;
    const repository = new Repository(
      { ref: { projectId: path.basename(dir) }, path: dir, name: () => path.basename(dir) },
      () => undefined,
      new GitLoginStore(tempDir("tet-logins-")),
      {
        onState: () => states++,
        onNotice: () => undefined,
        onCommandsChanged: () => undefined,
        onFilesChanged: () => listings++,
        onFileChanged: () => undefined,
        onMissing: () => undefined,
      },
    );
    opened.push(repository);
    await repository.start();
    // The ignore list is read once the watcher stands.
    await sleep(500);
    const baseline = { states, listings };
    fs.writeFileSync(path.join(dir, "out", "second.js"), "2\n");
    fs.mkdirSync(path.join(dir, "out", "nested"));
    fs.writeFileSync(path.join(dir, "out", "nested", "third.js"), "3\n");
    await sleep(3000);
    assert.deepEqual({ states, listings }, baseline);
    fs.writeFileSync(path.join(dir, "new.txt"), "new\n");
    await eventually("a new file elsewhere is listed", () => listings > baseline.listings, 5000);
    await eventually("and shows in the state", () => states > baseline.states, 5000);
  });
});

describe("a watcher that failed", () => {
  /** The watcher on the repository's folder; undefined while it is down. */
  const watching = (repository: Repository): fs.FSWatcher | undefined =>
    Reflect.get(Reflect.get(repository, "watcher") as object, "watcher") as fs.FSWatcher | undefined;

  /** Fails it as the OS does, with an error event. */
  const failWatcher = (repository: Repository): void => {
    watching(repository)?.emit("error", new Error("the watcher failed (test)"));
    assert.equal(watching(repository), undefined);
  };

  it("is put back, catching up on what changed meanwhile and reporting what changes after", async () => {
    const dir = initRepository("tet-repository-rewatched-");
    let listings = 0;
    let missing = 0;
    const repository = new Repository(
      { ref: { projectId: path.basename(dir) }, path: dir, name: () => path.basename(dir) },
      () => undefined,
      new GitLoginStore(tempDir("tet-logins-")),
      {
        onState: () => undefined,
        onNotice: () => undefined,
        onCommandsChanged: () => undefined,
        onFilesChanged: () => listings++,
        onFileChanged: () => undefined,
        onMissing: () => missing++,
      },
    );
    opened.push(repository);
    await repository.start();
    const lists = (name: string): boolean => repository.getState().changes.some((change) => change.path === name);

    failWatcher(repository);
    fs.writeFileSync(path.join(dir, "unwatched.txt"), "1\n");
    await eventually("it stands again", () => watching(repository) !== undefined, 5000);
    await eventually("what changed unwatched is in the state", () => lists("unwatched.txt"), 5000);
    await eventually("and the Explorer is told", () => listings > 0, 5000);

    const before = listings;
    fs.writeFileSync(path.join(dir, "watched.txt"), "2\n");
    await eventually("a change after is in the state", () => lists("watched.txt"), 5000);
    await eventually("and told to the Explorer", () => listings > before, 5000);
    assert.equal(missing, 0, "the folder is there");
  });

  it("stays down once the repository closed", async () => {
    const repository = await open(initRepository("tet-repository-rewatch-closed-"));
    failWatcher(repository);
    await repository.dispose();
    // Past the first retry's delay.
    await sleep(1500);
    assert.equal(watching(repository), undefined);
  });
});
