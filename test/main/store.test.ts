import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { PLATFORM } from "../../src/main/util/host-platform";
import { dropOuterKept, machineSets } from "../../src/main/store/env-names";
import { EnvRequests } from "../../src/main/ctl/env-requests";
import { EnvStore, START_PROFILE } from "../../src/main/store/environment";
import type { EnvEdit, EnvProfileEdit, EnvRequest } from "../../src/shared/types/environment";
import { ProjectStore } from "../../src/main/store/project-store";
import { agentConfigDir, prepareDataRoot } from "../../src/main/store/data-root";
import { writeJson } from "../../src/main/util/json-file";
import { archivedIds, forgetArchived, setArchived, setArchivedOrder } from "../../src/main/store/archive";
import {
  dropCachedLinks,
  forgetAllSessionLinks,
  forgetLinkedSession,
  forgetSessionLinksAt,
  forgetSessionLinks,
  linkedOfSession,
  sessionLinks,
  linkSession,
  unlinkSession,
} from "../../src/main/store/session-links";
import { forgetAllSeen, forgetSeen, markAllSeen, readSeen, setSeen } from "../../src/main/store/tracked-seen";
import {
  archiveFile,
  sessionLinksFile,
  seenFile,
  newWorktreeKey,
  ownedWorktreeKeys,
  sandboxDir,
  sandboxSessionDir,
  worktreeDir,
  worktreeKeyOf,
} from "../../src/main/store/project-dirs";
import { SettingsStore } from "../../src/main/store/settings";
import { DEFAULT_PROMPTS, effectivePrompt } from "../../src/shared/prompts";
import { withSettings } from "../../src/shared/types/settings";
import { fakeSafeStorage, tempDir, withEnv, withEnvAsync } from "../helpers";

/** store/: the data folder's layout, the stores, the environment variables kept in TET. */

describe("a project's folder under ~/.tet", () => {
  it("lays out a sandbox folder per agent under sandboxes/repository/ or sandboxes/<key>/, the host setup once per agent", () => {
    const root = path.join(os.tmpdir(), "tet-data");
    const repository = { projectId: "p" };
    const worktree = { projectId: "p", worktree: "k1" };
    assert.equal(sandboxDir(root, worktree, "codex"), path.join(root, "projects", "p", "sandboxes", "k1", "codex"));
    assert.equal(
      sandboxSessionDir(sandboxDir(root, repository, "pi")),
      path.join(root, "projects", "p", "sandboxes", "repository", "pi", "sessions"),
    );
    assert.equal(agentConfigDir(root, "claude"), path.join(root, "config", "claude"));
  });

  it("knows a worktree TET made by its path, and no other", () => {
    const root = tempDir("tet-data-");
    const files = worktreeDir(root, "p", "k1");
    assert.equal(worktreeKeyOf(root, "p", files), "k1");
    assert.equal(worktreeKeyOf(root, "q", files), undefined, "another project's");
    assert.equal(worktreeKeyOf(root, "p", path.dirname(files)), undefined, "not the worktree's folder itself");
    assert.equal(worktreeKeyOf(root, "p", path.join(os.tmpdir(), "elsewhere")), undefined, "one made elsewhere");
  });

  it("gives a new worktree a key no other of the project has, and lists those with their files", () => {
    const root = tempDir("tet-data-");
    const key = newWorktreeKey(root, "p");
    assert.match(key, /^[0-9a-f]{8}$/);
    fs.mkdirSync(worktreeDir(root, "p", key), { recursive: true });
    fs.writeFileSync(path.join(worktreeDir(root, "p", key), ".git"), "gitdir: x");
    fs.mkdirSync(path.join(root, "projects", "p", "worktrees", "halfway"), { recursive: true });
    assert.deepEqual(ownedWorktreeKeys(root, "p"), [key], "one left without its files is none");
    assert.notEqual(newWorktreeKey(root, "p"), key);
  });
});

describe("the archived sessions", () => {
  const repository = { projectId: "p" };
  const worktree = { projectId: "p", worktree: "k1" };

  it("are kept per repository and worktree, newest archived on top, in the project's folder", () => {
    const root = tempDir("tet-archive-");
    assert.deepEqual([...archivedIds(root, repository)], [], "none before the first");
    setArchived(root, repository, "s1", true);
    setArchived(root, repository, "s2", true);
    setArchived(root, worktree, "s3", true);
    assert.deepEqual([...archivedIds(root, repository)], ["s2", "s1"]);
    assert.deepEqual([...archivedIds(root, worktree)], ["s3"]);
    assert.deepEqual([...archivedIds(root, { projectId: "q" })], [], "another project's");
    assert.equal(fs.existsSync(archiveFile(root, "p")), true);

    setArchived(root, repository, "s1", false);
    assert.deepEqual([...archivedIds(root, repository)], ["s2"]);
    assert.deepEqual(fs.readdirSync(path.dirname(archiveFile(root, "p"))), ["archive.json"], "renamed into place, no temporary file left");
  });

  it("leave no file once the last is released, and forgetting a worktree keeps the rest", () => {
    const root = tempDir("tet-archive-");
    setArchived(root, repository, "s1", true);
    setArchived(root, worktree, "s2", true);
    forgetArchived(root, worktree);
    assert.deepEqual([...archivedIds(root, worktree)], []);
    assert.deepEqual([...archivedIds(root, repository)], ["s1"]);
    setArchived(root, repository, "s1", false);
    assert.equal(fs.existsSync(archiveFile(root, "p")), false);
    forgetArchived(root, worktree);
  });

  it("are read field by field from a hand-edited file", () => {
    const root = tempDir("tet-archive-");
    fs.mkdirSync(path.dirname(archiveFile(root, "p")), { recursive: true });
    fs.writeFileSync(archiveFile(root, "p"), "{ nope");
    assert.deepEqual([...archivedIds(root, repository)], []);
    fs.writeFileSync(archiveFile(root, "p"), JSON.stringify({ repository: ["s1", 3, null], k1: "junk", other: ["s9"] }));
    assert.deepEqual([...archivedIds(root, repository)], ["s1"]);
    assert.deepEqual([...archivedIds(root, worktree)], []);
    setArchived(root, repository, "s2", true);
    assert.deepEqual([...archivedIds(root, repository)], ["s2", "s1"]);
  });

  it("take a manual reorder, dropping an id no longer archived", () => {
    const root = tempDir("tet-archive-");
    setArchived(root, repository, "s1", true);
    setArchived(root, repository, "s2", true);
    setArchived(root, repository, "s3", true);
    assert.deepEqual([...archivedIds(root, repository)], ["s3", "s2", "s1"]);
    setArchivedOrder(root, repository, ["s1", "s3", "s2"]);
    assert.deepEqual([...archivedIds(root, repository)], ["s1", "s3", "s2"]);
    // s2 released since, s9 never archived: both dropped.
    setArchived(root, repository, "s2", false);
    setArchivedOrder(root, repository, ["s2", "s1", "s9", "s3"]);
    assert.deepEqual([...archivedIds(root, repository)], ["s1", "s3"]);
    // Not shown, as one in another home of its agent: kept behind what the lane shows.
    setArchivedOrder(root, repository, ["s3"]);
    assert.deepEqual([...archivedIds(root, repository)], ["s3", "s1"]);
  });
});

describe("the issues read", () => {
  const stored = (root: string): unknown => JSON.parse(fs.readFileSync(seenFile(root, "p", "issue"), "utf8"));

  it("start counting at the first read of a project, kept in its folder, and keep each issue's update by number", () => {
    const root = tempDir("tet-issues-seen-");
    const before = Date.now();
    const { since, shown: issues } = readSeen(root, "p", "issue");
    assert.ok(Date.parse(since) >= before && Date.parse(since) <= Date.now(), "from now");
    assert.deepEqual(issues, {});
    assert.equal(readSeen(root, "p", "issue").since, since, "once, not at every read");

    setSeen(root, "p", "issue", 3, "2026-11-08T10:00:00Z", false);
    setSeen(root, "p", "issue", 7, "2026-11-08T11:00:00Z", false);
    setSeen(root, "p", "issue", 3, "2026-11-09T09:00:00Z", false);
    assert.deepEqual(readSeen(root, "p", "issue"), { since, shown: { 3: "2026-11-09T09:00:00Z", 7: "2026-11-08T11:00:00Z" }, failed: [] });
    assert.deepEqual(readSeen(root, "q", "issue").shown, {}, "another project's own");
    assert.deepEqual(
      fs.readdirSync(path.dirname(seenFile(root, "p", "issue"))),
      ["issues-seen.json"],
      "renamed into place, no temporary file left",
    );
  });

  it("forget a deleted issue's entry alone", () => {
    const root = tempDir("tet-issues-seen-");
    setSeen(root, "p", "issue", 3, "2026-11-08T10:00:00Z", false);
    setSeen(root, "p", "issue", 7, "2026-11-08T11:00:00Z", false);
    const { since } = readSeen(root, "p", "issue");
    forgetSeen(root, "p", "issue", 3);
    assert.deepEqual(readSeen(root, "p", "issue"), { since, shown: { 7: "2026-11-08T11:00:00Z" }, failed: [] });
    forgetSeen(root, "p", "issue", 3);
    assert.deepEqual(readSeen(root, "p", "issue"), { since, shown: { 7: "2026-11-08T11:00:00Z" }, failed: [] }, "none to forget");
  });

  it("count from now on once all are read, the entries before dropped", () => {
    const root = tempDir("tet-issues-seen-");
    setSeen(root, "p", "issue", 3, "2026-11-08T10:00:00Z", false);
    const first = readSeen(root, "p", "issue").since;
    const all = markAllSeen(root, "p", "issue");
    assert.ok(Date.parse(all.since) >= Date.parse(first));
    assert.deepEqual(all.shown, {});
    assert.deepEqual(readSeen(root, "p", "issue"), all, "what was answered is what is kept");
  });

  it("start afresh when forgotten whole, as when the tracker changes", () => {
    const root = tempDir("tet-issues-seen-");
    setSeen(root, "p", "issue", 3, "2026-11-08T10:00:00Z", false);
    forgetAllSeen(root, "p", "issue");
    assert.equal(fs.existsSync(seenFile(root, "p", "issue")), false);
    assert.deepEqual(readSeen(root, "p", "issue").shown, {}, "the old numbers name other issues now");
    forgetAllSeen(root, "q", "issue");
  });

  it("read a file that cannot be read as a new start, and drop what is not a number with a timestamp", () => {
    const root = tempDir("tet-issues-seen-");
    fs.mkdirSync(path.dirname(seenFile(root, "p", "issue")), { recursive: true });
    fs.writeFileSync(seenFile(root, "p", "issue"), "{ nope");
    assert.deepEqual(readSeen(root, "p", "issue").shown, {});
    assert.equal(typeof (stored(root) as { since: unknown }).since, "string", "started over it");
    fs.writeFileSync(
      seenFile(root, "p", "issue"),
      JSON.stringify({ since: "2026-11-01T00:00:00Z", issues: { 3: "2026-11-08T10:00:00Z", x: "junk", 5: 5, 6: null } }),
    );
    assert.deepEqual(readSeen(root, "p", "issue"), { since: "2026-11-01T00:00:00Z", shown: { 3: "2026-11-08T10:00:00Z" }, failed: [] });
    setSeen(root, "p", "issue", 8, "2026-11-08T12:00:00Z", false);
    assert.deepEqual(readSeen(root, "p", "issue"), {
      since: "2026-11-01T00:00:00Z",
      shown: { 3: "2026-11-08T10:00:00Z", 8: "2026-11-08T12:00:00Z" },
      failed: [],
    });
  });
});

describe("the session linked to an issue", () => {
  const repository = { projectId: "p" };
  const worktree = { projectId: "p", worktree: "k1" };
  const sessionOf = (root: string, number: number): string | undefined => {
    const link = sessionLinks(root, "p", "issue")[number];
    return link && `${link.ref.worktree ?? "repository"}:${link.sessionId}`;
  };

  it("is kept per issue in the project's folder, one session on one issue", () => {
    const root = tempDir("tet-issue-sessions-");
    assert.equal(sessionOf(root, 3), undefined, "none before the first");
    assert.deepEqual(linkSession(root, repository, "issue", 3, "s1"), {});
    assert.deepEqual(linkSession(root, repository, "issue", 3, "s1"), {}, "a second link of the same changes nothing");
    assert.deepEqual(linkSession(root, worktree, "issue", 3, "s2"), { replacedSession: true }, "another session takes the issue's place");
    assert.equal(sessionOf(root, 3), "k1:s2");
    assert.equal(linkedOfSession(root, repository, "issue", "s1"), undefined, "the one replaced is on no issue");
    assert.deepEqual(linkSession(root, worktree, "issue", 7, "s2"), { movedFrom: 3 }, "linking to another issue takes it off the first");
    assert.equal(sessionOf(root, 3), undefined);
    assert.equal(linkedOfSession(root, worktree, "issue", "s2"), 7);
    assert.equal(linkedOfSession(root, repository, "issue", "s2"), undefined, "the same id in another place is another session");
    linkSession(root, repository, "issue", 3, "s1");
    assert.deepEqual(linkSession(root, repository, "issue", 7, "s1"), { movedFrom: 3, replacedSession: true }, "both at once");
    assert.deepEqual(sessionLinks(root, "q", "issue"), {}, "another project's");
    assert.deepEqual(
      fs.readdirSync(path.dirname(sessionLinksFile(root, "p", "issue"))),
      ["issue-sessions.json"],
      "renamed into place, no temporary file left",
    );

    unlinkSession(root, worktree, "issue", 7, "s1");
    assert.equal(sessionOf(root, 7), "repository:s1", "another session's unlink changes nothing");
    unlinkSession(root, repository, "issue", 7, "s1");
    assert.equal(sessionOf(root, 7), undefined);
    assert.equal(fs.existsSync(sessionLinksFile(root, "p", "issue")), false, "no file once the last is gone");
  });

  it("goes with a deleted session, worktree or issue, and leaves no file once the last is gone", () => {
    const root = tempDir("tet-issue-sessions-");
    linkSession(root, repository, "issue", 7, "s1");
    linkSession(root, repository, "issue", 8, "s3");
    linkSession(root, worktree, "issue", 3, "s2");
    forgetSessionLinks(root, repository, "s1");
    assert.deepEqual([sessionOf(root, 3), sessionOf(root, 7), sessionOf(root, 8)], ["k1:s2", undefined, "repository:s3"]);
    forgetSessionLinksAt(root, worktree);
    assert.equal(sessionOf(root, 3), undefined);
    forgetLinkedSession(root, "p", "issue", 8);
    assert.equal(fs.existsSync(sessionLinksFile(root, "p", "issue")), false);
    forgetLinkedSession(root, "p", "issue", 8);
  });

  it("is forgotten whole, as when the tracker changes", () => {
    const root = tempDir("tet-issue-sessions-");
    linkSession(root, repository, "issue", 3, "s1");
    forgetAllSessionLinks(root, "p", "issue");
    assert.equal(fs.existsSync(sessionLinksFile(root, "p", "issue")), false);
    forgetAllSessionLinks(root, "q", "issue");
  });

  it("is read field by field from a hand-edited file, a list per issue by its latest link", () => {
    const root = tempDir("tet-issue-sessions-");
    fs.mkdirSync(path.dirname(sessionLinksFile(root, "p", "issue")), { recursive: true });
    fs.writeFileSync(sessionLinksFile(root, "p", "issue"), "{ nope");
    assert.equal(sessionOf(root, 3), undefined);
    // What was read stands until the project's folder goes, as only TET writes the file.
    dropCachedLinks(root, "p");
    fs.writeFileSync(
      sessionLinksFile(root, "p", "issue"),
      JSON.stringify({
        3: [{ at: "repository", sessionId: "s1" }, { at: "k1", sessionId: "s2" }, { at: 4 }, "junk"],
        4: { at: "repository", sessionId: "s4" },
        x: { at: "repository", sessionId: "s9" },
        5: "junk",
        6: { at: "repository" },
      }),
    );
    assert.deepEqual(
      [sessionOf(root, 3), sessionOf(root, 4), sessionOf(root, 5), sessionOf(root, 6)],
      ["k1:s2", "repository:s4", undefined, undefined],
    );
    linkSession(root, worktree, "issue", 5, "s5");
    assert.deepEqual(JSON.parse(fs.readFileSync(sessionLinksFile(root, "p", "issue"), "utf8")), {
      3: { at: "k1", sessionId: "s2" },
      4: { at: "repository", sessionId: "s4" },
      5: { at: "k1", sessionId: "s5" },
    });
  });
});

describe("the environment variables kept in TET", () => {
  const tempRoot = (): string => tempDir("tet-environment-");
  const row = (name: string, value: string): { name: string; value: string } => ({ name, value });
  /** Values in the clear: these tests are not about how they are kept. */
  const clearStore = (root: string): EnvStore =>
    new EnvStore(
      root,
      () => false,
      () => [],
      () => undefined,
    );
  const fileOf = (root: string): string => fs.readFileSync(path.join(root, "environment.json"), "utf8");
  /** The file's variables of the start profile. */
  const rowsOf = (root: string): unknown => (JSON.parse(fileOf(root)) as { variables: unknown }[])[0].variables;
  /** As the Settings' tab saves it. */
  const standard = (variables: EnvEdit[]): EnvProfileEdit => ({ id: START_PROFILE, name: "Standard", isDefault: true, variables });
  /** Answers the second profile's id. */
  const addWork = async (store: EnvStore, variables: EnvEdit[] = []): Promise<string> => {
    const kept = store.profile(START_PROFILE).variables.map(({ name }) => ({ name, from: name }));
    await store.edit([standard(kept), { name: "Work", isDefault: false, variables }], false);
    return store.profiles()[1].id;
  };

  it("keep one row per name, hand out their values, and read the file fresh every time", async () => {
    const root = tempRoot();
    const store = clearStore(root);
    await store.set(START_PROFILE, [row("GITLAB_TOKEN", "old")]);
    await store.set(START_PROFILE, [row("GITLAB_TOKEN", "new"), row("STRIPE_KEY", "sk")]);
    assert.deepEqual(store.profile().variables, [
      { name: "GITLAB_TOKEN", overridesMachine: false },
      { name: "STRIPE_KEY", overridesMachine: false },
    ]);
    // A name of its own: the first one in process.env may be one a TET this runs in kept
    // (KEPT_ENV_NAME).
    await withEnvAsync({ TET_TEST_MACHINE: "machine" }, async () => {
      await store.set(START_PROFILE, [row("TET_TEST_MACHINE", "x")]);
      const machines = store.profile().variables.find((variable) => variable.name === "TET_TEST_MACHINE");
      assert.equal(machines?.overridesMachine, true, "one this machine sets too");
    });
    await store.remove(START_PROFILE, "TET_TEST_MACHINE");
    assert.deepEqual(await store.values(), { GITLAB_TOKEN: "new", STRIPE_KEY: "sk" });
    const other = clearStore(root);
    assert.equal(await other.remove(START_PROFILE, "STRIPE_KEY"), true);
    assert.equal(await other.remove(START_PROFILE, "STRIPE_KEY"), false);
    assert.deepEqual(await store.values(), { GITLAB_TOKEN: "new" }, "a change from outside is seen, not overwritten");
  });

  it("take a name in another case for the same variable where the machine does", { skip: !PLATFORM.envNamesIgnoreCase }, async () => {
    const store = clearStore(tempRoot());
    await store.set(START_PROFILE, [row("gitlab_token", "old")]);
    await store.set(START_PROFILE, [row("GITLAB_TOKEN", "new")]);
    assert.deepEqual(await store.values(), { GITLAB_TOKEN: "new" }, "one variable, not two in every tab");
    assert.deepEqual(
      store.profile().variables.map((variable) => variable.name),
      ["GITLAB_TOKEN"],
    );
    assert.equal(await store.remove(START_PROFILE, "gitlab_token"), true);
    assert.deepEqual(await store.values(), {});
  });

  it("lie encrypted while the checkbox is ticked and in the clear once it is not", async () => {
    fakeSafeStorage();
    const root = tempRoot();
    const store = new EnvStore(
      root,
      () => true,
      () => [],
      () => undefined,
    );
    await store.set(START_PROFILE, [row("GITLAB_TOKEN", "secret")]);
    assert.doesNotMatch(fileOf(root), /secret/, "never in the clear");
    assert.deepEqual(await store.values(), { GITLAB_TOKEN: "secret" });

    await store.edit([standard([{ name: "GITLAB_TOKEN", from: "GITLAB_TOKEN" }])], false);
    assert.deepEqual(rowsOf(root), [{ name: "GITLAB_TOKEN", text: "secret" }]);

    await store.edit([standard([{ name: "GITLAB_API_TOKEN", from: "GITLAB_TOKEN" }])], true);
    assert.doesNotMatch(fileOf(root), /secret/, "encrypted again, renamed with its value");
    assert.deepEqual(await store.values(), { GITLAB_API_TOKEN: "secret" });
  });

  it("bring the file to the checkbox at TET's start, writing only what that changes", async () => {
    fakeSafeStorage();
    const root = tempRoot();
    await clearStore(root).set(START_PROFILE, [row("GITLAB_TOKEN", "secret")]);
    await new EnvStore(
      root,
      () => true,
      () => [],
      () => undefined,
    ).applyEncryption();
    assert.doesNotMatch(fileOf(root), /secret/);

    const written = fileOf(root);
    await new EnvStore(
      root,
      () => true,
      () => [],
      () => undefined,
    ).applyEncryption();
    assert.equal(fileOf(root), written, "nothing to change");

    await clearStore(root).applyEncryption();
    assert.deepEqual(rowsOf(root), [{ name: "GITLAB_TOKEN", text: "secret" }]);
  });

  it("keep a value sealed under another keychain, out of the tabs, until it is replaced", async () => {
    fakeSafeStorage();
    const root = tempRoot();
    const lost = { name: "LOST", sealed: Buffer.from("under another keychain").toString("base64") };
    fs.writeFileSync(path.join(root, "environment.json"), JSON.stringify([lost]));
    const store = clearStore(root);
    assert.deepEqual(await store.values(), {});
    await store.applyEncryption();
    assert.deepEqual(JSON.parse(fileOf(root)), [lost], "not lost for the checkbox");
    await store.set(START_PROFILE, [row("LOST", "typed again")]);
    assert.deepEqual(await store.values(), { LOST: "typed again" });
  });

  it("refuse to store a value where the OS offers no encryption, and keep serving what is there", async () => {
    fakeSafeStorage(false);
    const root = tempRoot();
    await clearStore(root).set(START_PROFILE, [row("GITLAB_TOKEN", "secret")]);
    const before = fileOf(root);
    const store = new EnvStore(
      root,
      () => true,
      () => [],
      () => undefined,
    );
    await assert.rejects(store.set(START_PROFILE, [row("STRIPE_KEY", "sk")]), /no keyring.*Encrypt stored values/);
    await assert.rejects(store.edit([standard([{ name: "GITLAB_TOKEN", from: "GITLAB_TOKEN" }])], true), /no keyring/);
    await store.applyEncryption();
    assert.equal(fileOf(root), before, "left as it was");
    assert.deepEqual(await store.values(), { GITLAB_TOKEN: "secret" });
    fakeSafeStorage();
  });

  it("tell the machine's variables from those a TET it was started from set", () => {
    withEnv({ TET_TEST_FROM_OUTER: "outer", TET_TEST_OWN_MACHINE: "machine", TET_KEPT_ENV: "TET_TEST_FROM_OUTER" }, () => {
      assert.equal(machineSets("TET_TEST_FROM_OUTER"), false, "an outer TET's, not the machine's");
      assert.equal(machineSets("TET_TEST_OWN_MACHINE"), true);
    });
  });

  it("drop at startup what a TET it was started from kept, and only that", () => {
    withEnv({ TET_TEST_FROM_OUTER: "outer", TET_TEST_OWN_MACHINE: "machine", TET_KEPT_ENV: "TET_TEST_FROM_OUTER" }, () => {
      dropOuterKept();
      assert.equal(process.env.TET_TEST_FROM_OUTER, undefined);
      assert.equal(process.env.TET_KEPT_ENV, undefined);
      assert.equal(process.env.TET_TEST_OWN_MACHINE, "machine");
    });
  });

  it("write nothing over a file they cannot read, and drop no row they do not understand", async () => {
    const root = tempRoot();
    const file = path.join(root, "environment.json");
    const unreadable = '[{"name": "GITLAB_TOKEN", "value": "c2VhbGVkOng="}, ';
    fs.writeFileSync(file, unreadable);
    const broken = clearStore(root);
    assert.deepEqual(broken.profile().variables, []);
    assert.deepEqual(await broken.values(), {});
    await assert.rejects(broken.set(START_PROFILE, [row("GITHUB_TOKEN", "token")]), /environment\.json/);
    await assert.rejects(broken.remove(START_PROFILE, "GITLAB_TOKEN"), /environment\.json/);
    assert.equal(fs.readFileSync(file, "utf8"), unreadable, "left as it was");

    fs.writeFileSync(file, JSON.stringify([{ name: "FUTURE", value: 7 }]));
    const store = clearStore(root);
    await store.set(START_PROFILE, [row("GITHUB_TOKEN", "token")]);
    assert.deepEqual(
      (JSON.parse(fs.readFileSync(file, "utf8")) as { name: string }[]).map((entry) => entry.name),
      ["FUTURE", "Standard"],
    );
    const newer = [{ name: "FUTURE", value: 7 }];
    fs.writeFileSync(file, JSON.stringify([{ id: START_PROFILE, name: "Standard", default: true, variables: newer }]));
    await store.set(START_PROFILE, [row("GITHUB_TOKEN", "token")]);
    assert.deepEqual(rowsOf(root), [...newer, { name: "GITHUB_TOKEN", text: "token" }], "in a profile too");
    assert.deepEqual(
      store.profile().variables.map((entry) => entry.name),
      ["GITHUB_TOKEN"],
      "listed only when understood",
    );
  });

  it("take the Settings' tab whole: added, renamed with its value, replaced, and the rest deleted", async () => {
    const store = clearStore(tempRoot());
    await store.set(START_PROFILE, [row("GITLAB_TOKEN", "gl"), row("STRIPE_KEY", "sk"), row("OLD", "o")]);
    await store.edit(
      [
        standard([
          { name: "GITLAB_API_TOKEN", from: "GITLAB_TOKEN" },
          { name: "STRIPE_KEY", from: "STRIPE_KEY", value: "sk-new" },
          { name: "SENDGRID_API_KEY", value: "sg" },
        ]),
      ],
      false,
    );
    assert.deepEqual(await store.values(), { GITLAB_API_TOKEN: "gl", STRIPE_KEY: "sk-new", SENDGRID_API_KEY: "sg" });
  });

  it("refuse the Settings' tab with a row it cannot take, changing nothing", async () => {
    const store = clearStore(tempRoot());
    await store.set(START_PROFILE, [row("GITLAB_TOKEN", "gl")]);
    const refusals: [{ name: string; from?: string; value?: string }[], RegExp][] = [
      [[{ name: "1TOKEN", value: "x" }], /not an environment variable name/],
      [[{ name: "Path", value: "x" }], /TET's own to set/],
      [[{ name: "NEW" }], /NEW needs a value/],
      [
        [
          { name: "A", value: "x" },
          { name: "A", value: "y" },
        ],
        /A is there twice/,
      ],
    ];
    for (const [rows, refusal] of refusals) {
      await assert.rejects(store.edit([standard(rows)], false), refusal);
    }
    assert.deepEqual(await store.values(), { GITLAB_TOKEN: "gl" }, "left as it was");
  });

  it("are asked for one request at a time, several names in one, every one needing a value", async () => {
    const store = clearStore(tempRoot());
    await store.set(START_PROFILE, [row("AUTOCONTRACT_USER", "old")]);
    const shown: EnvRequest[] = [];
    const requests = new EnvRequests(
      store,
      (request) => {
        shown.push(request);
        return true;
      },
      () => undefined,
    );
    const alive = new AbortController().signal;
    const first = requests.ask({ profileId: START_PROFILE, names: ["AUTOCONTRACT_USER", "AUTOCONTRACT_PASSWORD"] }, alive);
    const second = requests.ask({ profileId: START_PROFILE, names: ["GITHUB_TOKEN"] }, alive);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(shown.length, 1, "the second waits for the first");
    assert.deepEqual(shown[0].variables, [
      { name: "AUTOCONTRACT_USER", overridesMachine: false, stored: true },
      { name: "AUTOCONTRACT_PASSWORD", overridesMachine: false, stored: false },
    ]);
    const missing = await requests.answer(1, [row("AUTOCONTRACT_USER", "admin")]);
    assert.ok(!missing.ok);
    assert.match(missing.error, /needs a value/, "one missing");
    assert.deepEqual(
      await requests.answer(1, [row("AUTOCONTRACT_USER", "admin"), row("AUTOCONTRACT_PASSWORD", "secret"), row("OTHER", "x")]),
      { ok: true },
    );
    assert.deepEqual(await first, ["AUTOCONTRACT_USER", "AUTOCONTRACT_PASSWORD"]);
    assert.deepEqual(await store.values(), { AUTOCONTRACT_USER: "admin", AUTOCONTRACT_PASSWORD: "secret" }, "only what was asked for");
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(shown.length, 2);
    assert.deepEqual(await requests.answer(2, null), { ok: true });
    assert.equal(await second, undefined);
  });

  it("are asked for in the profile named, and kept in that one", async () => {
    const store = clearStore(tempRoot());
    await store.set(START_PROFILE, [row("STRIPE_KEY", "own")]);
    const work = await addWork(store);
    const shown: EnvRequest[] = [];
    const requests = new EnvRequests(
      store,
      (request) => {
        shown.push(request);
        return true;
      },
      () => undefined,
    );
    const asked = requests.ask({ profileId: work, names: ["STRIPE_KEY"] }, new AbortController().signal);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(shown[0].profile, "Work");
    assert.deepEqual(shown[0].variables, [{ name: "STRIPE_KEY", overridesMachine: false, stored: false }]);
    assert.deepEqual(await requests.answer(1, [row("STRIPE_KEY", "work")]), { ok: true });
    assert.deepEqual(await asked, ["STRIPE_KEY"]);
    assert.deepEqual(await store.values(work), { STRIPE_KEY: "work" });
    assert.deepEqual(await store.values(START_PROFILE), { STRIPE_KEY: "own" });
  });

  it("withdraw a request whose caller left, say a late Save saved nothing, and refuse without a window", async () => {
    const withdrawn: number[] = [];
    let listening = true;
    const requests = new EnvRequests(
      clearStore(tempRoot()),
      () => listening,
      (id) => withdrawn.push(id),
    );
    const caller = new AbortController();
    const asked = requests.ask({ profileId: START_PROFILE, names: ["GITHUB_TOKEN"] }, caller.signal);
    await new Promise((resolve) => setImmediate(resolve));
    caller.abort();
    assert.equal(await asked, undefined);
    assert.deepEqual(withdrawn, [1]);
    const late = await requests.answer(1, [row("GITHUB_TOKEN", "x")]);
    assert.ok(!late.ok);
    assert.match(late.error, /stopped waiting/);
    assert.deepEqual(await requests.answer(1, null), { ok: true }, "a late Cancel needs no words");
    listening = false;
    await assert.rejects(requests.ask({ profileId: START_PROFILE, names: ["GITHUB_TOKEN"] }, new AbortController().signal), /not ready/);
  });
});

describe("the environment profiles", () => {
  const tempRoot = (): string => tempDir("tet-profiles-");
  const profilesOf = (
    root: string,
    projectsOf: (profileId: string) => string[] = () => [],
    changed: () => void = () => undefined,
  ): EnvStore => new EnvStore(root, () => false, projectsOf, changed);
  const fileOf = (root: string): string => fs.readFileSync(path.join(root, "environment.json"), "utf8");
  const START: EnvProfileEdit = { id: START_PROFILE, name: "Standard", isDefault: true, variables: [] };
  const WORK: EnvProfileEdit = { name: "Work", isDefault: false, variables: [{ name: "STRIPE_KEY", value: "sk" }] };
  /** Each profile's name, the default's marked. */
  const names = (store: EnvStore): string[] => store.profiles().map(({ name, isDefault }) => (isDefault ? `${name}*` : name));

  it("begin with one, empty and the default", () => {
    assert.deepEqual(profilesOf(tempRoot()).profiles(), [
      { id: START_PROFILE, name: "Standard", isDefault: true, variables: [], projects: [] },
    ]);
  });

  it("take the variables of a file from before them as the start profile's, kept there by the next write", async () => {
    const root = tempRoot();
    const before = JSON.stringify([
      { name: "GITLAB_TOKEN", text: "gl" },
      { name: "STRIPE_KEY", text: "sk" },
    ]);
    fs.writeFileSync(path.join(root, "environment.json"), before);
    const store = profilesOf(root);
    assert.deepEqual(names(store), ["Standard*"]);
    assert.deepEqual(await store.values(), { GITLAB_TOKEN: "gl", STRIPE_KEY: "sk" });
    assert.equal(fileOf(root), before, "reading writes nothing");
    await store.set(START_PROFILE, [{ name: "STRIPE_KEY", value: "new" }]);
    assert.deepEqual(JSON.parse(fileOf(root)), [
      {
        id: START_PROFILE,
        name: "Standard",
        default: true,
        variables: [
          { name: "GITLAB_TOKEN", text: "gl" },
          { name: "STRIPE_KEY", text: "new" },
        ],
      },
    ]);
  });

  it("keep their color, and only one of the six", async () => {
    const root = tempRoot();
    const store = profilesOf(root);
    const colors = (): unknown[] => store.profiles().map(({ color }) => color);
    await store.edit([START, { ...WORK, color: "red" }], false);
    assert.deepEqual(colors(), [undefined, "red"]);
    const { id } = store.profiles()[1];
    await store.set(id, [{ name: "GITLAB_TOKEN", value: "gl" }]);
    assert.deepEqual(colors(), [undefined, "red"], "a change of its variables keeps it");
    fs.writeFileSync(path.join(root, "environment.json"), fileOf(root).replace('"red"', '"#ff0000"'));
    assert.deepEqual(colors(), [undefined, undefined]);
    await store.edit([START, { id, ...WORK, color: undefined }], false);
    assert.doesNotMatch(fileOf(root), /color/, "none is not written");
  });

  it("take nothing from each other, and an unknown one reads as the default", async () => {
    const store = profilesOf(tempRoot());
    await store.set(START_PROFILE, [{ name: "GITLAB_TOKEN", value: "gl" }]);
    await store.edit([{ ...START, variables: [{ name: "GITLAB_TOKEN", from: "GITLAB_TOKEN" }] }, WORK], false);
    const work = store.profiles()[1].id;
    assert.deepEqual(await store.values(work), { STRIPE_KEY: "sk" });
    assert.deepEqual(await store.values("gone"), { GITLAB_TOKEN: "gl" });
    assert.equal(store.profile("gone").id, START_PROFILE);
    await assert.rejects(store.set("gone", [{ name: "A", value: "x" }]), /deleted meanwhile/, "never into another");
  });

  it("take a copy of another's variable, its stored value and another name too", async () => {
    const root = tempRoot();
    const store = profilesOf(root);
    await store.edit([START, WORK], false);
    const work = store.profiles()[1].id;
    const copied = { name: "STRIPE_LIVE", from: "STRIPE_KEY", fromProfile: work };
    const fresh: EnvProfileEdit = { name: "Private", isDefault: false, variables: [{ ...copied, name: "STRIPE_KEY" }] };
    // The profile copied from is deleted by the same Save.
    await store.edit([{ ...START, variables: [copied] }, fresh], false);
    assert.deepEqual(await store.values(), { STRIPE_LIVE: "sk" });
    assert.deepEqual(await store.values(store.profiles()[1].id), { STRIPE_KEY: "sk" });
    await assert.rejects(store.edit([{ ...START, variables: [copied] }], false), /deleted meanwhile/);
    await assert.rejects(store.edit([{ ...START, variables: [{ ...copied, fromProfile: START_PROFILE }] }], false), /has no value/);
    assert.deepEqual(names(store), ["Standard*", "Private"], "left as it was");
  });

  it("take one change of them as they stand, keeping the rest and refused as the Settings' tab is", async () => {
    const root = tempRoot();
    let told = 0;
    const store = profilesOf(
      root,
      () => [],
      () => (told += 1),
    );
    await store.edit(
      [
        { ...START, variables: [{ name: "GITLAB_TOKEN", value: "gl" }] },
        { ...WORK, color: "red" },
      ],
      false,
    );
    const work = store.profiles()[1].id;
    await Promise.all([
      store.change((profiles) => [...profiles, { name: "Private", isDefault: false, variables: [] }]),
      store.change((profiles) => profiles.map((profile) => ({ ...profile, isDefault: profile.id === work }))),
      store.change((profiles) => profiles.map((profile) => (profile.id === work ? { ...profile, name: "Office" } : profile))),
    ]);
    assert.deepEqual(names(store), ["Standard", "Office*", "Private"]);
    assert.equal(store.profiles()[1].color, "red");
    assert.deepEqual(await store.values(START_PROFILE), { GITLAB_TOKEN: "gl" });
    assert.deepEqual(await store.values(work), { STRIPE_KEY: "sk" });
    assert.equal(told, 4, "told of every write");
    await assert.rejects(
      store.change((profiles) => [...profiles, { name: "office", isDefault: false, variables: [] }]),
      /two profiles named office/,
    );
    await assert.rejects(
      store.change((profiles) => profiles.filter(({ id }) => id !== work)),
      /Exactly one profile/,
    );
    assert.deepEqual(names(store), ["Standard", "Office*", "Private"], "left as it was");
    assert.equal(told, 4, "a refused change writes nothing");
  });

  it("are encrypted each, whichever was touched", async () => {
    fakeSafeStorage();
    const root = tempRoot();
    await profilesOf(root).edit([{ ...START, variables: [{ name: "GITLAB_TOKEN", value: "gl-secret" }] }, WORK], false);
    const store = new EnvStore(
      root,
      () => true,
      () => [],
      () => undefined,
    );
    await store.applyEncryption();
    assert.doesNotMatch(fileOf(root), /gl-secret|"sk"/);
    assert.deepEqual(await store.values(store.profiles()[1].id), { STRIPE_KEY: "sk" });
  });

  it("have one default, which a hand-edited file may leave to the first", async () => {
    const root = tempRoot();
    const store = profilesOf(root);
    await store.edit([START, WORK], false);
    const work = store.profiles()[1].id;
    await store.edit(
      [
        { ...START, isDefault: false },
        { ...WORK, id: work, isDefault: true, variables: [] },
      ],
      false,
    );
    assert.deepEqual(names(store), ["Standard", "Work*"]);
    await assert.rejects(store.edit([START, { ...WORK, id: work, isDefault: true, variables: [] }], false), /Exactly one profile/);
    await assert.rejects(store.edit([{ ...START, isDefault: false }], false), /Exactly one profile/);
    const rows = JSON.parse(fileOf(root)) as Record<string, unknown>[];
    fs.writeFileSync(path.join(root, "environment.json"), JSON.stringify(rows.map((entry) => ({ ...entry, default: undefined }))));
    assert.deepEqual(names(store), ["Standard*", "Work"]);
  });

  it("are renamed, told apart by their names whatever the case, and deleted unless a project runs in one", async () => {
    const root = tempRoot();
    let used: string[] = [];
    const store = profilesOf(root, (profileId) => (profileId === START_PROFILE ? [] : used));
    await store.edit([START, WORK], false);
    const work = { ...WORK, id: store.profiles()[1].id, variables: [] };
    await assert.rejects(store.edit([START, { ...work, name: " standard " }], false), /two profiles named standard/);
    await assert.rejects(store.edit([START, { ...work, name: " " }], false), /needs a name/);
    await store.edit([START, { ...work, name: " Office " }], false);
    assert.deepEqual(names(store), ["Standard*", "Office"]);
    used = ["billing-api", "web"];
    assert.deepEqual(store.profiles()[1].projects, used);
    await assert.rejects(store.edit([START], false), /Office cannot be deleted: billing-api, web use it/);
    assert.deepEqual(names(store), ["Standard*", "Office"], "left as it was");
    used = [];
    await store.edit([START], false);
    assert.deepEqual(names(store), ["Standard*"]);
    await assert.rejects(store.edit([START, work], false), /deleted meanwhile/);
  });
});

describe("the stores", () => {
  it("read a hand-edited settings file field by field", () => {
    const dir = tempDir("tet-settings-");
    const file = path.join(dir, "settings.json");
    fs.writeFileSync(file, "{ nope");
    assert.equal(new SettingsStore(dir).get().general.colorScheme, "system");
    fs.writeFileSync(
      file,
      JSON.stringify({
        general: {
          colorScheme: "sepia",
          darkTheme: "solarized",
        },
        notifications: { finished: false, waiting: "yes", idleReminder: true },
        files: { editorKeybindingPreset: "", excludeGitIgnore: true, compactFolders: "no", sortOrder: "sideways" },
        git: { pushOnCommit: true, checkNewChanges: "yes" },
        prompts: {
          texts: { commitMessage: DEFAULT_PROMPTS.commitMessage, commands: "removed setting" },
          commitSuggesters: [
            { agentId: "claude", model: "sonnet" },
            { agentId: "claude", model: "" },
            { agentId: "", model: "x" },
            { agentId: "codex", model: "", enabled: false },
            { agentId: "pi" },
            "junk",
          ],
        },
      }),
    );
    const settings = new SettingsStore(dir).get();
    assert.deepEqual(settings.notifications, {
      finished: false,
      waiting: true,
      changeRequestOpened: true,
      changeRequestFailed: true,
    });
    assert.deepEqual(settings.git, {
      checkNewChanges: false,
      pushOnCommit: true,
      renameBranchOnRemote: false,
      deleteBranchOnRemote: false,
      deleteTagOnRemote: false,
      deleteWorktreeOnRemote: false,
    });
    assert.deepEqual(settings.environment, { encryptValues: true }, "encrypted unless unticked");
    assert.equal(settings.general.keepAwake, true, "kept awake unless unticked");
    fs.writeFileSync(file, JSON.stringify({ environment: { encryptValues: false }, general: { keepAwake: false } }));
    assert.deepEqual(new SettingsStore(dir).get().environment, { encryptValues: false });
    assert.equal(new SettingsStore(dir).get().general.keepAwake, false);
    assert.equal(settings.contacts.newSenderDays, 30, "a new sender counts for 30 days unless set");
    for (const [newSenderDays, read] of [
      [7, 7],
      [0, 30],
      [366, 30],
      [2.5, 30],
      ["7", 30],
    ] as const) {
      fs.writeFileSync(file, JSON.stringify({ contacts: { newSenderDays } }));
      assert.equal(new SettingsStore(dir).get().contacts.newSenderDays, read, `${JSON.stringify(newSenderDays)} is read as ${read}`);
    }
    assert.equal(settings.contacts.shownBy, "name", "contacts are shown by their name unless set");
    for (const [shownBy, read] of [
      ["company", "company"],
      ["phone", "name"],
    ] as const) {
      fs.writeFileSync(file, JSON.stringify({ contacts: { shownBy } }));
      assert.equal(new SettingsStore(dir).get().contacts.shownBy, read);
    }
    assert.equal(settings.general.colorScheme, "system");
    assert.equal(settings.general.darkTheme, "solarized", "an unknown id is left standing for the readers to fall back from");
    assert.equal(settings.general.lightTheme, "light-modern");
    assert.deepEqual(settings.files, {
      editorKeybindingPreset: "vscode",
      excludeGitIgnore: true,
      compactFolders: true,
      sortOrder: "default",
    });
    assert.deepEqual(
      settings.prompts.texts,
      {
        commitMessage: "",
        handover: "",
        conflicts: "",
        issue: "",
        changeRequest: "",
        changeRequestTab: "",
        contact: "",
        contactMessage: "",
      },
      "TET's own text spelled out is stored as none",
    );
    assert.deepEqual(
      settings.prompts.commitSuggesters,
      [
        { agentId: "claude", model: "sonnet", enabled: true },
        { agentId: "codex", model: "", enabled: false },
      ],
      "an entry without a model, an agent or a place of its own is none; a missing switch is on",
    );
    assert.equal(effectivePrompt(settings.prompts.texts, "commitMessage"), DEFAULT_PROMPTS.commitMessage);
    assert.equal(
      effectivePrompt(
        {
          commitMessage: "write a subject",
          handover: "",
          conflicts: "",
          issue: "",
          changeRequest: "",
          changeRequestTab: "",
          contact: "",
          contactMessage: "",
        },
        "commitMessage",
      ),
      "write a subject",
    );
    const store = new SettingsStore(dir);
    store.patch({ general: { colorScheme: "light" } });
    assert.equal(new SettingsStore(dir).get().general.colorScheme, "light", "written and read back");
  });

  it("read the Appearance tab's object as kept before General, and write it as General", () => {
    const dir = tempDir("tet-settings-");
    const file = path.join(dir, "settings.json");
    fs.writeFileSync(file, JSON.stringify({ appearance: { colorScheme: "light", darkTheme: "dark-slate", backgroundGradient: false } }));
    const store = new SettingsStore(dir);
    assert.deepEqual(store.get().general, {
      colorScheme: "light",
      darkTheme: "dark-slate",
      lightTheme: "light-modern",
      backgroundGradient: false,
      keepAwake: true,
    });
    store.patch({ general: { keepAwake: false } });
    const written = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    assert.equal("appearance" in written, false);
    assert.deepEqual(written.general, { ...store.get().general, keepAwake: false });
  });

  it("say when a Save could not be written, and keep what they had", () => {
    const dir = tempDir("tet-settings-");
    // A folder where the file goes: no platform renames a file over it.
    fs.mkdirSync(path.join(dir, "settings.json"));
    const store = new SettingsStore(dir);
    assert.throws(() => store.patch({ general: { colorScheme: "light" } }));
    assert.equal(store.get().general.colorScheme, "system", "unchanged, as the disk is");
  });

  it("keep only well-formed projects and reorder what they know", () => {
    const dir = tempDir("tet-projects-");
    const pathOf = (name: string): string => path.resolve(path.sep, name);
    fs.writeFileSync(
      path.join(dir, "projects.json"),
      JSON.stringify([
        { id: "a", path: pathOf("a"), name: "a" },
        { id: "b", path: pathOf("b") },
        "junk",
        { id: "c", path: pathOf("c"), name: "c" },
      ]),
    );
    const store = new ProjectStore(dir);
    assert.deepEqual(
      store.list().map((project) => project.id),
      ["a", "c"],
    );
    const added = store.add(path.join(dir, "repo"), "r", "work");
    assert.deepEqual([added.name, added.worktrees, added.envProfile], ["repo", [], "work"]);
    store.reorder(["nope", added.id]);
    assert.deepEqual(
      store.list().map((project) => project.id),
      [added.id, "a", "c"],
      "unknown dropped, omitted kept behind",
    );
    assert.ok(store.setWorktrees("a", [{ path: pathOf("wt"), branch: "feature" }]));
    assert.equal(store.setWorktrees("a", [{ path: pathOf("wt"), branch: "feature" }]), false, "unchanged");
    assert.deepEqual(
      (JSON.parse(fs.readFileSync(path.join(dir, "projects.json"), "utf8")) as unknown[])[1],
      { id: "a", path: pathOf("a"), name: "a", envProfile: START_PROFILE },
      "worktrees are read off the disk, never stored",
    );
    assert.equal(new ProjectStore(dir).list().length, 3, "persisted");
    assert.deepEqual(fs.readdirSync(dir), ["projects.json"], "renamed into place, no temporary file left");
  });

  it("remember whom a project's last change request went to, a broken pick dropping alone", () => {
    const dir = tempDir("tet-projects-");
    const pathOf = (name: string): string => path.resolve(path.sep, name);
    fs.writeFileSync(
      path.join(dir, "projects.json"),
      JSON.stringify([
        { id: "a", path: pathOf("a"), name: "a", changeRequestPeople: { assignee: 7, reviewer: "victor" } },
        { id: "b", path: pathOf("b"), name: "b", changeRequestPeople: "junk" },
      ]),
    );
    const store = new ProjectStore(dir);
    assert.deepEqual(store.get("a")?.changeRequestPeople, { reviewer: "victor" });
    assert.equal(store.get("b")?.changeRequestPeople, undefined, "the project kept, its pick not");
    store.setChangeRequestPeople("b", { assignee: "victor" });
    assert.deepEqual(new ProjectStore(dir).get("b")?.changeRequestPeople, { assignee: "victor" }, "persisted");
    store.setId("b", "c");
    assert.deepEqual(store.get("c")?.changeRequestPeople, { assignee: "victor" }, "kept with a new id");
  });

  it("remember the checkboxes of a project's last change request, a broken one dropping alone", () => {
    const dir = tempDir("tet-projects-");
    const pathOf = (name: string): string => path.resolve(path.sep, name);
    fs.writeFileSync(
      path.join(dir, "projects.json"),
      JSON.stringify([
        { id: "a", path: pathOf("a"), name: "a", changeRequestOptions: { approve: true, draft: "yes", unknown: true } },
        { id: "b", path: pathOf("b"), name: "b", changeRequestOptions: "junk" },
      ]),
    );
    const store = new ProjectStore(dir);
    assert.deepEqual(store.get("a")?.changeRequestOptions, { approve: true });
    assert.equal(store.get("b")?.changeRequestOptions, undefined, "the project kept, its checkboxes not");
    const options = { approve: true, draft: false, autoMerge: true, squash: false, deleteSourceBranch: true };
    store.setChangeRequestOptions("b", options);
    assert.deepEqual(new ProjectStore(dir).get("b")?.changeRequestOptions, options, "persisted");
    assert.deepEqual(new ProjectStore(dir).get("a")?.changeRequestOptions, { approve: true }, "of that project alone");
  });
});

describe("a project's environment profile", () => {
  it("is the start profile until one is kept, which an unreadable one is not", () => {
    const dir = tempDir("tet-projects-");
    const pathOf = (name: string): string => path.resolve(path.sep, name);
    fs.writeFileSync(
      path.join(dir, "projects.json"),
      JSON.stringify([
        { id: "a", path: pathOf("a"), name: "a" },
        { id: "b", path: pathOf("b"), name: "b", envProfile: 7 },
      ]),
    );
    const store = new ProjectStore(dir);
    const profiles = (from: ProjectStore): string[] => from.list().map(({ envProfile }) => envProfile);
    assert.deepEqual(profiles(store), [START_PROFILE, START_PROFILE]);
    store.setEnvProfile("b", "work");
    assert.deepEqual(profiles(new ProjectStore(dir)), [START_PROFILE, "work"], "persisted");
    store.setId("b", "c");
    assert.equal(store.get("c")?.envProfile, "work", "kept with a new id");
  });

  it("is stored for the projects from before the profiles, and only for them", () => {
    const dir = tempDir("tet-projects-");
    const file = path.join(dir, "projects.json");
    const written = (): { envProfile?: string }[] => JSON.parse(fs.readFileSync(file, "utf8")) as { envProfile?: string }[];
    const row = (name: string): object => ({ id: name, path: path.resolve(path.sep, name), name });
    fs.writeFileSync(file, JSON.stringify([row("a"), { ...row("b"), envProfile: "work" }]));
    new ProjectStore(dir).storeEnvProfiles();
    assert.deepEqual(
      written().map(({ envProfile }) => envProfile),
      [START_PROFILE, "work"],
    );
    const complete = JSON.stringify(written());
    fs.writeFileSync(file, complete);
    new ProjectStore(dir).storeEnvProfiles();
    assert.equal(fs.readFileSync(file, "utf8"), complete, "not written again");
  });
});

describe("what TET keeps", { skip: PLATFORM.spawnsThroughCmd && "not win32" }, () => {
  const modeOf = (file: string): number => fs.statSync(file).mode & 0o777;

  it("is written for this account alone, a file written before that too", () => {
    const file = path.join(tempDir("tet-modes-"), "environment.json");
    writeJson(file, []);
    assert.equal(modeOf(file), 0o600);
    fs.chmodSync(file, 0o644);
    writeJson(file, []);
    assert.equal(modeOf(file), 0o600);
  });

  it("lies in a folder for this account alone, one that was there before too", () => {
    const fresh = path.join(tempDir("tet-modes-"), "nested", ".tet");
    prepareDataRoot(fresh);
    assert.equal(modeOf(fresh), 0o700);
    const existing = tempDir("tet-modes-");
    fs.chmodSync(existing, 0o755);
    prepareDataRoot(existing);
    assert.equal(modeOf(existing), 0o700);
  });
});

describe("a settings write", () => {
  it("changes the keys it names and no others, down to one prompt", () => {
    const stored = {
      general: { colorScheme: "light", darkTheme: "dark-modern" },
      prompts: { texts: { a: "", b: "theirs" }, commitSuggesters: [{ agentId: "claude", model: "", enabled: true }] },
      notifications: { finished: false, waiting: true },
    };
    assert.deepEqual(withSettings(stored as never, { general: { darkTheme: "dark-slate" }, prompts: { texts: { a: "mine" } as never } }), {
      general: { colorScheme: "light", darkTheme: "dark-slate" },
      prompts: { texts: { a: "mine", b: "theirs" }, commitSuggesters: [{ agentId: "claude", model: "", enabled: true }] },
      notifications: { finished: false, waiting: true },
    });
  });
});
