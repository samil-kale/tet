import * as assert from "node:assert/strict";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";
import { before, describe, it } from "node:test";
import {
  commitAll,
  deleteRemoteBranch,
  fastForwardBranches,
  fetch,
  hasCredentialHelper,
  pull,
  push,
  readState,
  rebaseRewritesPushed,
  renameBranch,
  updateRemoteHead,
} from "../../src/main/git/git";
import { ensureAskpass } from "../../src/main/git/askpass";
import { commitFiles, git, initBare, isolateGitConfig, tempDir } from "../helpers";

/** git.ts against the real git, over a remote: its ssh, a remote shared with another clone, and the login
 *  handed to git for one over http. */

isolateGitConfig("tet-git-remotes-noglobal");

let cwd: string;

const run = (...args: string[]): string => git(cwd, ...args);

const write = (name: string, content: string): void => fs.writeFileSync(path.join(cwd, name), content);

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
