import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { before, describe, it } from "node:test";
import { GitLoginStore } from "../../src/main/git/git-logins";
import * as git_ from "../../src/main/git/git";
import type { Repository } from "../../src/main/git/repository";
import type { GitCommandResult, GitLogin } from "../../src/shared/types/git";
import {
  commitFiles,
  fakeSafeStorage,
  forkUtilitiesInProcess,
  git,
  type HttpRemote,
  initBare,
  initRepository,
  isolateGitConfig,
  serveOverHttp,
  tempDir,
} from "../helpers";
import { openRepository } from "../helpers/repository";

/** git/git-logins.ts: the login of a remote over http, asked for, kept and forgotten, against the real git. */

isolateGitConfig("tet-git-logins-noglobal");
forkUtilitiesInProcess();

/** The login a refusal asks for; none for a command that went through. */
function loginUrlOf(result: GitCommandResult): string | undefined {
  return result.ok ? undefined : result.loginUrl;
}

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
    const repository = await openRepository(dir, logins);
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
