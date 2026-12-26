import * as assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";
import { resolveProjectRef } from "../../src/main/store/runtime-ref";
import { GitLoginStore } from "../../src/main/git/git-logins";
import { RepositoryManager } from "../../src/main/git/repository";
import { projectDir, worktreeDir, worktreeFolders } from "../../src/main/store/project-dirs";
import {
  addProject,
  addWorktree,
  agentsMovedBy,
  deleteWorktree,
  homesToApply,
  openStoredProjects,
  projectFileChanged,
  projectVariables,
  readProjectId,
  removeMissingProject,
  removeProject,
  resolveStoredIds,
  setProjectEnvProfile,
  syncWorktrees,
  type ProjectDeps,
} from "../../src/main/projects";
import { ProjectStore } from "../../src/main/store/project-store";
import { SbxLocalStore } from "../../src/main/sbx/sbx-local";
import { readCommands, readSbxSettings, writeCommands, writeSbxSettings } from "../../src/main/store/tet-json";
import { agentHomes } from "../../src/main/agents/homes";
import { EnvStore, START_PROFILE } from "../../src/main/store/environment";
import type { TabSessionManager } from "../../src/main/terminals/session-manager";
import type { AgentId } from "../../src/shared/types/agents";
import type { EnvProfileEdit } from "../../src/shared/types/environment";
import { EMPTY_SBX_SETTINGS } from "../../src/shared/types/sbx";
import { refKeyOf, type AddRepositoryResult, type ProjectRef, type ProjectsChange } from "../../src/shared/types/project";
import type { NoticeSeverity } from "../../src/shared/types/app";
import { copyOf, eventually, forkUtilitiesInProcess, git, initRepository, isolateGitConfig, keepEnv, tempDir } from "../helpers";
import { readLocalConfig } from "../../src/main/util/linked-git-dir";

/**
 * projects.ts against the real git and real Repositories, the tab managers faked: a project's id in its
 * git config, the worktrees TET makes under the project's folder, what closing their terminals may
 * leave behind, what a delete and a project's removal take along. electron's `utilityProcess` serves
 * git.ts in this process, as in repository.test.ts.
 */

isolateGitConfig("tet-projects-noglobal");
forkUtilitiesInProcess();

const real = (folder: string): string => fs.realpathSync.native(folder);

/** `git config --local --get tet.id`, or undefined without one. */
function tetId(folder: string): string | undefined {
  const result = spawnSync("git", ["config", "--local", "--get", "tet.id"], { cwd: folder, encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : undefined;
}

/** A repository with a remote; `madeElsewhere` worktrees made with plain git, each on a published branch. */
function repository(madeElsewhere: string[] = []) {
  const root = real(
    copyOf("projects", "tet-projects-", (dir) => {
      const main = path.join(dir, "main");
      git(dir, "init", "-q", "--bare", "--initial-branch=main", "bare");
      git(dir, "init", "-q", "--initial-branch=main", "main");
      git(main, "commit", "-q", "--allow-empty", "-m", "base");
      git(main, "remote", "add", "origin", "../bare");
      git(main, "push", "-q", "-u", "origin", "main");
    }),
  );
  const main = path.join(root, "main");
  const bare = path.join(root, "bare");
  // Absolute, as a worktree elsewhere has no "../bare"; written without a git process.
  const config = path.join(main, ".git", "config");
  fs.writeFileSync(config, fs.readFileSync(config, "utf8").replace("../bare", bare.replace(/\\/g, "/")));
  const elsewhere = real(tempDir("tet-projects-elsewhere-"));
  const at = (name: string): string => path.join(elsewhere, name);
  for (const name of madeElsewhere) {
    git(main, "worktree", "add", "-q", "--relative-paths", "-b", name, at(name));
    git(at(name), "push", "-q", "-u", "origin", name);
  }
  return { main, bare, at };
}

const managers: RepositoryManager[] = [];
after(() => Promise.all(managers.map((manager) => manager.disposeAll())));

/**
 * The deps main.ts hands projects.ts. `onClose` runs as the tabs of the repository or a
 * worktree end — where a quitting agent could still write.
 */
function open(onClose: (ref: ProjectRef) => void = () => undefined) {
  const dataRoot = tempDir("tet-projects-data-");
  const store = new ProjectStore(dataRoot);
  const told: string[] = [];
  const notices: { severity: NoticeSeverity; message: string }[] = [];
  const notice = (severity: NoticeSeverity, message: string): void => {
    notices.push({ severity, message });
  };
  const repositories = new RepositoryManager(dataRoot, new GitLoginStore(dataRoot), {
    onState: () => undefined,
    onNotice: notice,
    onCommandsChanged: (projectId) => told.push(projectId),
    onFilesChanged: () => undefined,
    onFileChanged: () => undefined,
    onMissing: (projectId) => void removeMissingProject(deps, projectId),
  });
  managers.push(repositories);
  const changes: ProjectsChange[] = [];
  const environment = new EnvStore(
    dataRoot,
    () => false,
    (profileId) => store.inEnvProfile(profileId),
    () => undefined,
  );
  /** Per change of a project's profile, the agents whose home moved. */
  const switches: (readonly AgentId[])[] = [];
  /** Per change of SBX that moved an agent's home, those agents. */
  const moves: (readonly AgentId[])[] = [];
  /** The projects taken off the contacts. */
  const contactsForgotten: string[] = [];
  const tabs = {
    profileChanged: async (moved: readonly AgentId[]) => void switches.push(moved),
    homesChanged: async (moved: readonly AgentId[]) => void moves.push(moved),
    sbxSettingsChanged: async () => undefined,
  } as unknown as TabSessionManager;
  const deps: ProjectDeps = {
    store,
    repositories,
    tabManagers: { close: async (ref) => onClose(ref), forProject: () => [tabs] },
    records: { forget: () => undefined },
    sbxLocal: new SbxLocalStore(dataRoot),
    contacts: { forgetProject: async (projectId) => void contactsForgotten.push(projectId) },
    environment,
    openProjectRef: (ref) => void repositories.open(resolveProjectRef(dataRoot, store, ref)),
    dataRoot,
    projectsChanged: (change) => changes.push(change),
    commandsChanged: () => undefined,
    notice,
  };
  /** Adds the repository and waits for its repository's first read. */
  const add = async (folder: string): Promise<string> => {
    const added = done(await addProject(deps, folder));
    await repositories.get({ projectId: added.project.id })!.refresh();
    return added.project.id;
  };
  return { deps, store, repositories, environment, switches, moves, changes, told, notices, dataRoot, add, contactsForgotten };
}

/** What an add answered, failing the test where it was refused. */
function done(result: AddRepositoryResult): Extract<AddRepositoryResult, { ok: true }> {
  assert.ok(result.ok, result.ok ? undefined : result.error);
  return result;
}

/** What an add refused, failing the test where it added. */
function refused(result: AddRepositoryResult): Extract<AddRepositoryResult, { ok: false }> {
  assert.ok(!result.ok, "added");
  return result;
}

const remoteHas = (bare: string, branch: string): boolean => git(bare, "branch", "--list", branch) !== "";

describe("a project added", () => {
  it("takes its id from the repository's git config, writing one where there is none", async () => {
    const repo = repository();
    const { deps, store, changes, add } = open();
    const id = await add(repo.main);
    assert.equal(tetId(repo.main), id);
    assert.deepEqual(changes, [{ added: [{ projectId: id }], show: { projectId: id } }]);
    // Removed and added again, by this TET or another: the same id as long as the config keeps it.
    store.remove(id);
    assert.equal(done(await addProject(deps, repo.main)).project.id, id);
  });

  it("is the same project when added again", async () => {
    const repo = repository();
    const { deps, store, add } = open();
    const id = await add(repo.main);
    assert.equal(done(await addProject(deps, repo.main)).project.id, id);
    assert.equal(store.list().length, 1);
  });

  it("is refused where the folder lies inside a repository, with no offer to initialize it", async () => {
    const repo = repository();
    const { deps, store } = open();
    fs.mkdirSync(path.join(repo.main, "sub"));
    const added = refused(await addProject(deps, path.join(repo.main, "sub")));
    assert.equal(added.notRepository, undefined);
    assert.match(added.error, /inside the repository/);
    assert.equal(store.list().length, 0);
  });

  it("is refused where the folder is missing, with an offer to initialize it", async () => {
    const { deps, store } = open();
    const added = refused(await addProject(deps, path.join(real(tempDir("tet-projects-missing-")), "missing")));
    assert.equal(added.notRepository, true);
    assert.equal(store.list().length, 0);
  });

  it("gets a new id where it is a copy of a project open elsewhere", async () => {
    const repo = repository();
    const { add } = open();
    const id = await add(repo.main);
    const copy = path.join(real(tempDir("tet-projects-copy-")), "copy");
    fs.cpSync(repo.main, copy, { recursive: true });
    const copied = await add(copy);
    assert.notEqual(copied, id);
    assert.equal(tetId(copy), copied, "written over the copied one");
    assert.equal(tetId(repo.main), id, "the original keeps its own");
  });

  it("takes at start the id its repository holds, and keeps the stored one where git cannot answer", async () => {
    const repo = repository();
    const { store } = open();
    const held = randomUUID();
    git(repo.main, "config", "tet.id", held);
    store.add(repo.main, randomUUID(), START_PROFILE);
    const gone = path.join(os.tmpdir(), `tet-projects-gone-${randomUUID()}`);
    const kept = store.add(gone, randomUUID(), START_PROFILE).id;
    await resolveStoredIds({ store, notice: () => undefined });
    assert.deepEqual(
      store.list().map((project) => project.id),
      [held, kept],
    );
  });

  it("is refused with a broken tet.json, and held at start with all it keeps until added again", async () => {
    const repo = repository();
    const { deps, store, dataRoot, add } = open();
    const tetJson = path.join(repo.main, "tet.json");
    fs.writeFileSync(tetJson, "{ not json");
    assert.match(refused(await addProject(deps, repo.main)).error, /was not added: tet\.json is not valid JSON/);
    assert.deepEqual(store.list(), []);
    fs.writeFileSync(tetJson, "{}");
    const id = await add(repo.main);

    // The next start, the file broken meanwhile.
    fs.writeFileSync(tetJson, "{ not json");
    const notices: string[] = [];
    const later = { ...deps, store: new ProjectStore(dataRoot), notice: (_severity: string, message: string) => notices.push(message) };
    await openStoredProjects(later, null);
    assert.deepEqual(later.store.list(), [], "not opened");
    assert.match(notices.join("\n"), /was not opened: tet\.json is not valid JSON/);
    assert.deepEqual(
      new ProjectStore(dataRoot).all().map((project) => project.id),
      [id],
      "still stored",
    );
    fs.writeFileSync(tetJson, "{}");
    assert.equal(done(await addProject(later, repo.main)).project.id, id, "added again, it is the same project");
    assert.deepEqual(
      later.store.list().map((project) => project.id),
      [id],
    );
  });

  it("refuses a folder that is no git repository", async () => {
    const { deps, store } = open();
    const plain = tempDir("tet-projects-plain-");
    const result = refused(await addProject(deps, plain));
    assert.match(result.error, /is not a git repository/);
    assert.deepEqual(store.list(), []);
  });

  it("opens a worktree's folder as its project, listing a worktree made elsewhere without a key", async () => {
    const repo = repository(["picked"]);
    const { deps, store, repositories } = open();
    const added = done(await addProject(deps, repo.at("picked")));
    assert.equal(added.project.path, repo.main);
    assert.equal(added.worktree, undefined, "one made elsewhere is never opened");
    const id = added.project.id;
    syncWorktrees(deps, id, await repositories.get({ projectId: id })!.refresh());
    assert.deepEqual(store.get(id)?.worktrees, [{ path: repo.at("picked"), branch: "picked", key: undefined }]);
  });
});

describe("a project's environment profile", () => {
  const START: EnvProfileEdit = { id: START_PROFILE, name: "Standard", isDefault: true, variables: [] };
  const work = (home: string): EnvProfileEdit => ({
    name: "Work",
    isDefault: false,
    variables: [
      { name: "CODEX_HOME", value: home },
      { name: "STRIPE_KEY", value: "sk" },
    ],
  });
  /** Agents' homes the machine may set, out of the way. */
  keepEnv("CLAUDE_CONFIG_DIR", "CODEX_HOME", "PI_CODING_AGENT_DIR");
  before(() => {
    for (const name of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "PI_CODING_AGENT_DIR"]) {
      delete process.env[name];
    }
  });

  it("is the default when it is added, and no later default changes it", async () => {
    const { deps, store, environment, add } = open();
    const home = tempDir("tet-home-");
    const first = await add(repository().main);
    assert.equal(store.get(first)?.envProfile, START_PROFILE);
    await environment.edit(
      [
        { ...START, isDefault: false },
        { ...work(home), isDefault: true },
      ],
      false,
    );
    const workId = environment.profile().id;
    const second = await add(repository().main);
    assert.deepEqual(
      [first, second].map((id) => store.get(id)?.envProfile),
      [START_PROFILE, workId],
    );
    assert.deepEqual([agentHomes(first), agentHomes(second)], [{}, { CODEX_HOME: home }]);
    // One stored before profiles names none.
    const file = path.join(deps.dataRoot, "projects.json");
    const rows = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>[];
    fs.writeFileSync(file, JSON.stringify(rows.map((row) => ({ ...row, envProfile: undefined }))));
    assert.deepEqual(
      new ProjectStore(deps.dataRoot).list().map(({ envProfile }) => envProfile),
      [START_PROFILE, START_PROFILE],
    );
  });

  it("is switched with its homes, telling the tabs which agents moved, back to the default folder too", async () => {
    const { deps, store, environment, switches, changes, add } = open();
    const home = tempDir("tet-home-");
    const id = await add(repository().main);
    await environment.edit(
      [START, work(home), { name: "Token", isDefault: false, variables: [{ name: "STRIPE_KEY", value: "t" }] }],
      false,
    );
    const [, workId, tokenId] = environment.profiles().map((profile) => profile.id);

    assert.deepEqual(await agentsMovedBy(deps, id, workId), ["codex"]);
    assert.deepEqual(await agentsMovedBy(deps, id, tokenId), []);
    assert.deepEqual(agentHomes(id), {}, "asking moves none");

    assert.deepEqual(await setProjectEnvProfile(deps, id, workId), { ok: true });
    assert.equal(store.get(id)?.envProfile, workId);
    assert.deepEqual(agentHomes(id), { CODEX_HOME: home });
    assert.deepEqual(changes.at(-1), {}, "the window reads the project anew");
    assert.deepEqual(await agentsMovedBy(deps, id, tokenId), ["codex"]);
    await setProjectEnvProfile(deps, id, tokenId);
    assert.deepEqual(agentHomes(id), {});
    await setProjectEnvProfile(deps, id, START_PROFILE);
    assert.deepEqual(switches, [["codex"], ["codex"], []]);
  });

  it("stays, with everything else, where the switch is refused", async () => {
    const { deps, store, environment, switches, dataRoot, add } = open();
    const id = await add(repository().main);
    await environment.edit([START, work(tempDir("tet-home-"))], false);
    const workId = environment.profiles()[1].id;
    assert.deepEqual(await setProjectEnvProfile(deps, id, "gone"), { ok: false, error: "The profile was deleted meanwhile" });
    assert.equal((await setProjectEnvProfile(deps, "gone", workId)).ok, false);
    const file = path.join(dataRoot, "projects.json");
    fs.rmSync(file);
    // A folder where the file goes: no platform renames a file over it.
    fs.mkdirSync(file);
    const refusal = await setProjectEnvProfile(deps, id, workId);
    assert.ok(!refusal.ok);
    assert.match(refusal.error, /profile could not be changed/);
    assert.deepEqual([store.get(id)?.envProfile, agentHomes(id), switches], [START_PROFILE, {}, []]);
  });

  it("is not deleted under a project, one held at the start counting too", async () => {
    const { deps, store, environment, add } = open();
    const id = await add(repository().main);
    await environment.edit([START, work(tempDir("tet-home-"))], false);
    const workId = environment.profiles()[1].id;
    await setProjectEnvProfile(deps, id, workId);
    store.hold(id);
    await assert.rejects(environment.edit([START], false), /Work cannot be deleted: .* uses it/);
  });

  it("is none while SBX is enabled, and its own again once it is not", async () => {
    const { deps, environment, switches, moves, add } = open();
    const home = tempDir("tet-home-");
    const { main } = repository();
    const id = await add(main);
    await environment.edit([START, work(home)], false);
    const workId = environment.profiles()[1].id;
    await setProjectEnvProfile(deps, id, workId);
    const enable = async (enabled: boolean): Promise<void> => {
      await writeSbxSettings(main, { ...EMPTY_SBX_SETTINGS, enabled });
      await projectFileChanged(deps, id);
    };

    await enable(true);
    assert.deepEqual(await projectVariables(deps, id), {});
    await eventually("the homes moved", () => moves.length === 1);
    assert.deepEqual([agentHomes(id), moves, environment.profiles()[1].projects], [{}, [["codex"]], []]);
    assert.deepEqual(await homesToApply(deps), []);
    const refusal = await setProjectEnvProfile(deps, id, START_PROFILE);
    assert.ok(!refusal.ok);
    assert.match(refusal.error, /no environment profile while SBX is enabled/);

    await enable(false);
    assert.deepEqual(await projectVariables(deps, id), { CODEX_HOME: home, STRIPE_KEY: "sk" });
    await eventually("the homes are back", () => moves.length === 2);
    assert.deepEqual(agentHomes(id), { CODEX_HOME: home });
    assert.equal(switches.length, 1, "nothing is restarted for it");
  });

  it("is none for a project added with SBX enabled", async () => {
    const { deps, environment } = open();
    await environment.edit(
      [
        { ...START, isDefault: false },
        { ...work(tempDir("tet-home-")), isDefault: true },
      ],
      false,
    );
    const { main } = repository();
    await writeSbxSettings(main, { ...EMPTY_SBX_SETTINGS, enabled: true });
    const { project } = done(await addProject(deps, main));
    assert.deepEqual([project.sandboxed, await projectVariables(deps, project.id), agentHomes(project.id)], [true, {}, {}]);
  });

  it("whose home is edited waits to be applied, to the projects running in it alone", async () => {
    const { deps, environment, switches, add } = open();
    const first = tempDir("tet-home-");
    const second = tempDir("tet-home-");
    const id = await add(repository().main);
    await add(repository().main);
    await environment.edit([START, work(first)], false);
    const workId = environment.profiles()[1].id;
    await setProjectEnvProfile(deps, id, workId);
    assert.deepEqual(await homesToApply(deps), []);

    const variables = [
      { name: "CODEX_HOME", from: "CODEX_HOME", value: second },
      { name: "STRIPE_KEY", from: "STRIPE_KEY" },
    ];
    await environment.edit([START, { ...work(second), id: workId, variables }], false);
    assert.deepEqual(agentHomes(id), { CODEX_HOME: first }, "until applied");
    assert.deepEqual(
      (await homesToApply(deps)).map(({ projectId, profileId }) => ({ projectId, profileId })),
      [{ projectId: id, profileId: workId }],
    );
    await setProjectEnvProfile(deps, id, workId);
    assert.deepEqual(agentHomes(id), { CODEX_HOME: second });
    assert.deepEqual(switches.at(-1), ["codex"]);
    assert.deepEqual(await homesToApply(deps), []);
  });
});

describe("a worktree TET makes", () => {
  it("lies under the project's folder, named by its key, its branch at the default branch with its base", async () => {
    const repo = repository();
    const { deps, store, changes, dataRoot, add } = open();
    const id = await add(repo.main);
    const added = done(await addWorktree(deps, id, "feature"));
    assert.ok(added.worktree);
    const ref = { projectId: id, worktree: added.worktree };
    const files = worktreeDir(dataRoot, id, added.worktree);
    assert.equal(real(files), files, "in on-disk spelling, as git lists it");
    assert.equal(git(files, "branch", "--show-current"), "feature");
    assert.equal(git(repo.main, "config", "branch.feature.base"), "main");
    assert.deepEqual(store.get(id)?.worktrees, [{ key: added.worktree, path: files, branch: "feature" }]);
    assert.deepEqual(changes.at(-1), { added: [ref], show: ref });
    assert.equal(tetId(files), id, "a worktree reads its project's id");
  });

  it("keeps its folder when renamed: the branch alone changes", async () => {
    const repo = repository();
    const { deps, store, repositories, dataRoot, add } = open();
    const id = await add(repo.main);
    const key = done(await addWorktree(deps, id, "before")).worktree!;
    const main = repositories.get({ projectId: id })!;
    assert.deepEqual(await main.renameBranch("before", "after"), { ok: true });
    syncWorktrees(deps, id, main.getState());
    const files = worktreeDir(dataRoot, id, key);
    assert.deepEqual(store.get(id)?.worktrees, [{ key, path: files, branch: "after" }]);
    assert.equal(git(files, "branch", "--show-current"), "after");
  });

  it("is deleted with its folder, TET's data of it, its branch and the upstream it was asked to", async () => {
    const repo = repository();
    const { deps, store, repositories, changes, dataRoot, add } = open();
    const id = await add(repo.main);
    const key = done(await addWorktree(deps, id, "target")).worktree!;
    const ref = { projectId: id, worktree: key };
    const files = worktreeDir(dataRoot, id, key);
    git(files, "push", "-q", "-u", "origin", "target");
    // What the watcher reads in the app: the upstream the delete takes along.
    await repositories.get({ projectId: id })!.refresh();
    const result = await deleteWorktree(deps, ref, { force: false, onRemote: true });
    assert.deepEqual(result, { ok: true });
    assert.ok(worktreeFolders(dataRoot, id, key).every((folder) => !fs.existsSync(folder)));
    assert.equal(git(repo.main, "branch", "--list", "target"), "", "the branch went with it");
    assert.ok(!remoteHas(repo.bare, "target"), "and its upstream, as asked");
    assert.deepEqual(store.get(id)?.worktrees, []);
    assert.deepEqual(changes.at(-1), { removed: [ref] });
    // Refreshed by the repository's own action slot, not left for the watcher.
    assert.ok(
      !repositories
        .get({ projectId: id })!
        .getState()
        .worktrees.some((worktree) => worktree.branch === "target"),
    );
  });

  it("is refused up front while another command runs in its repository, and runs once it is done", async () => {
    const repo = repository();
    const closed: ProjectRef[] = [];
    const { deps, repositories, changes, dataRoot, add } = open((ref) => closed.push(ref));
    const id = await add(repo.main);
    const key = done(await addWorktree(deps, id, "held")).worktree!;
    const seen = changes.length;
    // As a push running in the repository.
    let release: () => void = () => undefined;
    const other = repositories
      .get({ projectId: id })!
      .exclusive(() => new Promise<{ ok: true }>((resolve) => (release = () => resolve({ ok: true }))));
    const ref = { projectId: id, worktree: key };
    const refused = await deleteWorktree(deps, ref, { force: true, onRemote: false });
    assert.equal(refused.ok, false);
    assert.match(refused.error ?? "", /already running/);
    assert.deepEqual(closed, [], "no terminal closed for a command that could not run");
    assert.equal(changes.length, seen);
    assert.ok(fs.existsSync(worktreeDir(dataRoot, id, key)));
    release();
    assert.deepEqual(await other, { ok: true });
    assert.deepEqual(await deleteWorktree(deps, ref, { force: true, onRemote: false }), { ok: true });
  });

  it("is asked about again when written to while its terminals close, not refused by git after", async () => {
    const repo = repository();
    let dataRoot = "";
    let key = "";
    // As an agent saving its work on its way out.
    const opened = open((ref) => {
      if (ref.worktree === key) {
        fs.writeFileSync(path.join(worktreeDir(dataRoot, ref.projectId, key), "late.txt"), "late\n");
      }
    });
    dataRoot = opened.dataRoot;
    const id = await opened.add(repo.main);
    key = done(await addWorktree(opened.deps, id, "busy")).worktree!;
    const ref = { projectId: id, worktree: key };
    const result = await deleteWorktree(opened.deps, ref, { force: false, onRemote: false });
    assert.deepEqual(result, { ok: false, needsConfirmation: "uncommitted" });
    assert.ok(fs.existsSync(path.join(worktreeDir(dataRoot, id, key), "late.txt")), "nothing deleted without the question");
    assert.deepEqual(await deleteWorktree(opened.deps, ref, { force: true, onRemote: false }), { ok: true });
  });

  it("is only one TET made: another is not found", async () => {
    const repo = repository(["elsewhere"]);
    const { deps, add } = open();
    const id = await add(repo.main);
    const result = await deleteWorktree(deps, { projectId: id, worktree: "nope" }, { force: true, onRemote: false });
    assert.deepEqual(result, { ok: false, error: "Worktree not found" });
    assert.ok(fs.existsSync(repo.at("elsewhere")));
  });
});

describe("a project removed", () => {
  it("leaves Projects when its repository is deleted outside TET, with one notice and its data cleaned up", async () => {
    const repo = repository();
    const closed: ProjectRef[] = [];
    const { deps, store, repositories, changes, notices, dataRoot, add } = open((ref) => closed.push(ref));
    const id = await add(repo.main);
    const key = done(await addWorktree(deps, id, "own")).worktree!;
    const ref = { projectId: id, worktree: key };
    await repositories.get(ref)!.refresh();
    deps.sbxLocal.restore(id, { environment: { TOKEN: "encrypted" } });
    fs.rmSync(repo.main, { recursive: true, force: true });

    await eventually("the missing project cleaned up", () => notices.some((notice) => notice.severity === "info"), 5000);
    assert.deepEqual(store.list(), []);
    assert.deepEqual(new ProjectStore(dataRoot).all(), [], "removed from the saved list too");
    assert.deepEqual(changes.at(-1), { removed: [{ projectId: id }, ref] });
    assert.deepEqual(closed, [{ projectId: id }, ref]);
    assert.equal(repositories.get({ projectId: id }), undefined);
    assert.equal(repositories.get(ref), undefined);
    assert.equal(fs.existsSync(projectDir(dataRoot, id)), false);
    assert.deepEqual(deps.sbxLocal.encrypted(id), { environment: {} });
    assert.deepEqual(notices, [
      {
        severity: "info",
        message: `${path.basename(repo.main)} was removed. Repository folder no longer exists`,
      },
    ]);
    await removeMissingProject(deps, id);
    assert.equal(notices.length, 1, "a later report does not announce it again");
  });

  it("drops a repository deleted while TET was closed before opening its tabs", async () => {
    const repo = repository();
    const { deps, store, repositories, notices, dataRoot, add } = open();
    const id = await add(repo.main);
    fs.mkdirSync(path.join(projectDir(dataRoot, id), "drops"), { recursive: true });
    await repositories.close({ projectId: id });
    fs.rmSync(repo.main, { recursive: true, force: true });
    const opened: ProjectRef[] = [];

    await openStoredProjects({ ...deps, openProjectRef: (ref) => opened.push(ref) }, null);
    assert.deepEqual(opened, []);
    assert.deepEqual(store.list(), []);
    assert.deepEqual(new ProjectStore(dataRoot).all(), []);
    assert.equal(fs.existsSync(projectDir(dataRoot, id)), false);
    assert.equal(notices.length, 1);
    assert.equal(notices[0].severity, "info");
    assert.match(notices[0].message, /Repository folder no longer exists$/);
  });

  it("opens the one the window will show first, the others after it", async () => {
    const { deps, add } = open();
    const first = { projectId: await add(repository().main) };
    const second = { projectId: await add(repository().main) };
    const openedFor = async (activeRefKey: string | null) => {
      const opened: [ProjectRef, ProjectRef | undefined][] = [];
      await openStoredProjects({ ...deps, openProjectRef: (ref, after) => opened.push([ref, after]) }, activeRefKey);
      return opened;
    };
    assert.deepEqual(await openedFor(refKeyOf(second)), [
      [second, undefined],
      [first, second],
    ]);
    assert.deepEqual(await openedFor("gone"), [
      [first, undefined],
      [second, first],
    ]);
  });

  it("keeps an existing folder when git fails", async () => {
    const repo = repository();
    const { deps, store, repositories, notices, dataRoot, add } = open();
    const id = await add(repo.main);
    fs.rmSync(path.join(repo.main, ".git"), { recursive: true, force: true });
    await repositories.get({ projectId: id })!.refresh();
    await removeMissingProject(deps, id);
    assert.ok(store.get(id));
    assert.equal(new ProjectStore(dataRoot).all().length, 1);
    assert.ok(notices.some((notice) => notice.severity === "error"));
    assert.ok(notices.every((notice) => notice.severity !== "info"));
  });

  it("keeps its data and reports the failure when removing it from the saved list fails", async () => {
    const repo = repository();
    const { deps, store, repositories, notices, dataRoot, add } = open();
    const id = await add(repo.main);
    await repositories.close({ projectId: id });
    const data = path.join(projectDir(dataRoot, id), "drops");
    fs.mkdirSync(data, { recursive: true });
    fs.unlinkSync(path.join(dataRoot, "projects.json"));
    fs.mkdirSync(path.join(dataRoot, "projects.json"));
    fs.rmSync(repo.main, { recursive: true, force: true });
    await removeMissingProject(deps, id);
    assert.ok(store.get(id));
    assert.ok(fs.existsSync(data));
    assert.equal(notices.length, 1);
    assert.equal(notices[0].severity, "error");
    assert.match(notices[0].message, /could not be removed/);
  });

  it("takes its worktrees with their branches, TET's folder of it and its id; the rest stays", async () => {
    const repo = repository(["foreign"]);
    const { deps, store, changes, dataRoot, add, contactsForgotten } = open();
    const id = await add(repo.main);
    const key = done(await addWorktree(deps, id, "own")).worktree!;
    deps.sbxLocal.restore(id, { environment: { TOKEN: "encrypted" } });
    assert.deepEqual(await removeProject(deps, id), { ok: true });
    assert.ok(!fs.existsSync(worktreeDir(dataRoot, id, key)));
    assert.equal(git(repo.main, "branch", "--list", "own"), "", "its branch went with it");
    assert.ok(!fs.existsSync(projectDir(dataRoot, id)));
    assert.equal(tetId(repo.main), undefined);
    assert.deepEqual(deps.sbxLocal.encrypted(id), { environment: {} });
    assert.deepEqual(contactsForgotten, [id], "and the contacts forget it");
    assert.deepEqual(store.list(), []);
    assert.deepEqual(changes.slice(-2), [{ removed: [{ projectId: id, worktree: key }] }, { removed: [{ projectId: id }] }]);
    assert.ok(fs.existsSync(repo.main), "the repository's folder stays");
    assert.ok(fs.existsSync(repo.at("foreign")), "and a worktree made elsewhere");
    assert.equal(git(repo.main, "branch", "--list", "--format=%(refname:short)", "foreign"), "foreign");
  });

  it("stops, the project left open, where a worktree cannot go", async () => {
    const repo = repository();
    const { deps, store, repositories, add } = open();
    const id = await add(repo.main);
    await addWorktree(deps, id, "kept");
    let release: () => void = () => undefined;
    const other = repositories
      .get({ projectId: id })!
      .exclusive(() => new Promise<{ ok: true }>((resolve) => (release = () => resolve({ ok: true }))));
    const result = await removeProject(deps, id);
    assert.equal(result.ok, false);
    assert.match(result.error ?? "", /already running/);
    assert.ok(store.get(id));
    assert.equal(tetId(repo.main), id);
    release();
    await other;
  });
});

describe("a project's tet.json written", () => {
  /** `open`'s deps recording what the window and each repository's or worktree's manager hear. */
  const listening = (deps: ProjectDeps, managers = 1) => {
    const commands: unknown[] = [];
    const sbx: boolean[] = [];
    const heard: ProjectDeps = {
      ...deps,
      commandsChanged: (projectId, written) => commands.push({ projectId, written }),
      tabManagers: {
        ...deps.tabManagers,
        forProject: () =>
          Array.from({ length: managers }, () => ({
            sbxSettingsChanged: (enabled: boolean) => {
              sbx.push(enabled);
              return Promise.resolve();
            },
          })) as unknown as ReturnType<ProjectDeps["tabManagers"]["forProject"]>,
      },
    };
    return { heard, commands, sbx };
  };

  it("tells the window its commands and every repository and worktree whether SBX is enabled", async () => {
    const repo = repository();
    const { deps, store, changes, add, notices } = open();
    const projectId = await add(repo.main);
    fs.writeFileSync(path.join(repo.main, "tet.json"), JSON.stringify({ commands: ["npm test"], sbx: { enabled: true } }));
    const { heard, commands, sbx } = listening(deps, 2);
    await projectFileChanged(heard, projectId);
    assert.deepEqual(commands, [{ projectId, written: [{ command: "npm test" }] }]);
    assert.deepEqual([store.get(projectId)?.sandboxed, changes.at(-1)], [true, {}]);
    assert.deepEqual(sbx, [true, true]);
    assert.deepEqual(notices, []);
  });

  it("says so where it was written broken", async () => {
    const repo = repository();
    const { deps, add, notices } = open();
    const projectId = await add(repo.main);
    fs.writeFileSync(path.join(repo.main, "tet.json"), "{");
    await projectFileChanged(listening(deps).heard, projectId);
    assert.equal(notices.length, 1);
    assert.equal(notices[0]?.severity, "warning");
    assert.match(notices[0]?.message ?? "", /keeps its last readable tet\.json until it is fixed/);
  });

  it("tells nobody of a project that is gone", async () => {
    const { deps, notices } = open();
    const { heard, commands, sbx } = listening(deps);
    await projectFileChanged(heard, "gone");
    assert.deepEqual([commands, sbx, notices], [[], [], []]);
  });
});

describe("a worktree's tet.json", () => {
  it("is its project's, read without the ports and never written from the worktree", async () => {
    const repo = repository(["inherits"]);
    const worktree = repo.at("inherits");
    const ports = [{ host: "3000", container: "3000" }];
    fs.writeFileSync(
      path.join(repo.main, "tet.json"),
      JSON.stringify({ commands: ["npm test"], sbx: { enabled: true, hosts: ["example.com"], ports } }),
    );
    fs.writeFileSync(path.join(worktree, "tet.json"), JSON.stringify({ commands: ["its own copy"] }));
    assert.deepEqual(await readCommands(worktree), [{ command: "npm test" }]);
    const config = await readSbxSettings(worktree);
    assert.equal(config.enabled, true);
    assert.deepEqual(config.hosts, ["example.com"]);
    assert.deepEqual(config.ports, [], "a port reaches the repository's sandbox alone");
    assert.deepEqual((await readSbxSettings(repo.main)).ports, ports);
    await assert.rejects(writeCommands(worktree, []), /takes its settings from/);
    assert.deepEqual(await readCommands(repo.main), [{ command: "npm test" }], "left as it was");
  });

  it("tells the project once when the repository's changes, and not for a worktree's own", async () => {
    const repo = repository();
    const { deps, told, dataRoot, repositories, add } = open();
    const id = await add(repo.main);
    const key = done(await addWorktree(deps, id, "told")).worktree!;
    await repositories.get({ projectId: id, worktree: key })!.refresh();
    fs.writeFileSync(path.join(worktreeDir(dataRoot, id, key), "tet.json"), JSON.stringify({ commands: ["ignored"] }));
    fs.writeFileSync(path.join(repo.main, "tet.json"), JSON.stringify({ commands: ["npm test"] }));
    await eventually("told", () => told.includes(id));
    assert.ok(told.every((projectId) => projectId === id));
  });
});

describe("a project's id, read off its git config", () => {
  const ID = "0b6c1e1e-6a8f-4f5e-9a51-3c1f2b7d9e10";

  it("is what git wrote, in the repository and in a linked worktree", async () => {
    const dir = initRepository("tet-project-id-");
    assert.equal(await readProjectId(dir), undefined);
    git(dir, "config", "--local", "tet.id", ID.toUpperCase());
    assert.equal(await readProjectId(dir), ID);
    const worktree = path.join(tempDir("tet-project-id-wt-"), "wt");
    git(dir, "worktree", "add", "-q", "-b", "wt", worktree);
    assert.equal(await readProjectId(worktree), ID);
    git(dir, "config", "--local", "tet.id", "not-a-uuid");
    assert.equal(await readProjectId(dir), undefined);
    await assert.rejects(readProjectId(tempDir("tet-project-id-none-")));
  });

  it("is read as git reads the file", async () => {
    const dir = initRepository("tet-project-id-syntax-");
    fs.appendFileSync(
      path.join(dir, ".git", "config"),
      [
        '[tet "sub"]',
        "\tid = subsection",
        "; a comment",
        "[TeT]",
        '\tID = "a#b" # cut',
        "[other] id = other",
        '[tet] id = "last\\"quoted" ; cut',
        "",
      ].join("\r\n"),
    );
    assert.equal(await readLocalConfig(dir, "tet", "id"), git(dir, "config", "--local", "--get", "tet.id"));
    assert.equal(await readLocalConfig(dir, "tet", "missing"), undefined);
  });
});
