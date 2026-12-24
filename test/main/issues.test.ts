import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it } from "node:test";
import { changeIssueSource, commentIssue, createIssue, trackerRepository, unreadIssues, type TrackedDeps } from "../../src/main/issues";
import { PROVIDERS } from "../../src/main/providers";
import { offeredKinds } from "../../src/main/tracked";
import type { TrackerRepository } from "../../src/main/providers/tracker";
import type { Tracker } from "../../src/main/providers/provider";
import { seenFile } from "../../src/main/store/project-dirs";
import { PROJECT_NOT_FOUND } from "../../src/main/store/resolved-ref";
import type { ProviderAccount } from "../../src/shared/types/providers";
import { tempDir } from "../helpers";

type Deps = Pick<TrackedDeps, "accounts" | "dataRoot" | "repositories">;

const ACCOUNT: ProviderAccount = { id: "a", provider: "github", host: "github.com", user: "a" };

/** The project "p1", whose repository lies in `root` with a remote on github.com; `accounts` hold
 *  the host's account. */
function depsAt(dataRoot: string, root: string, accounts: ProviderAccount[] = [ACCOUNT]): Deps {
  const repository: TrackerRepository = {
    at: { path: root },
    started: () => Promise.resolve(),
    getState: () => ({ remotes: [{ name: "origin", branches: [], mergedBranches: [], url: "git@github.com:o/r.git" }], worktrees: [] }),
  };
  return {
    accounts: { list: () => accounts, token: async (id) => `token-${id}` },
    dataRoot,
    repositories: { get: (ref) => (ref.projectId === "p1" ? repository : undefined) },
  };
}

/** What the project's issue tabs showed: the file `readSeen` reads. */
function keepSeen(dataRoot: string, seen: object): void {
  const file = seenFile(dataRoot, "p1", "issue");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(seen));
}

describe("the issues of a project", () => {
  it("are read through its repository, which has to be open", () => {
    const deps = depsAt(tempDir("tet-issues-data-"), tempDir("tet-issues-"));
    assert.equal(trackerRepository(deps, "p1").at.path, deps.repositories.get({ projectId: "p1" })?.at.path);
    assert.throws(() => trackerRepository(deps, "p2"), new RegExp(PROJECT_NOT_FOUND));
  });

  it("are unread once the tracker changed an open one after its tab showed it", async (t) => {
    const asked: unknown[] = [];
    t.mock.method(PROVIDERS.github.issues, "list", async (_tracker: Tracker, filter: unknown) => {
      asked.push(filter);
      return {
        items: [
          { number: 1, open: true, updatedAt: "2026-11-02T00:00:00Z" },
          { number: 2, open: true, updatedAt: "2026-11-02T00:00:00Z" },
          { number: 3, open: true, updatedAt: "2026-10-01T00:00:00Z" },
        ],
      };
    });
    const dataRoot = tempDir("tet-issues-data-");
    keepSeen(dataRoot, { since: "2026-11-01T00:00:00Z", issues: { 2: "2026-11-02T00:00:00Z" } });
    const unread = await unreadIssues(depsAt(dataRoot, tempDir("tet-issues-")), "p1");
    assert.deepEqual(
      unread.map((issue) => issue.number),
      [1],
      "2 was shown as it is, 3 is older than `since`",
    );
    assert.deepEqual(asked, [{ state: "open", labels: [] }]);
  });

  it("are made confidential only where the tracker has such issues, never for everyone instead", async (t) => {
    const made: [string, boolean][] = [];
    t.mock.method(PROVIDERS.github.issues, "create", async (_tracker: Tracker, title: string, _body: string, confidential: boolean) => {
      made.push([title, confidential]);
      return 51;
    });
    const deps = depsAt(tempDir("tet-issues-data-"), tempDir("tet-issues-"));
    await assert.rejects(() => createIssue(deps, "p1", "Secret", "", true), /github\.com has no confidential issues/);
    assert.equal(await createIssue(deps, "p1", "Open", "", false), 51);
    assert.deepEqual(made, [["Open", false]]);
  });

  it("are commented on internally only where the tracker has such comments, never for everyone instead", async (t) => {
    const posted: [string, boolean][] = [];
    t.mock.method(PROVIDERS.github.issues, "comment", async (_tracker: Tracker, _number: number, body: string, internal: boolean) => {
      posted.push([body, internal]);
    });
    const deps = depsAt(tempDir("tet-issues-data-"), tempDir("tet-issues-"));
    await assert.rejects(() => commentIssue(deps, "p1", 7, "Secret", true), /github\.com has no internal comments/);
    await commentIssue(deps, "p1", 7, "Open", false);
    assert.deepEqual(posted, [["Open", false]]);
  });

  it("start no count of unread ones while the tracker cannot be reached", async () => {
    const dataRoot = tempDir("tet-issues-data-");
    await assert.rejects(() => unreadIssues(depsAt(dataRoot, tempDir("tet-issues-"), []), "p1"), /No account for github\.com/);
    assert.equal(fs.existsSync(seenFile(dataRoot, "p1", "issue")), false);
  });

  it("forget what their tabs showed once their source changed, and not before", async (t) => {
    t.mock.method(PROVIDERS.github.repository, "listLabels", async () => []);
    const dataRoot = tempDir("tet-issues-data-");
    const root = tempDir("tet-issues-");
    const deps = depsAt(dataRoot, root);
    const seen = { since: "2026-11-01T00:00:00Z", issues: { 2: "2026-11-02T00:00:00Z" } };

    keepSeen(dataRoot, seen);
    assert.equal(await changeIssueSource(deps, "p1", "g/tracker"), "g/tracker");
    assert.equal(fs.existsSync(seenFile(dataRoot, "p1", "issue")), false, "another tracker's numbers");

    keepSeen(dataRoot, seen);
    assert.equal(await changeIssueSource(deps, "p1", "g/tracker"), "g/tracker");
    assert.deepEqual(JSON.parse(fs.readFileSync(seenFile(dataRoot, "p1", "issue"), "utf8")), seen, "the same one");

    assert.equal(await changeIssueSource(deps, "p1", ""), undefined);
    assert.equal(fs.existsSync(seenFile(dataRoot, "p1", "issue")), false, "back to the repository's own");
  });
});

describe("what a project offers", () => {
  const depsWithRemote = (url: string | undefined, accounts?: ProviderAccount[]): Deps => {
    const deps = depsAt(tempDir("tet-issues-data-"), tempDir("tet-issues-"), accounts);
    const repository = deps.repositories.get({ projectId: "p1" })!;
    const remotes = url === undefined ? [] : [{ name: "origin", branches: [], mergedBranches: [], url }];
    return { ...deps, repositories: { get: () => ({ ...repository, getState: () => ({ remotes, worktrees: [] }) }) } };
  };
  const REMOTE = "git@github.com:o/r.git";

  it("is what its host has switched on", async (t) => {
    t.mock.method(PROVIDERS.github.issues, "enabled", async () => false);
    t.mock.method(PROVIDERS.github.changeRequests, "enabled", async () => true);
    assert.deepEqual(await offeredKinds(depsWithRemote(REMOTE), "p1"), { issue: false, "change-request": true });
  });

  it("is nothing without a remote on a host", async () => {
    assert.deepEqual(await offeredKinds(depsWithRemote(undefined), "p1"), { issue: false, "change-request": false });
  });

  it("is everything while it cannot be read, so its sections tell why", async (t) => {
    assert.deepEqual(await offeredKinds(depsWithRemote(REMOTE, []), "p1"), { issue: true, "change-request": true });
    t.mock.method(PROVIDERS.github.issues, "enabled", () => Promise.reject(new Error("offline")));
    t.mock.method(PROVIDERS.github.changeRequests, "enabled", () => Promise.reject(new Error("offline")));
    assert.deepEqual(await offeredKinds(depsWithRemote(REMOTE), "p1"), { issue: true, "change-request": true });
  });
});
