import * as assert from "node:assert/strict";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { before, describe, it } from "node:test";
import { strToU8, zipSync } from "fflate";
import {
  abortOperation,
  checkout,
  commitAll,
  commitPaths,
  conflictMarkers,
  createBranch,
  createTag,
  deleteRemoteBranch,
  discard,
  fastForwardBranches,
  fetch,
  hasCredentialHelper,
  ignorePath,
  init,
  isRepository,
  listIgnored,
  merge,
  pull,
  push,
  readBlobAt,
  readCommitContext,
  readCommitFiles,
  readRangeContext,
  readHeadPaths,
  readLog,
  readState,
  rebaseRewritesPushed,
  renameBranch,
  resolveRoot,
  stash,
  stashPush,
  unresolvedConflicts,
  updateRemoteHead,
  version,
  worktreeAdd,
} from "../../src/main/git/git";
import { ensureAskpass } from "../../src/main/git/askpass";
import { MAX_EDIT_BYTES } from "../../src/main/git/explorer-read";
import { worktreesSupported } from "../../src/shared/types/git";
import { commitFiles, git, initBare, initRepository, isolateGitConfig, tempDir } from "../helpers";

/**
 * git.ts against the real git, in a repository built up step by step. It imports nothing from
 * electron, so it runs in this process.
 */

isolateGitConfig("tet-git-noglobal");

let cwd: string;

const run = (...args: string[]): string => git(cwd, ...args);

const write = (name: string, content: string): void => fs.writeFileSync(path.join(cwd, name), content);

const head = (name: string, origPath?: string) => readBlobAt(cwd, "HEAD", name, { origPath, maxBytes: MAX_EDIT_BYTES });
const changed = async (): Promise<string[]> => (await readState(cwd)).changes.map((change) => `${change.status} ${change.path}`).sort();

describe("git's version", () => {
  it("reads as its number, and the worktrees TET makes need 2.48", async () => {
    assert.match((await version()) ?? "", /^\d+\.\d+\.\d+/);
    for (const [printed, supported] of [
      ["2.47.3", false],
      ["2.48.0", true],
      ["2.55.0.windows.3", true],
      ["3.0.0", true],
      ["1.99.0", false],
    ] as const) {
      assert.equal(worktreesSupported(printed), supported, printed);
    }
    assert.equal(worktreesSupported(undefined), false, "no git");
  });
});

describe("a repository, from init on", () => {
  before(() => {
    cwd = tempDir("tet-git-");
    run("init", "-q");
    run("symbolic-ref", "HEAD", "refs/heads/main");
  });

  it("is unborn: a branch name and nothing else", async () => {
    const state = await readState(cwd);
    assert.equal(state.error, undefined);
    assert.equal(state.head, "main");
    assert.equal(state.detached, false);
    assert.deepEqual(state.localBranches, []);
    assert.deepEqual(state.changes, []);
    assert.deepEqual(state.stashes, []);
    assert.equal(state.operation, undefined);
    assert.equal(await isRepository(cwd), true);
    assert.equal(await isRepository(os.tmpdir()), false);
    // HEAD does not resolve: every file reads as one HEAD never had.
    assert.deepEqual(await head("a.txt"), { content: "", binary: false, missing: true });
  });

  it("shows a new file as untracked, with nothing in HEAD to diff it against", async () => {
    write("a.txt", "one\ntwo\nthree\n");
    assert.deepEqual((await readState(cwd)).changes, [{ path: "a.txt", status: "untracked" }]);
    assert.deepEqual(await head("a.txt"), { content: "", binary: false, missing: true });
    // Unborn: nothing is in HEAD, and asking is no error.
    assert.deepEqual(await readHeadPaths(cwd, ["a.txt"]), []);
  });

  it("hands a staged file to the commit message before there is a HEAD", async () => {
    // A `git add` before the first commit: not untracked, and no HEAD to diff against.
    run("add", "a.txt");
    assert.match(await readCommitContext(cwd), /\+two/);
    run("rm", "-q", "--cached", "a.txt");
  });

  it("commits everything and is clean again", async () => {
    assert.deepEqual(await commitAll(cwd, "first"), { ok: true });
    const state = await readState(cwd);
    assert.deepEqual(state.changes, []);
    assert.deepEqual(state.localBranches, ["main"]);
  });

  it("reads the committed version of a modified file, whole, and discards the change", async () => {
    write("a.txt", "one\n2\nthree\n");
    assert.deepEqual((await readState(cwd)).changes, [{ path: "a.txt", status: "modified" }]);
    // Byte for byte, trailing newline included: an invented newline would diff as a change.
    assert.deepEqual(await head("a.txt"), {
      content: "one\ntwo\nthree\n",
      binary: false,
      missing: false,
    });
    assert.deepEqual(await discard(cwd, { restore: ["a.txt"], drop: [] }), { ok: true });
    assert.deepEqual((await readState(cwd)).changes, []);
  });

  it("calls a blob past the cap binary, the way node reports the overflow", async () => {
    // The cap is maxBuffer: node kills git mid-stream with a code of its own, which tells "too
    // large" apart from a path HEAD does not have.
    assert.deepEqual(await readBlobAt(cwd, "HEAD", "a.txt", { maxBytes: 4 }), {
      content: "",
      binary: true,
      missing: false,
    });
  });

  it("reads an ODF document as the text of its paragraphs", async () => {
    const xml =
      "<office:document-content><office:body><office:text><text:h>Title</text:h>" +
      "<text:p>a &amp; b<text:tab/>c</text:p></office:text></office:body></office:document-content>";
    fs.writeFileSync(path.join(cwd, "doc.odt"), zipSync({ "content.xml": strToU8(xml) }));
    assert.deepEqual(await commitAll(cwd, "a document"), { ok: true });
    assert.deepEqual(await head("doc.odt"), { content: "Title\na & b\tc\n", binary: false, missing: false });
  });

  it("calls a blob with a NUL byte binary, and reads an image as a data url", async () => {
    fs.writeFileSync(path.join(cwd, "blob.bin"), Buffer.from([1, 0, 2]));
    fs.writeFileSync(path.join(cwd, "pic.png"), Buffer.from([137, 80, 78, 71]));
    assert.deepEqual(await commitAll(cwd, "a binary and an image"), { ok: true });
    assert.deepEqual(await head("blob.bin"), { content: "", binary: true, missing: false });
    const image = await head("pic.png");
    assert.equal(image.binary, true);
    assert.match(image.image ?? "", /^data:image\/png;base64,/);
  });

  it("puts the blob through the checkout filters, so it reads like the working tree", async () => {
    // Why HEAD is read with `cat-file --filters`, not `show`: git stores LF, the working tree has
    // CRLF, and only the filtered text compares with what the editor holds.
    write(".gitattributes", "crlf.txt text eol=crlf\n");
    write("crlf.txt", "one\ntwo\n");
    assert.deepEqual(await commitAll(cwd, "a file checked out with crlf"), { ok: true });
    assert.equal((await head("crlf.txt")).content, "one\r\ntwo\r\n");
  });

  it("reads a staged rename as one change with its old path", async () => {
    run("mv", "a.txt", "b.txt");
    assert.deepEqual((await readState(cwd)).changes, [{ path: "b.txt", status: "renamed", origPath: "a.txt" }]);
    // HEAD knows only the old path; without it every line would read as new.
    assert.equal((await head("b.txt", "a.txt")).content, "one\ntwo\nthree\n");
    assert.equal((await head("b.txt")).missing, true);
    assert.deepEqual(await commitAll(cwd, "rename"), { ok: true });
  });

  it("lists tags and branches, and switches to a created branch", async () => {
    assert.deepEqual(await createTag(cwd, "v1", { name: "main" }, ""), { ok: true });
    // Without a message too, as in GitHub Desktop.
    assert.equal(run("cat-file", "-t", "refs/tags/v1"), "tag");
    assert.deepEqual(await createBranch(cwd, "feature", { name: "main" }), { ok: true });
    assert.equal(run("config", "branch.feature.base"), "main", "its base, where its pull request goes");
    const state = await readState(cwd);
    assert.equal(state.head, "feature");
    assert.deepEqual(state.localBranches, ["feature", "main"]);
    assert.deepEqual(state.tags, ["v1"]);
  });

  it("stashes the changes and lists the stash by its ref and commit", async () => {
    write("b.txt", "changed\n");
    assert.deepEqual(await stashPush(cwd, "wip"), { ok: true });
    const state = await readState(cwd);
    assert.deepEqual(state.changes, []);
    assert.equal(state.stashes.length, 1);
    assert.equal(state.stashes[0].ref, "stash@{0}");
    assert.equal(state.stashes[0].sha, run("rev-parse", "stash@{0}"));
    assert.match(state.stashes[0].message, /wip/);
    assert.deepEqual(await stash(cwd, "drop", state.stashes[0].sha), { ok: true });
    assert.deepEqual((await readState(cwd)).stashes, []);
  });

  it("drops the stash it was shown, though a newer one renumbered it", async () => {
    write("b.txt", "first\n");
    assert.deepEqual(await stashPush(cwd, "first"), { ok: true });
    const [shown] = (await readState(cwd)).stashes;
    // A terminal stashes meanwhile: "first" is stash@{1} now.
    write("b.txt", "second\n");
    run("stash", "push", "-q", "-m", "second");
    assert.deepEqual(await stash(cwd, "drop", shown.sha), { ok: true });
    const left = (await readState(cwd)).stashes;
    assert.equal(left.length, 1);
    assert.match(left[0].message, /second/);
    assert.deepEqual(await stash(cwd, "drop", shown.sha), { ok: false, error: "The stash no longer exists" });
    run("stash", "drop", "-q");
  });

  it("reports a merge stopped on a conflict, and aborts it", async () => {
    write("b.txt", "feature line\n");
    assert.deepEqual(await commitAll(cwd, "on feature"), { ok: true });
    run("switch", "-q", "main");
    write("b.txt", "main line\n");
    assert.deepEqual(await commitAll(cwd, "on main"), { ok: true });
    const merged = await merge(cwd, { name: "feature" });
    assert.equal(merged.ok, false);
    assert.doesNotMatch(merged.error ?? "", /^hint:/m, "the advice block is left out");
    const conflicted = await readState(cwd);
    assert.equal(conflicted.operation, "merge");
    assert.deepEqual(conflicted.changes, [{ path: "b.txt", status: "conflicted" }]);
    assert.deepEqual(await abortOperation(cwd, "merge"), { ok: true });
    const clean = await readState(cwd);
    assert.equal(clean.operation, undefined);
    assert.deepEqual(clean.changes, []);
  });

  it("publishes to a remote and counts what is ahead of it", async () => {
    const bare = initBare("tet-bare-");
    run("remote", "add", "origin", bare);
    assert.deepEqual(await push(cwd, "origin", "main", undefined), { ok: true });
    run("remote", "set-head", "origin", "main");
    let state = await readState(cwd);
    assert.deepEqual(state.upstream, { name: "main", remote: "origin" });
    assert.deepEqual(state.branchUpstreams, { main: { remote: "origin", branch: "main" } });
    assert.deepEqual([state.ahead, state.behind], [0, 0]);
    assert.deepEqual(state.remotes, [{ name: "origin", branches: ["main"], mergedBranches: [] }]);
    assert.deepEqual(state.defaultBranch, { name: "main" });
    write("c.txt", "new\n");
    assert.deepEqual(await commitAll(cwd, "ahead"), { ok: true });
    state = await readState(cwd);
    assert.deepEqual([state.ahead, state.behind], [1, 0]);
    assert.deepEqual(state.branchTrack, {}, "only the checked-out branch, from the header");
    // Same branch, another commit (a pull or reset): what an open file reloads on.
    assert.equal(state.headCommit, run("rev-parse", "HEAD"));
    run("reset", "-q", "--hard", "HEAD~1");
    assert.equal((await readState(cwd)).headCommit, run("rev-parse", "HEAD"));
    run("reset", "-q", "--hard", "HEAD@{1}");
  });

  it("creates a branch from a remote branch without tracking it", async () => {
    assert.deepEqual(await createBranch(cwd, "from-remote", { name: "main", remote: "origin" }), { ok: true });
    assert.equal((await readState(cwd)).upstream, undefined);
    assert.equal(run("config", "branch.from-remote.base"), "main", "its base by the branch's name alone");
    run("switch", "-q", "main");
    run("branch", "-q", "-D", "from-remote");
  });

  it("counts what its upstream has beyond it, and takes an upstream since deleted for none", async () => {
    run("switch", "-q", "-c", "behind", "origin/main~1");
    run("branch", "-q", "--set-upstream-to=origin/main");
    let state = await readState(cwd);
    assert.deepEqual([state.head, state.upstream, state.ahead, state.behind], ["behind", { name: "main", remote: "origin" }, 0, 1]);
    run("update-ref", "refs/remotes/origin/doomed", "HEAD");
    run("branch", "-q", "--set-upstream-to=origin/doomed");
    run("update-ref", "-d", "refs/remotes/origin/doomed");
    state = await readState(cwd);
    assert.deepEqual([state.upstream, state.ahead, state.behind], [undefined, 0, 0]);
    run("switch", "-q", "main");
    run("branch", "-q", "-D", "behind");
  });

  it("tells the branches merged into the default branch, never the default branch itself", async () => {
    run("branch", "-q", "done", "main~1");
    run("switch", "-q", "-c", "open");
    write("open.txt", "open\n");
    assert.deepEqual(await commitAll(cwd, "open work"), { ok: true });
    run("update-ref", "refs/remotes/origin/done", "main~1");
    run("update-ref", "refs/remotes/origin/open", "open");
    run("switch", "-q", "main");
    const state = await readState(cwd);
    assert.deepEqual(state.mergedBranches, ["done"]);
    assert.deepEqual(state.remotes, [{ name: "origin", branches: ["done", "main", "open"], mergedBranches: ["done"] }]);
    // Merged since: the refs moved, so the read is not the one cached.
    assert.deepEqual(await merge(cwd, { name: "open" }), { ok: true });
    assert.deepEqual((await readState(cwd)).mergedBranches, ["done", "open"]);
    run("reset", "-q", "--hard", "HEAD@{1}");
    run("branch", "-q", "-D", "done", "open");
    run("update-ref", "-d", "refs/remotes/origin/done");
    run("update-ref", "-d", "refs/remotes/origin/open");
  });

  it("hides what .gitignore hides, added the way the menu adds it", async () => {
    write("debug.log", "noise\n");
    assert.deepEqual(await ignorePath(cwd, "debug.log", "extension"), { ok: true });
    assert.match(fs.readFileSync(path.join(cwd, ".gitignore"), "utf8"), /^\*\.log$/m);
    assert.ok((await listIgnored(cwd)).includes("debug.log"));
    const paths = (await readState(cwd)).changes.map((entry) => entry.path);
    assert.deepEqual(paths, [".gitignore"]);
  });

  it("shows a detached HEAD as a commit id", async () => {
    run("checkout", "-q", "--detach");
    const state = await readState(cwd);
    assert.equal(state.detached, true);
    assert.match(state.head, /^[0-9a-f]{7,}$/);
    assert.equal(state.upstream, undefined);
  });

  it("resolves the root from a subdirectory", async () => {
    const sub = path.join(cwd, "deep", "er");
    fs.mkdirSync(sub, { recursive: true });
    // Not realpathSync(cwd): it leaves an 8.3 short %TEMP% on Windows unexpanded, git expands it.
    assert.equal(await resolveRoot(sub), await resolveRoot(cwd));
    assert.equal(await resolveRoot(os.tmpdir()), undefined);
  });
});

describe("a branch's commits since its base, as a pull or merge request takes them", () => {
  before(() => {
    cwd = initRepository("tet-git-range-", { "a.txt": "a\n" });
    run("checkout", "-q", "-b", "feature");
    commitFiles(cwd, "reload the fields", { "b.txt": "fields\n" });
    commitFiles(cwd, "test the reload", { "c.txt": "test\n" });
    write("local.txt", "not committed\n");
  });

  it("reads the commits since the base, oldest first, and their diff, but no local change", async () => {
    const context = await readRangeContext(cwd, "main", "feature");
    assert.match(context, /=== commits since main ===\nreload the fields[\s\S]*test the reload/);
    assert.match(context, /=== diff against main ===[\s\S]*\+fields[\s\S]*\+test/);
    assert.doesNotMatch(context, /\bbase\b/, "the base's own commit is not the branch's");
    assert.doesNotMatch(context, /not committed/);
  });

  it("refuses a base git does not know", async () => {
    await assert.rejects(() => readRangeContext(cwd, "origin/missing", "feature"));
  });

  it("reads a branch that is not checked out", async () => {
    run("checkout", "-q", "main");
    const context = await readRangeContext(cwd, "main", "feature");
    assert.match(context, /=== commits since main ===\nreload the fields[\s\S]*test the reload/);
  });
});

describe("a selection of the changes, as the list's menu hands it over", () => {
  before(() => {
    cwd = initRepository("tet-git-selection-", { "a.txt": "a\n", "b.txt": "b\n" });
  });

  it("reads the commit context of the selection alone", async () => {
    write("a.txt", "a changed\n");
    write("b.txt", "b changed\n");
    write("new.txt", "new\n");
    write("other.txt", "other\n");
    const context = await readCommitContext(cwd, ["a.txt", "new.txt"]);
    assert.match(context, /a changed/);
    assert.match(context, /=== untracked: new\.txt ===/);
    assert.doesNotMatch(context, /b changed/);
    assert.doesNotMatch(context, /other\.txt/);
  });

  it("commits the selection, untracked files included, and leaves what is already staged", async () => {
    run("add", "b.txt");
    assert.deepEqual(await commitPaths(cwd, "selection", ["a.txt", "new.txt"], ["new.txt"]), { ok: true });
    assert.equal(run("show", "--name-only", "--format=", "HEAD"), "a.txt\nnew.txt");
    assert.deepEqual(await changed(), ["modified b.txt", "untracked other.txt"]);
  });

  it("commits a rename handed over by both its paths", async () => {
    run("mv", "a.txt", "renamed.txt");
    assert.deepEqual(await commitPaths(cwd, "rename", ["renamed.txt", "a.txt"], []), { ok: true });
    assert.deepEqual(await changed(), ["modified b.txt", "untracked other.txt"]);
  });

  it("takes a path with glob characters as that one file, never as a pattern", async () => {
    // A Next.js route folder: read as a pattern, "[id]" also matches a folder named "i".
    for (const dir of ["[id]", "i"]) {
      fs.mkdirSync(path.join(cwd, dir));
      write(`${dir}/page.txt`, "page\n");
    }
    // Literal, and only these two: b.txt is still staged from the test before.
    run("--literal-pathspecs", "add", "--", "[id]", "i");
    run("--literal-pathspecs", "commit", "-q", "--message", "routes", "--", "[id]", "i");
    write("[id]/page.txt", "id changed\n");
    write("i/page.txt", "i changed\n");
    const context = await readCommitContext(cwd, ["[id]/page.txt"]);
    assert.doesNotMatch(context, /i changed/);
    assert.deepEqual(await discard(cwd, { restore: ["[id]/page.txt"], drop: [] }), { ok: true });
    assert.deepEqual(await changed(), ["modified b.txt", "modified i/page.txt", "untracked other.txt"]);
    write("[id]/page.txt", "id changed\n");
    assert.deepEqual(await commitPaths(cwd, "route", ["[id]/page.txt"], []), { ok: true });
    assert.deepEqual(await changed(), ["modified b.txt", "modified i/page.txt", "untracked other.txt"]);
  });

  it("shows a file untracked by `rm --cached` as one untracked row, not a deletion beside it", async () => {
    run("rm", "-q", "--cached", "renamed.txt");
    write("renamed.txt", "edited\n");
    // git reports both, a staged deletion and an untracked file; GitHub Desktop shows the second.
    assert.deepEqual(await changed(), ["modified b.txt", "modified i/page.txt", "untracked other.txt", "untracked renamed.txt"]);
  });

  it("discards that file back to HEAD's version, once the edited one is trashed", async () => {
    // Only HEAD knows it is more than an untracked file.
    assert.deepEqual(await readHeadPaths(cwd, ["renamed.txt", "other.txt"]), ["renamed.txt"]);
    // What Repository.discard does for it: the edits go to the trash first.
    const trash = tempDir("tet-git-trash-");
    fs.renameSync(path.join(cwd, "renamed.txt"), path.join(trash, "renamed.txt"));
    assert.deepEqual(await discard(cwd, { restore: ["renamed.txt"], drop: [] }), { ok: true });
    assert.equal(fs.readFileSync(path.join(cwd, "renamed.txt"), "utf8"), "a changed\n");
    assert.equal(fs.readFileSync(path.join(trash, "renamed.txt"), "utf8"), "edited\n");
    assert.deepEqual(await changed(), ["modified b.txt", "modified i/page.txt", "untracked other.txt"]);
  });
});

describe("a remote branch checked out", () => {
  it("fails with what stopped it, not with what a local branch of its name would say", async () => {
    cwd = initRepository("tet-git-checkout-", { "f.txt": "base\n" });
    run("switch", "-q", "--create", "x");
    write("f.txt", "x\n");
    run("commit", "-q", "--all", "--message", "x");
    // On two remotes: a bare `switch x` would not know which to track.
    for (const name of ["origin", "upstream"]) {
      run("remote", "add", name, initBare(`tet-git-checkout-${name}-`));
      run("push", "-q", name, "x");
    }
    run("switch", "-q", "main");
    run("branch", "-q", "-D", "x");
    run("fetch", "-q", "--all");
    write("f.txt", "local\n");
    const result = await checkout(cwd, { name: "x", remote: "origin" }, ["main"]);
    assert.equal(result.ok, false);
    assert.match(result.error ?? "", /local changes/);
  });
});

describe("more paths than a command line holds", () => {
  // 1500 paths of 40 characters: 60 000, twice Windows' cap on a command line.
  const names = Array.from({ length: 1500 }, (_, index) => `a-folder-name/file-number-${String(index).padStart(10, "0")}.txt`);

  before(() => {
    cwd = initRepository("tet-git-many-", { "base.txt": "base\n" });
    fs.mkdirSync(path.join(cwd, "a-folder-name"));
    for (const name of names) {
      write(name, "new\n");
    }
  });

  it("commits them, untracked as they are", async () => {
    assert.deepEqual(await commitPaths(cwd, "many", names, names), { ok: true });
    assert.deepEqual(await changed(), []);
  });

  it("reads which of them HEAD has, and the context of all of them", async () => {
    assert.deepEqual(await readHeadPaths(cwd, [...names, "missing.txt"]), names);
    for (const name of names) {
      write(name, "changed\n");
    }
    // Cut at its budget long before the last file; that it answers at all is the point.
    assert.match(await readCommitContext(cwd, names), /file-number-0000000000\.txt/);
  });

  it("discards them", async () => {
    assert.deepEqual(await discard(cwd, { restore: names, drop: [] }), { ok: true });
    assert.deepEqual(await changed(), []);
  });
});

describe("a worktree's merge into its base", () => {
  before(() => {
    cwd = initRepository("tet-git-forward-", { "a.txt": "a\n" });
    run("switch", "-q", "-c", "ahead");
    commitFiles(cwd, "ahead", { "ahead.txt": "ahead\n" });
    run("switch", "-q", "-c", "diverged", "main");
    commitFiles(cwd, "diverged", { "diverged.txt": "diverged\n" });
    run("switch", "-q", "main");
    commitFiles(cwd, "main", { "main.txt": "main\n" });
  });

  it("fast-forwards only onto the branch named, and only while it is checked out", async () => {
    assert.deepEqual(await merge(cwd, { name: "ahead" }, "develop"), { ok: false, error: "main is checked out, not develop" });
    const refused = await merge(cwd, { name: "diverged" }, "main");
    assert.equal(refused.ok, false, "a diverged branch is no fast-forward");
    assert.equal((await readState(cwd)).operation, undefined, "and nothing is left mid-merge");
    run("merge", "-q", "--no-edit", "diverged");
    run("switch", "-q", "ahead");
    run("merge", "-q", "--no-edit", "main");
    run("switch", "-q", "main");
    assert.deepEqual(await merge(cwd, { name: "ahead" }, "main"), { ok: true });
    assert.equal(run("rev-parse", "main"), run("rev-parse", "ahead"));
  });

  it("finds conflict markers left in what differs from the base, and a Markdown underline is none", async () => {
    run("switch", "-q", "-c", "markers");
    commitFiles(cwd, "markers", { "left.txt": "<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> main\n", "doc.md": "Title\n=======\n" });
    assert.deepEqual(await conflictMarkers(cwd, { name: "main" }), ["left.txt"]);
    run("switch", "-q", "main");
    assert.deepEqual(await conflictMarkers(cwd, { name: "main" }), [], "nothing differs");
  });

  it("finds them among more changed files than one command line holds", async () => {
    run("switch", "-q", "-c", "many", "main");
    // 300 names of 150 characters: 45 000, past Windows' cap of 32 767.
    const names = Array.from({ length: 300 }, (_, index) => `${String(index).padStart(3, "0")}-${"x".repeat(142)}.txt`);
    for (const name of names) {
      write(name, "clean\n");
    }
    write(names[names.length - 1], "<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> main\n");
    run("add", "--all");
    run("commit", "-q", "--message", "many");
    assert.deepEqual(await conflictMarkers(cwd, { name: "main" }), [names[names.length - 1]]);
    write(names[names.length - 1], "resolved\n");
    run("commit", "-q", "--all", "--message", "resolved");
    assert.deepEqual(await conflictMarkers(cwd, { name: "main" }), [], "no batch matching is no failure");
    run("switch", "-q", "main");
  });

  it("throws when git fails rather than reading its silence as no markers", async () => {
    await assert.rejects(conflictMarkers(cwd, { name: "no-such-base" }));
  });
});

describe("a branch beside a tag of its name", () => {
  before(() => {
    cwd = initRepository("tet-git-twin-", { "a.txt": "a\n" });
    run("tag", "twin");
    run("switch", "-q", "-c", "twin");
    commitFiles(cwd, "on twin", { "twin.txt": "twin\n" });
    run("switch", "-q", "main");
  });

  it("merges and tags the branch and starts a new one and a worktree at it, never at the tag", async () => {
    const branch = run("rev-parse", "refs/heads/twin");
    assert.deepEqual(await createBranch(cwd, "from-twin", { name: "twin" }), { ok: true });
    assert.equal(run("rev-parse", "HEAD"), branch);
    run("switch", "-q", "main");
    assert.deepEqual(await worktreeAdd(cwd, path.join(tempDir("tet-git-twin-worktree-"), "beside"), "beside", { name: "twin" }), {
      ok: true,
    });
    assert.equal(run("rev-parse", "refs/heads/beside"), branch);
    assert.equal(await rebaseRewritesPushed(cwd, { name: "twin" }), false, "no upstream, and no ambiguity to fail on");
    assert.deepEqual(await createTag(cwd, "at-twin", { name: "twin" }, ""), { ok: true });
    assert.equal(run("rev-parse", "at-twin^{commit}"), branch);
    assert.deepEqual(await merge(cwd, { name: "twin" }), { ok: true });
    assert.equal(run("rev-parse", "HEAD"), branch);
  });

  it("pushes the branch to a remote holding the tag too, and deletes it there", async () => {
    const bare = initBare("tet-bare-twin-");
    run("remote", "add", "origin", bare);
    run("push", "-q", "origin", "refs/tags/twin");
    assert.deepEqual(await push(cwd, "origin", "twin", undefined), { ok: true });
    assert.equal(git(bare, "rev-parse", "refs/heads/twin"), run("rev-parse", "refs/heads/twin"));
    assert.deepEqual(await deleteRemoteBranch(cwd, "origin", "twin"), { ok: true });
    assert.equal(git(bare, "for-each-ref", "--format=%(refname)"), "refs/tags/twin");
  });

  it("checks out a remote branch beside a tag named as it is with its remote", async () => {
    run("push", "-q", "origin", "refs/heads/main:refs/heads/far");
    run("fetch", "-q", "origin");
    run("tag", "origin/far", "refs/tags/twin");
    assert.deepEqual(await checkout(cwd, { name: "far", remote: "origin" }, ["main", "twin"]), { ok: true });
    assert.equal(run("rev-parse", "HEAD"), run("rev-parse", "refs/remotes/origin/far"));
    assert.equal(run("config", "branch.far.merge"), "refs/heads/far");
  });

  it("names the upstream and the checked-out branch as without the tags", async () => {
    run("tag", "far", "refs/tags/twin");
    assert.deepEqual((await readState(cwd)).upstream, { name: "far", remote: "origin" });
    assert.deepEqual(await merge(cwd, { name: "main" }, "far"), { ok: true });
  });
});

describe("a link left in the repository", () => {
  it("is neither read into the commit context nor written through by an ignore", async (t) => {
    cwd = initRepository("tet-git-link-", { "a.txt": "a\n" });
    const outside = tempDir("tet-git-outside-");
    fs.writeFileSync(path.join(outside, "secret.txt"), "host secret\n");
    fs.writeFileSync(path.join(outside, "rules.txt"), "host rules\n");
    try {
      fs.symlinkSync(path.join(outside, "secret.txt"), path.join(cwd, "leak.txt"), "file");
      fs.symlinkSync(path.join(outside, "rules.txt"), path.join(cwd, ".gitignore"), "file");
    } catch {
      t.skip("this account may not make a file symlink");
      return;
    }
    write("new.txt", "new\n");
    const context = await readCommitContext(cwd);
    assert.match(context, /=== untracked: new\.txt ===\nnew/);
    assert.doesNotMatch(context, /host secret/);
    assert.equal((await ignorePath(cwd, "new.txt", "file")).ok, false);
    assert.equal(fs.readFileSync(path.join(outside, "rules.txt"), "utf8"), "host rules\n");
  });
});

describe("a merge stopped on conflicts, discarded file by file", () => {
  before(async () => {
    cwd = initRepository("tet-git-conflicts-", { "gone.txt": "gone\n", "m.txt": "m\n" });
    run("switch", "-q", "-c", "feature");
    commitFiles(cwd, "feature", { "both.txt": "feature\n", "gone.txt": "gone on feature\n" });
    run("switch", "-q", "main");
    run("rm", "-q", "gone.txt");
    commitFiles(cwd, "main", { "both.txt": "main\n" });
    assert.equal((await merge(cwd, { name: "feature" })).ok, false);
    write("m.txt", "m edited\n");
  });

  it("can't tell from the status which conflicts HEAD has, so asks HEAD", async () => {
    // Added on both sides (AA), and deleted by us (DU).
    assert.deepEqual(await changed(), ["conflicted both.txt", "conflicted gone.txt", "modified m.txt"]);
    assert.deepEqual(await readHeadPaths(cwd, ["both.txt", "gone.txt"]), ["both.txt"]);
  });

  it("is refused whole when a conflict HEAD lacks is restored from HEAD", async () => {
    const refused = await discard(cwd, { restore: ["both.txt", "gone.txt", "m.txt"], drop: [] });
    assert.equal(refused.ok, false);
    assert.match(refused.error ?? "", /gone\.txt' is unmerged/);
    assert.equal(fs.readFileSync(path.join(cwd, "m.txt"), "utf8"), "m edited\n");
  });

  it("resets each conflict to HEAD, trashes the one HEAD lacks, and leaves the merge in progress", async () => {
    // What Repository.discard does: the conflict HEAD lacks goes to the trash first.
    const trash = tempDir("tet-git-trash-");
    fs.renameSync(path.join(cwd, "gone.txt"), path.join(trash, "gone.txt"));
    assert.deepEqual(await discard(cwd, { restore: ["both.txt", "m.txt"], drop: ["gone.txt"] }), { ok: true });
    assert.deepEqual(await changed(), []);
    assert.equal(fs.readFileSync(path.join(cwd, "both.txt"), "utf8"), "main\n");
    assert.equal(fs.readFileSync(path.join(cwd, "m.txt"), "utf8"), "m\n");
    assert.equal(fs.existsSync(path.join(cwd, "gone.txt")), false);
    assert.equal(fs.readFileSync(path.join(trash, "gone.txt"), "utf8"), "gone on feature\n");
    assert.equal((await readState(cwd)).operation, "merge");
  });
});

describe("unresolved conflicts, before a commit", () => {
  before(async () => {
    cwd = initRepository("tet-git-unresolved-", { "fixed.txt": "a\n", "marked.txt": "a\n", "gone.txt": "a\n", "image.bin": "\0a" });
    run("switch", "-q", "-c", "feature");
    for (const name of ["fixed.txt", "marked.txt", "gone.txt"]) {
      write(name, "feature\n");
    }
    write("image.bin", "\0feature");
    run("commit", "-q", "--all", "--message", "feature");
    run("switch", "-q", "main");
    for (const name of ["fixed.txt", "marked.txt"]) {
      write(name, "main\n");
    }
    write("image.bin", "\0main");
    run("rm", "-q", "gone.txt");
    run("commit", "-q", "--all", "--message", "main");
    assert.equal((await merge(cwd, { name: "feature" })).ok, false);
    write("fixed.txt", "resolved\n");
    write("clean.txt", "clean\n");
  });

  it("counts a marker line, a binary file and a side's deletion, not a text file cleared of markers", async () => {
    const paths = ["clean.txt", "fixed.txt", "gone.txt", "image.bin", "marked.txt"];
    assert.deepEqual(await unresolvedConflicts(cwd, paths), ["gone.txt", "image.bin", "marked.txt"]);
  });

  it("asks of every path where given none", async () => {
    assert.deepEqual((await unresolvedConflicts(cwd)).sort(), ["gone.txt", "image.bin", "marked.txt"]);
  });

  it("takes a text file both sides changed as resolved once deleted", async () => {
    fs.rmSync(path.join(cwd, "marked.txt"));
    assert.deepEqual(await unresolvedConflicts(cwd, ["marked.txt"]), []);
  });

  it("finds none once the markers are gone and the rest is added", async () => {
    write("marked.txt", "resolved\n");
    run("add", "gone.txt", "image.bin");
    assert.deepEqual(await unresolvedConflicts(cwd, ["fixed.txt", "gone.txt", "image.bin", "marked.txt"]), []);
  });
});

describe("a network command's ssh", () => {
  it("follows a core.sshCommand set after an earlier network command", async (t) => {
    const inherited = { GIT_SSH: process.env.GIT_SSH, GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND };
    delete process.env.GIT_SSH;
    delete process.env.GIT_SSH_COMMAND;
    // Not Object.assign: process.env would take an unset one as the string "undefined".
    t.after(() => Object.entries(inherited).forEach(([key, value]) => value !== undefined && (process.env[key] = value)));
    const bare = initBare("tet-bare-ssh-");
    cwd = tempDir("tet-git-ssh-");
    run("init", "-q");
    run("remote", "add", "origin", bare);
    // Without core.sshCommand, over no ssh at all.
    assert.deepEqual(await fetch(cwd), { ok: true });
    // Set later, the way a user does in a terminal: the ssh must be theirs, not TET's.
    const marker = path.join(cwd, "ssh-ran").replace(/\\/g, "/");
    const node = process.execPath.replace(/\\/g, "/");
    run("config", "core.sshCommand", `'${node}' -e "require('fs').writeFileSync(process.argv[1], '')" '${marker}'`);
    run("remote", "set-url", "origin", "ssh://tet.invalid/repo.git");
    assert.equal((await fetch(cwd)).ok, false);
    assert.ok(fs.existsSync(marker), "core.sshCommand ran");
  });
});

describe("remotes the tree has to read carefully", () => {
  it("names the branch of a clone of an empty repository, not its whole header", async () => {
    const bare = initBare("tet-bare-empty-");
    cwd = tempDir("tet-git-clone-");
    run("clone", "-q", bare, ".");
    run("symbolic-ref", "HEAD", "refs/heads/main");
    run("config", "branch.main.remote", "origin");
    run("config", "branch.main.merge", "refs/heads/main");
    // Unborn, tracking a branch the remote lacks: the headers name the upstream but give no branch.ab.
    const state = await readState(cwd, ["origin"]);
    assert.equal(state.head, "main");
    assert.equal(state.upstream, undefined);
  });

  it("keeps a remote whose name holds a slash as one remote", async () => {
    const bare = initBare("tet-bare-fork-");
    cwd = tempDir("tet-git-fork-");
    run("init", "-q");
    run("symbolic-ref", "HEAD", "refs/heads/main");
    write("a.txt", "a\n");
    assert.deepEqual(await commitAll(cwd, "base"), { ok: true });
    run("remote", "add", "team/fork", bare);
    assert.deepEqual(await push(cwd, "team/fork", "main", undefined), { ok: true });
    run("remote", "set-head", "team/fork", "main");
    const state = await readState(cwd, ["team/fork"]);
    assert.deepEqual(state.remotes, [{ name: "team/fork", branches: ["main"], mergedBranches: [] }]);
    assert.deepEqual(state.defaultBranch, { name: "main" });
    assert.deepEqual(state.upstream, { name: "main", remote: "team/fork" });
    assert.deepEqual(state.branchUpstreams, { main: { remote: "team/fork", branch: "main" } });
  });
});

describe("a folder initialized", () => {
  it("starts on init.defaultBranch, and on main where none is set", async () => {
    const parent = tempDir("tet-git-init-");
    const unset = path.join(parent, "unset");
    assert.deepEqual(await init(unset), { ok: true });
    assert.equal(git(unset, "symbolic-ref", "--short", "HEAD"), "main");

    git(parent, "config", "--global", "init.defaultBranch", "trunk");
    try {
      const configured = path.join(parent, "configured");
      assert.deepEqual(await init(configured), { ok: true });
      assert.equal(git(configured, "symbolic-ref", "--short", "HEAD"), "trunk");
    } finally {
      git(parent, "config", "--global", "--unset", "init.defaultBranch");
    }
  });
});

describe("a submodule opened as a project", () => {
  it("is its own repository, not the folder its git directory lies in", async () => {
    const child = initRepository("tet-git-child-");
    const parent = initRepository("tet-git-super-");
    git(parent, "-c", "protocol.file.allow=always", "submodule", "add", "-q", child, "sub");
    const sub = fs.realpathSync.native(path.join(parent, "sub"));
    const { worktrees } = await readState(sub);
    assert.deepEqual(
      worktrees.map((worktree) => [worktree.path, worktree.isRepository, worktree.current]),
      [[sub, true, true]],
    );
  });
});

describe("a remote shared with another clone, as GitHub Desktop handles it", () => {
  let bare: string;
  let other: string;

  /** A commit in the other clone, pushed. */
  const pushFromOther = (name: string): void => {
    commitFiles(other, name, { [name]: `${name}\n` });
    git(other, "push", "-q");
  };

  before(() => {
    bare = initBare("tet-bare-shared-");
    cwd = tempDir("tet-git-shared-");
    run("clone", "-q", bare, ".");
    run("symbolic-ref", "HEAD", "refs/heads/main");
    commitFiles(cwd, "base", { "a.txt": "a\n" });
    run("push", "-q", "--set-upstream", "origin", "main");
    other = tempDir("tet-git-other-");
    assert.equal(spawnSync("git", ["clone", "-q", bare, other]).status, 0);
  });

  it("finds the remote's HEAD branch again after it was set by hand", async () => {
    assert.equal((await readState(cwd, ["origin"])).defaultBranch, undefined, "a clone of an empty remote has no origin/HEAD");
    await updateRemoteHead(cwd, "origin");
    assert.deepEqual((await readState(cwd, ["origin"])).defaultBranch, { name: "main" });
  });

  it("names the local branch tracking the default branch, whatever it is called", async () => {
    run("branch", "-q", "--track", "trunk", "origin/main");
    run("branch", "-q", "-m", "main", "work");
    const state = await readState(cwd, ["origin"]);
    // Both track origin/main and neither is called main: the first one.
    assert.deepEqual(state.defaultBranch, { name: "trunk" });
    run("branch", "-q", "-m", "work", "main");
    assert.deepEqual((await readState(cwd, ["origin"])).defaultBranch, { name: "main" }, "the one of that name wins");
    run("branch", "-q", "-D", "trunk");
  });

  it("pulls into a diverged branch as a merge while pull.ff is unset", async () => {
    pushFromOther("theirs.txt");
    write("ours.txt", "ours\n");
    assert.deepEqual(await commitAll(cwd, "ours"), { ok: true });
    assert.deepEqual(await pull(cwd), { ok: true });
    const state = await readState(cwd, ["origin"]);
    assert.deepEqual([state.ahead, state.behind], [2, 0]);
    assert.ok(fs.existsSync(path.join(cwd, "theirs.txt")));
  });

  it("pushes to an upstream of another name, whatever push.default says", async () => {
    run("switch", "-q", "--create", "local-name");
    run("push", "-q", "origin", "local-name:remote-name");
    run("branch", "-q", "--set-upstream-to=origin/remote-name");
    run("config", "push.default", "simple");
    write("d.txt", "d\n");
    assert.deepEqual(await commitAll(cwd, "d"), { ok: true });
    const upstream = (await readState(cwd, ["origin"])).branchUpstreams["local-name"];
    assert.deepEqual(upstream, { remote: "origin", branch: "remote-name" });
    assert.deepEqual(await push(cwd, upstream.remote, "local-name", upstream.branch), { ok: true });
    assert.equal(run("rev-parse", "origin/remote-name"), run("rev-parse", "HEAD"));
    run("switch", "-q", "main");
  });

  it("moves branches only behind their upstream after a fetch, and leaves the checked-out one", async () => {
    run("push", "-q", "origin", "main");
    run("branch", "-q", "--track", "behind", "origin/main");
    run("switch", "-q", "--create", "diverged", "--track", "origin/main");
    write("e.txt", "e\n");
    assert.deepEqual(await commitAll(cwd, "e"), { ok: true });
    run("switch", "-q", "main");
    const mainBefore = run("rev-parse", "main");
    git(other, "pull", "-q");
    pushFromOther("f.txt");
    assert.deepEqual(await fetch(cwd), { ok: true });
    const divergedBefore = run("rev-parse", "diverged");
    await fastForwardBranches(cwd);
    assert.equal(run("rev-parse", "behind"), run("rev-parse", "origin/main"));
    assert.equal(run("rev-parse", "diverged"), divergedBefore, "a diverged branch is not moved");
    assert.equal(run("rev-parse", "main"), mainBefore, "the checked-out branch is not moved");
    run("branch", "-q", "-D", "behind", "diverged");
  });

  it("warns before rebasing commits the upstream has, and not onto what it already has", async () => {
    run("merge", "-q", "--no-edit", "origin/main");
    run("push", "-q", "origin", "main");
    run("switch", "-q", "--create", "older", "HEAD~2");
    run("switch", "-q", "main");
    assert.equal(await rebaseRewritesPushed(cwd, { name: "older" }), true);
    assert.equal(await rebaseRewritesPushed(cwd, { name: "main", remote: "origin" }), false);
    run("branch", "-q", "-D", "older");
  });

  it("renames a branch by case alone, and never over a branch of exactly that name", async () => {
    run("branch", "-q", "casing");
    assert.deepEqual(await renameBranch(cwd, "casing", "Casing"), { ok: true });
    assert.equal(run("for-each-ref", "--format=%(refname)", "refs/heads/Casing"), "refs/heads/Casing");
    run("branch", "-q", "-D", "Casing");
  });

  it("forgets a remote branch someone else already deleted", async () => {
    run("push", "-q", "origin", "main:gone");
    run("fetch", "-q");
    git(other, "push", "-q", "origin", "--delete", "gone");
    assert.deepEqual(await deleteRemoteBranch(cwd, "origin", "gone"), { ok: true });
    assert.equal((await readState(cwd, ["origin"])).remotes[0]?.branches.includes("gone"), false);
  });
});

describe("the askpass script handing git a login", () => {
  /** git asking the script for what no helper answers, as a command over https does. */
  async function fill(question: string, origin: string, config: string[] = []): Promise<SpawnSyncReturns<string>> {
    const dir = path.join(tempDir("tet-askpass-test-"), "askpass");
    const askpass = await ensureAskpass(dir);
    assert.equal(path.dirname(askpass), dir);
    return spawnSync("git", ["-c", "credential.helper=", ...config, "credential", "fill"], {
      input: question,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_ASKPASS: askpass,
        GIT_TERMINAL_PROMPT: "0",
        LC_ALL: "C",
        TET_ASKPASS_ORIGIN: origin,
        TET_ASKPASS_USER: "user",
        TET_ASKPASS_TOKEN: "token",
      },
    });
  }

  it("answers git's questions for the origin it is given", async () => {
    const answer = await fill("protocol=https\nhost=example.invalid\n\n", "https://example.invalid");
    assert.equal(answer.status, 0, answer.stderr);
    assert.match(answer.stdout, /^username=user$/m);
    assert.match(answer.stdout, /^password=token$/m);
  });

  it("answers another host nothing: a submodule, a pushurl or a redirect gets no login", async () => {
    const answer = await fill("protocol=https\nhost=elsewhere.invalid\n\n", "https://example.invalid");
    assert.notEqual(answer.status, 0);
    assert.doesNotMatch(answer.stdout, /token/);
    const port = await fill("protocol=https\nhost=example.invalid:8443\n\n", "https://example.invalid");
    assert.notEqual(port.status, 0, "another port is another origin");
  });

  it("answers a host spelt in capitals, or with its default port, in the remote's url", async () => {
    const capitals = await fill("protocol=https\nhost=Example.Invalid\n\n", "https://example.invalid");
    assert.equal(capitals.status, 0, capitals.stderr);
    assert.match(capitals.stdout, /^username=user$/m);
    const port = await fill("protocol=https\nhost=example.invalid:443\n\n", "https://example.invalid");
    assert.equal(port.status, 0, port.stderr);
    assert.match(port.stdout, /^username=user$/m);
  });

  it("answers a question naming the path too, as credential.useHttpPath makes git ask", async () => {
    const answer = await fill("protocol=https\nhost=example.invalid\npath=team/app.git\n\n", "https://example.invalid", [
      "-c",
      "credential.useHttpPath=true",
    ]);
    assert.equal(answer.status, 0, answer.stderr);
    assert.match(answer.stdout, /^username=user$/m);
  });

  it("hands the password to a password question, whatever the username holds", async () => {
    // git asks only for the password of a username it knows: "Password for 'https://jusername@...'".
    const answer = await fill("protocol=https\nhost=example.invalid\nusername=jusername\n\n", "https://example.invalid");
    assert.equal(answer.status, 0, answer.stderr);
    assert.match(answer.stdout, /^password=token$/m);
  });
});

describe("a login for an http remote", () => {
  /** An http remote refusing every login, which records the ones it was offered. */
  async function refusingRemote(): Promise<{ url: string; offered: string[]; close: () => void }> {
    const offered: string[] = [];
    const server = http.createServer((request, response) => {
      const auth = request.headers.authorization;
      if (auth?.startsWith("Basic ")) {
        offered.push(Buffer.from(auth.slice("Basic ".length), "base64").toString());
      }
      response.writeHead(401, { "WWW-Authenticate": 'Basic realm="tet"' });
      response.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    return { url: `http://127.0.0.1:${port}/repo.git`, offered, close: () => server.close() };
  }

  function repositoryWithRemote(url: string): string {
    const repo = tempDir("tet-login-test-");
    git(repo, "init", "-q");
    git(repo, "remote", "add", "origin", url);
    return repo;
  }

  /** The login TET hands git for `url`, through an askpass script of its own. */
  const loginFor = (url: string) => ({
    username: "user",
    password: "token",
    askpassDir: path.join(tempDir("tet-askpass-test-"), "askpass"),
    origin: new URL(url).origin,
  });

  it("hands git the login through askpass, and says a refused one wanted a login", async () => {
    const remote = await refusingRemote();
    try {
      const repo = repositoryWithRemote(remote.url);
      const fetched = await fetch(repo, "origin", loginFor(remote.url));
      assert.equal(fetched.ok, false);
      assert.equal(fetched.authRequired, true);
      assert.deepEqual(remote.offered, ["user:token"]);
    } finally {
      remote.close();
    }
  });

  it("asks the user's credential helper first, with no helper removed", async () => {
    const remote = await refusingRemote();
    try {
      const repo = repositoryWithRemote(remote.url);
      git(repo, "config", "credential.helper", "!f() { echo username=helper; echo password=kept; }; f");
      await fetch(repo, "origin", loginFor(remote.url));
      assert.deepEqual(remote.offered, ["helper:kept"], "the helper answered, so askpass was never asked");
    } finally {
      remote.close();
    }
  });

  it("tells whether git has a credential helper for a url", async () => {
    const repo = repositoryWithRemote("https://example.invalid/repo.git");
    assert.equal(await hasCredentialHelper(repo, "https://example.invalid/repo.git"), false);
    git(repo, "config", "credential.https://other.invalid.helper", "store");
    assert.equal(await hasCredentialHelper(repo, "https://example.invalid/repo.git"), false, "another host's");
    assert.equal(await hasCredentialHelper(repo, "https://other.invalid/repo.git"), true);
    git(repo, "config", "credential.helper", "store");
    assert.equal(await hasCredentialHelper(repo, "https://example.invalid/repo.git"), true);
  });
});

describe("the commits the Graph shows", () => {
  let repo: string;
  let base: string;
  let feature: string;
  let merged: string;

  before(() => {
    repo = initRepository("tet-git-graph", { "a.txt": "one\n", "old.txt": "moved\n" });
    base = git(repo, "rev-parse", "HEAD");
    git(repo, "switch", "-q", "-c", "feature");
    git(repo, "mv", "old.txt", "new.txt");
    commitFiles(repo, "work on feature", { "a.txt": "two\n", "b.txt": "new\n" });
    feature = git(repo, "rev-parse", "HEAD");
    git(repo, "switch", "-q", "main");
    commitFiles(repo, "work on main", { "c.txt": "main\n" });
    git(repo, "merge", "-q", "--no-ff", "-m", "merge feature", "feature");
    merged = git(repo, "rev-parse", "HEAD");
    git(repo, "tag", "v1", base);
    git(repo, "switch", "-q", "-c", "side", base);
    commitFiles(repo, "side work", { "side.txt": "side\n" });
    git(repo, "switch", "-q", "main");
  });

  it("lists the commits of a revision, a child before its parents, with the refs at them", async () => {
    const commits = await readLog(repo, 50, ["HEAD"]);
    assert.equal(commits.length, 4);
    const [top] = commits;
    assert.equal(top.sha, merged);
    assert.equal(top.subject, "merge feature");
    assert.equal(top.parents.length, 2);
    assert.equal(top.head, true);
    assert.deepEqual(top.refs, [{ name: "main", kind: "local" }]);
    assert.ok(commits.find((commit) => commit.sha === feature)?.refs.some((ref) => ref.name === "feature" && ref.kind === "local"));
    assert.deepEqual(commits.find((commit) => commit.sha === base)?.refs, [{ name: "v1", kind: "tag" }]);
    const index = new Map(commits.map((commit, at) => [commit.sha, at]));
    for (const commit of commits) {
      for (const parent of commit.parents) {
        assert.ok(index.get(parent)! > index.get(commit.sha)!, "a parent comes after its child");
      }
    }
  });

  it("reads only the revisions it is given", async () => {
    assert.equal(
      (await readLog(repo, 50, ["HEAD"])).some((commit) => commit.subject === "side work"),
      false,
    );
    assert.equal(
      (await readLog(repo, 50, ["HEAD", "refs/heads/side"])).some((commit) => commit.subject === "side work"),
      true,
    );
  });

  it("stops at the limit", async () => {
    assert.equal((await readLog(repo, 2, ["HEAD"])).length, 2);
  });

  it("finds commits by message, author or path, as a fixed string with case ignored", async () => {
    const searched = initRepository("tet-git-graph-search", { "a.txt": "one\n" });
    fs.mkdirSync(path.join(searched, "src", "Deep"), { recursive: true });
    fs.writeFileSync(path.join(searched, "src", "Deep", "Graph.tsx"), "graph\n");
    git(searched, "add", "-A");
    git(searched, "commit", "-q", "-m", "Fix Resize", "--author=Other Person <other@tet.invalid>");
    fs.writeFileSync(path.join(searched, "x1.txt"), "plain\n");
    git(searched, "add", "-A");
    git(searched, "commit", "-q", "-m", "plain name");
    fs.writeFileSync(path.join(searched, "x[1].txt"), "bracketed\n");
    git(searched, "add", "-A");
    git(searched, "commit", "-q", "-m", "bracketed name");
    const subjects = async (text: string, field: "message" | "author" | "path"): Promise<string[]> =>
      (await readLog(searched, 50, ["HEAD"], { text, field })).map((commit) => commit.subject);

    assert.deepEqual(await subjects("fix resize", "message"), ["Fix Resize"]);
    assert.deepEqual(await subjects("fix.resize", "message"), [], "a dot is a dot");
    assert.deepEqual(await subjects("OTHER", "author"), ["Fix Resize"]);
    assert.deepEqual(await subjects("other@tet", "author"), ["Fix Resize"], "the e-mail too");
    assert.deepEqual(await subjects("deep/graph", "path"), ["Fix Resize"], "across folders");
    assert.deepEqual(await subjects("x[1]", "path"), ["bracketed name"], "wildcards taken literally");
    assert.deepEqual(await subjects("nowhere", "path"), []);
  });

  it("is empty before the first commit", async () => {
    const empty = tempDir("tet-git-graph-empty");
    git(empty, "init", "-q", "--initial-branch=main");
    assert.deepEqual(await readLog(empty, 10, ["HEAD"]), []);
  });

  it("names the files a commit changed against its first parent, renames detected", async () => {
    const files = await readCommitFiles(repo, feature, base);
    assert.deepEqual(files.map((file) => `${file.status} ${file.origPath ? `${file.origPath} -> ` : ""}${file.path}`).sort(), [
      "added b.txt",
      "modified a.txt",
      "renamed old.txt -> new.txt",
    ]);
  });

  it("names what a merge brought in over its first parent, and a root commit's files against nothing", async () => {
    const [top] = await readLog(repo, 1, ["HEAD"]);
    assert.deepEqual((await readCommitFiles(repo, merged, top.parents[0])).map((file) => file.path).sort(), ["a.txt", "b.txt", "new.txt"]);
    assert.deepEqual((await readCommitFiles(repo, base, undefined)).map((file) => file.path).sort(), ["a.txt", "old.txt"]);
  });

  it("reads a file as a commit left it, and a path it lacks as missing", async () => {
    const options = { maxBytes: MAX_EDIT_BYTES };
    assert.equal((await readBlobAt(repo, feature, "a.txt", options)).content, "two\n");
    assert.equal((await readBlobAt(repo, base, "a.txt", options)).content, "one\n");
    assert.equal((await readBlobAt(repo, base, "b.txt", options)).missing, true);
    assert.equal((await readBlobAt(repo, base, "new.txt", { ...options, origPath: "old.txt" })).content, "moved\n");
  });
});
