import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { errorMessage, failure } from "../shared/errors";
import { agentsMoved, homesOf, removeAllSessions } from "./agents";
import { agentHomes, setAgentHomes, type AgentHomes } from "./agents/homes";
import type { ActionResult } from "../shared/types/action";
import type { AgentId } from "../shared/types/agents";
import type { EnvProfileChange } from "../shared/types/environment";
import { worktreeBase, WORKTREES_NEED_GIT, worktreesSupported } from "../shared/types/git";
import { projectRef, projectRefsOf, refKeyOf, worktreeOf } from "../shared/types/project";
import type { NoticeSeverity } from "../shared/types/app";
import type { GitActionResult, GitCommandResult, RepositoryState } from "../shared/types/git";
import type { AddRepositoryResult, Project, ProjectCommand, ProjectRef, ProjectsChange, ProjectWorktree } from "../shared/types/project";
import type { ControlRecords } from "./ctl/ctl-records";
import { git } from "./git/git-client";
import { readHeadBranch, readLocalConfig, readRepositoryPath } from "./util/linked-git-dir";
import type { RepositoryManager } from "./git/repository";
import { inTurn } from "./util/async";
import { logFailure } from "./util/json-file";
import { onDisk } from "./util/path-inside";
import { forgetArchived } from "./store/archive";
import { dropCachedLinks, forgetSessionLinksAt } from "./store/session-links";
import { newWorktreeKey, projectDir, worktreeDir, worktreeFolders, worktreeKeyOf } from "./store/project-dirs";
import { removeRefSandboxes } from "./sbx/sbx";
import { releaseDropped } from "./sbx/sbx-mounts";
import type { SbxLocalStore } from "./sbx/sbx-local";
import type { Contacts } from "./contacts/contacts";
import { PROFILE_DELETED, type EnvStore } from "./store/environment";
import type { ProjectStore } from "./store/project-store";
import type { SessionManagerRegistry } from "./terminals/session-registry";
import { notOpenMessage, PROJECT_NOT_FOUND } from "./store/runtime-ref";
import { readChanged, tetJsonProblem } from "./store/tet-json";
import { logError } from "./util/error-log";
import { directoryMissing } from "./util/watch-dir";

/** What opening and closing projects and their worktrees takes — the same singletons ipc/ holds. */
export interface ProjectDeps {
  store: ProjectStore;
  repositories: RepositoryManager;
  /** What closing a repository or worktree takes of them. */
  tabManagers: Pick<SessionManagerRegistry, "close" | "forProject">;
  records: Pick<ControlRecords, "forget">;
  sbxLocal: SbxLocalStore;
  /** The contacts, which a removed project is taken off. */
  contacts: Pick<Contacts, "forgetProject">;
  /** The environment profiles, one of which a project runs in (`Project.envProfile`). */
  environment: Pick<EnvStore, "profile" | "profiles" | "values">;
  /** Starts the git and terminals of the repository or a worktree; its project is the store's. With
   *  `first`, they read once that one's have. */
  openProjectRef: (ref: ProjectRef, first?: ProjectRef) => void;
  /** TET's data folder (data-root.ts), holding each project's (project-dirs.ts). */
  dataRoot: string;
  /** Tells the window, as the control channel does. */
  projectsChanged: (change: ProjectsChange) => void;
  /** Tells the window what a project's tet.json says now. */
  commandsChanged: (projectId: string, commands: ProjectCommand[]) => void;
  /** What changed or went wrong with nobody asking. */
  notice: (severity: NoticeSeverity, message: string) => void;
}

/**
 * One change to the projects at a time — an add, a removal, a new worktree: two adds of one folder
 * would each mint an id, and an add meeting a removal of the same folder would have its id unset and
 * its folder deleted underneath it.
 */
const changes = new Map<string, Promise<unknown>>();
/** The one key under `changes`: every change waits on every other. */
const CHANGE = "projects";

/**
 * Opens a repository as a project, shared by the add-repository dialog (`projects:open`, clone,
 * create) and the control channel, and tells the window (`projectsChanged`), as every change to the
 * list here does: the window keeps no list of its own, so both transports lead to one behaviour.
 * A worktree's folder opens its repository's project, and — one TET made — shows that worktree.
 */
export function addProject(deps: ProjectDeps, directory: string): Promise<AddRepositoryResult> {
  return inTurn(changes, CHANGE, () => addNow(deps, directory));
}

async function addNow(deps: ProjectDeps, directory: string): Promise<AddRepositoryResult> {
  const { store, dataRoot } = deps;
  const stat = await fs.promises.stat(directory).catch((error: unknown) => (error as NodeJS.ErrnoException).code);
  // A missing folder is offered for initializing as well: `git init` creates it.
  if (stat === "ENOENT") {
    return { ok: false, error: `${directory} does not exist`, notRepository: true };
  }
  if (typeof stat !== "object" || !stat.isDirectory()) {
    return { ok: false, error: `${directory} is not a folder` };
  }
  // Only the folder itself counts: one inside a repository is no repository of its own.
  let root: string | undefined;
  try {
    root = await git.resolveRoot(directory);
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
  if (root === undefined) {
    return { ok: false, error: `${directory} is not a git repository`, notRepository: true };
  }
  const rootOnDisk = onDisk(root);
  if (rootOnDisk !== onDisk(directory)) {
    return { ok: false, error: `${directory} lies inside the repository ${rootOnDisk}: add that folder instead` };
  }
  const repositoryPath = readRepositoryPath(root) ?? rootOnDisk;
  let project = store.list().find((entry) => entry.path === repositoryPath);
  const added: ProjectRef[] = [];
  if (!project) {
    // A project opens only with a tet.json it can use (openStoredProjects).
    const problem = await tetJsonProblem(repositoryPath);
    if (problem !== undefined) {
      return { ok: false, error: `${path.basename(repositoryPath)} was not added: ${problem}` };
    }
    // One held at the start comes back as it was, worktrees and sessions alike.
    project = store.release(repositoryPath);
    if (!project) {
      let stored: string | undefined;
      try {
        stored = await readProjectId(repositoryPath);
      } catch (error) {
        return { ok: false, error: `${repositoryPath}'s git config could not be read: ${errorMessage(error)}` };
      }
      const id = await resolveProjectId(deps, repositoryPath, stored);
      try {
        project = store.add(repositoryPath, id, deps.environment.profile().id);
      } catch (error) {
        return { ok: false, error: `${path.basename(repositoryPath)} could not be added: ${errorMessage(error)}` };
      }
    }
    project = await applyProjectFile(deps, project);
    added.push(...projectRefsOf(project));
    added.forEach((ref) => deps.openProjectRef(ref));
  }
  const worktree = worktreeKeyOf(dataRoot, project.id, rootOnDisk);
  deps.projectsChanged({ added, show: projectRef(project.id, worktree) });
  return { ok: true, project, worktree };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The repository's project id, `tet.id` in its own config (a linked worktree reads the repository's,
 * which is the point), read off the file: starting git once per project would hold the start.
 * Undefined where it has none, or none valid; rejects where the file cannot be read (the folder
 * gone): no answer is not "none", which would replace it.
 */
export async function readProjectId(repositoryPath: string): Promise<string | undefined> {
  const id = (await readLocalConfig(repositoryPath, "tet", "id")) ?? "";
  return UUID.test(id) ? id.toLowerCase() : undefined;
}

/**
 * The project id from the repository's `tet.id` as read (`stored`), written where it has none. A
 * value another project holds at another path — a copied folder — is replaced: two folders never
 * share a project's data. One git will not take is used for this run alone, and said: what TET
 * keeps of the project is lost with it.
 */
async function resolveProjectId(
  deps: Pick<ProjectDeps, "store" | "notice">,
  repositoryPath: string,
  stored: string | undefined,
): Promise<string> {
  if (stored !== undefined && !deps.store.all().some((project) => project.id === stored && project.path !== repositoryPath)) {
    return stored;
  }
  const id = randomUUID();
  const written = await git.writeProjectId(repositoryPath, id).catch(failure);
  if (!written.ok) {
    deps.notice(
      "warning",
      `TET could not write its project id into ${repositoryPath}'s git config, so what it keeps of the project is gone after a restart: ${written.error}`,
    );
  }
  return id;
}

/**
 * Each stored project's id as its repository says, before anything of it opens: read at once, then
 * settled in order, so a copied folder is told apart from the one it was copied from. A repository
 * whose config cannot be read keeps the stored id — no answer is not "none", which would replace it.
 */
export async function resolveStoredIds(deps: Pick<ProjectDeps, "store" | "notice">): Promise<void> {
  const projects = deps.store.list();
  const read = await Promise.all(
    projects.map((project) =>
      readProjectId(project.path).then(
        (id) => ({ id }),
        () => undefined,
      ),
    ),
  );
  for (const [index, project] of projects.entries()) {
    const answer = read[index];
    if (answer !== undefined) {
      const id = await resolveProjectId(deps, project.path, answer.id);
      // Not kept, it is read from the repository again at the next start.
      logFailure(`store the id of ${project.name}`, () => deps.store.setId(project.id, id));
    }
  }
}

/**
 * Opens the stored projects, the repository and every worktree of each. One whose tet.json is
 * broken stays closed this run, as adding it would be refused, and is said: nothing of it is used
 * without that file, and nothing of it is lost — added again once the file is fixed, it opens. The
 * one the window will show (`activeRefKey`, else the first) goes ahead: read all at once, it would
 * share git's queue and the transcripts' reading with every other.
 */
export async function openStoredProjects(deps: ProjectDeps, activeRefKey: string | null): Promise<void> {
  const projects = deps.store.list();
  const [problems] = await Promise.all([
    Promise.all(projects.map((project) => tetJsonProblem(project.path))),
    Promise.all(projects.map((project) => applyProjectFile(deps, project))),
  ]);
  const refs: ProjectRef[] = [];
  for (const [index, project] of projects.entries()) {
    if (directoryMissing(project.path)) {
      await removeMissingProject(deps, project.id);
      continue;
    }
    const problem = problems[index];
    if (problem !== undefined) {
      deps.store.hold(project.id);
      deps.notice("error", `${project.name} was not opened: ${problem}. Fix it, then add the project again.`);
      continue;
    }
    refs.push(...projectRefsOf(project));
  }
  const active = refs.find((ref) => refKeyOf(ref) === activeRefKey) ?? refs[0];
  if (active) {
    deps.openProjectRef(active);
  }
  for (const ref of refs) {
    if (ref !== active) {
      deps.openProjectRef(ref, active);
    }
  }
}

/** What the project takes of TET's variables: its environment profile's, none while it is sandboxed;
 *  the default profile's without a project. */
export async function projectVariables(
  { store, environment }: Pick<ProjectDeps, "store" | "environment">,
  projectId?: string,
): Promise<Record<string, string>> {
  const project = projectId === undefined ? undefined : store.get(projectId);
  return project?.sandboxed ? {} : environment.values(project?.envProfile);
}

/** The agents' homes among the project's variables. */
async function projectHomes(deps: Pick<ProjectDeps, "store" | "environment">, projectId: string): Promise<AgentHomes> {
  return homesOf(await projectVariables(deps, projectId));
}

/** The homes in use in the project from here on; answers the agents whose home that moves. */
function moveHomes(projectId: string, homes: AgentHomes): AgentId[] {
  const moved = agentsMoved(agentHomes(projectId), homes);
  setAgentHomes(projectId, homes);
  return moved;
}

/** What tet.json says of a project about to open: whether it is sandboxed, and so the homes it opens
 *  with. Answers the project as it then is. */
async function applyProjectFile(deps: Pick<ProjectDeps, "store" | "environment">, project: Project): Promise<Project> {
  const { sbx } = await readChanged(project.path);
  deps.store.setSandboxed(project.id, sbx?.enabled === true);
  setAgentHomes(project.id, await projectHomes(deps, project.id));
  return deps.store.get(project.id) ?? project;
}

/** SBX was enabled or disabled for the project, which changes its variables (projectVariables): the
 *  agents whose home that moves show that one's sessions at once, the rest a tab takes at its start. */
function sandboxedChanged(deps: ProjectDeps, projectId: string): Promise<void> {
  return inTurn(changes, CHANGE, async () => {
    const moved = moveHomes(projectId, await projectHomes(deps, projectId));
    if (moved.length > 0) {
      await Promise.all(deps.tabManagers.forProject(projectId).map((manager) => manager.homesChanged(moved)));
    }
  });
}

/** Deletes the sessions of a worktree that is gone (`removeAllSessions`), in every home they may lie in:
 *  the project's own, the machine's, and those of the profiles it may have run in. */
async function removeWorktreeSessions({ environment }: Pick<ProjectDeps, "environment">, projectId: string, cwd: string): Promise<void> {
  const kept = await Promise.all(environment.profiles().map(({ id }) => environment.values(id)));
  await removeAllSessions(cwd, [agentHomes(projectId), {}, ...kept.map(homesOf)]);
}

/**
 * The project and its worktrees run in the environment profile from here on: kept first, so a refused
 * write changes nothing, then every tab of theirs takes it (`TabSessionManager.profileChanged`). The
 * one they run in already applies what was saved of its homes since.
 */
export function setProjectEnvProfile(deps: ProjectDeps, projectId: string, profileId: string): Promise<ActionResult> {
  return inTurn(changes, CHANGE, async () => {
    const homes = homesOf(await deps.environment.values(profileId));
    const project = deps.store.get(projectId);
    if (!project) {
      return { ok: false, error: PROJECT_NOT_FOUND };
    }
    if (project.sandboxed) {
      return { ok: false, error: `${project.name} runs in no environment profile while SBX is enabled` };
    }
    // Nothing waits from here to the write: it is deleted under no project that has it (EnvStore.edit).
    if (deps.environment.profile(profileId).id !== profileId) {
      return { ok: false, error: PROFILE_DELETED };
    }
    try {
      deps.store.setEnvProfile(projectId, profileId);
    } catch (error) {
      return { ok: false, error: `${project.name}'s profile could not be changed: ${errorMessage(error)}` };
    }
    const moved = moveHomes(projectId, homes);
    deps.projectsChanged({});
    await Promise.all(deps.tabManagers.forProject(projectId).map((manager) => manager.profileChanged(moved)));
    return { ok: true };
  });
}

/** The agents whose home moves once the project runs in the environment profile
 *  (`setProjectEnvProfile`). */
export async function agentsMovedBy(
  { environment }: Pick<ProjectDeps, "environment">,
  projectId: string,
  profileId: string,
): Promise<AgentId[]> {
  return agentsMoved(agentHomes(projectId), homesOf(await environment.values(profileId)));
}

/** The open projects whose agents run with another home than their profile now has: what a Save of the
 *  profiles leaves to apply (`setProjectEnvProfile`). */
export async function homesToApply(deps: Pick<ProjectDeps, "store" | "environment">): Promise<EnvProfileChange[]> {
  const { store, environment } = deps;
  const changed = await Promise.all(
    store.list().map(async (project): Promise<EnvProfileChange | undefined> => {
      const profileId = environment.profile(project.envProfile).id;
      const moved = agentsMoved(agentHomes(project.id), await projectHomes(deps, project.id));
      return moved.length > 0 ? { projectId: project.id, project: project.name, profileId } : undefined;
    }),
  );
  return changed.filter((change) => change !== undefined);
}

/** Stops a repository's or worktree's tabs and git; resolves once its tabs and git
 *  commands have ended, so a worktree's folder is removed only then. Its records go once the
 *  tabs have ended: a stopping tab still prints. */
function closeProjectRef({ repositories, tabManagers, records }: ProjectDeps, ref: ProjectRef): Promise<void> {
  const tabsEnded = tabManagers.close(ref).finally(() => records.forget(ref));
  return Promise.all([tabsEnded, repositories.close(ref)]).then(() => undefined);
}

/** The sandboxes of closed repositories and worktrees and a folder of TET's data; what cannot go is
 *  logged, not thrown: the repositories and worktrees are gone either way. */
async function deleteRefData(refs: ProjectRef[], folders: string[]): Promise<void> {
  await removeRefSandboxes(refs);
  for (const folder of folders) {
    await fs.promises
      .rm(folder, { recursive: true, force: true, maxRetries: 5 })
      .catch((error: unknown) => logError(`could not remove ${folder}`, error));
  }
}

/** A worktree's folders, then `worktrees/` and `sandboxes/` if it was their last: rmdir refuses one
 *  that still holds another's. */
async function deleteWorktreeData(dataRoot: string, refs: ProjectRef[], projectId: string, key: string): Promise<void> {
  const folders = worktreeFolders(dataRoot, projectId, key);
  forgetArchived(dataRoot, projectRef(projectId, key));
  forgetSessionLinksAt(dataRoot, projectRef(projectId, key));
  await deleteRefData(refs, folders);
  for (const folder of folders) {
    await fs.promises.rmdir(path.dirname(folder)).catch(() => undefined);
  }
}

/**
 * Removes the project: the worktrees TET made are deleted with their branches, one after another
 * through the repository's Repository, and the first that fails stops it with the project left
 * open. Then its sandboxes, its SBX settings, its `tet.id` and TET's folder of it; the repository's
 * own folder stays, and so do worktrees made elsewhere. A repository whose folder is gone has no git
 * to ask: its worktrees are only closed, their folders going with TET's.
 */
export function removeProject(deps: ProjectDeps, projectId: string): Promise<GitCommandResult> {
  return inTurn(changes, CHANGE, () => removeNow(deps, projectId));
}

/** A repository deleted outside TET leaves the projects list through the same cleanup as Remove. */
export function removeMissingProject(deps: ProjectDeps, projectId: string): Promise<void> {
  return inTurn(changes, CHANGE, async () => {
    const project = deps.store.get(projectId);
    if (!project || !directoryMissing(project.path)) {
      return;
    }
    const result = await removeNow(deps, projectId).catch(failure);
    if (result.ok) {
      deps.notice("info", `${project.name} was removed. Repository folder no longer exists`);
    } else {
      deps.notice("error", result.error);
    }
  });
}

async function removeNow(deps: ProjectDeps, projectId: string): Promise<GitCommandResult> {
  const project = deps.store.get(projectId);
  if (!project) {
    return { ok: false, error: PROJECT_NOT_FOUND };
  }
  const there = !directoryMissing(project.path);
  const [main, ...worktrees] = projectRefsOf(project);
  for (const ref of worktrees) {
    const deleted = there ? await deleteNow(deps, ref, { force: true, onRemote: false }) : undefined;
    if (deleted && !deleted.ok) {
      return deleted;
    }
  }
  const closing = there ? [main] : [main, ...worktrees];
  try {
    deps.store.remove(projectId);
  } catch (error) {
    return { ok: false, error: `${project.name} could not be removed: ${errorMessage(error)}` };
  }
  deps.projectsChanged({ removed: closing });
  await Promise.all(closing.map((ref) => closeProjectRef(deps, ref)));
  deps.sbxLocal.forgetProject(projectId);
  void deps.contacts
    .forgetProject(projectId)
    .catch((error: unknown) => logError("could not take a removed project off the contacts", error));
  if (there) {
    const unset = await git.unsetProjectId(project.path);
    if (!unset.ok) {
      logError(`could not unset tet.id in ${project.path}: ${unset.error}`);
    }
  }
  await deleteRefData(closing, [projectDir(deps.dataRoot, projectId)]);
  dropCachedLinks(deps.dataRoot, projectId);
  if (!there) {
    // Their folders went with TET's; with the repository there, deleteWorktree took them.
    for (const worktree of project.worktrees.filter((entry) => entry.key !== undefined)) {
      void removeWorktreeSessions(deps, projectId, worktree.path);
    }
  }
  return { ok: true };
}

/**
 * Creates a worktree of the project's repository with a new branch of its own under
 * `projects/<id>/worktrees/<key>`, and opens it with its project. The branch names it, and
 * starts at the default branch (`worktreeBase`), as most worktree tools start it.
 */
export function addWorktree(deps: ProjectDeps, projectId: string, typed: string): Promise<AddRepositoryResult> {
  return inTurn(changes, CHANGE, async () => {
    const branch = typed.trim();
    const repository = deps.repositories.get(projectRef(projectId));
    if (!deps.store.get(projectId)) {
      return { ok: false, error: PROJECT_NOT_FOUND };
    }
    if (!repository) {
      return { ok: false, error: notOpenMessage(deps.store, projectRef(projectId)) };
    }
    const base = worktreeBase(repository.getState());
    if (!base) {
      return { ok: false, error: "There is no branch to start a worktree at" };
    }
    // Asked here too, not only in the menus: `tet-ctl worktrees-add` has none.
    if (!worktreesSupported(await git.version())) {
      return { ok: false, error: `Adding a worktree ${WORKTREES_NEED_GIT}` };
    }
    const key = newWorktreeKey(deps.dataRoot, projectId);
    const ref = projectRef(projectId, key);
    const target = worktreeDir(deps.dataRoot, projectId, key);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const result = await repository.addWorktree(target, branch, base);
    if (!result.ok) {
      fs.rmSync(target, { recursive: true, force: true });
      return { ok: false, error: result.error || "Creating the worktree failed" };
    }
    // As the store has them now: the add's own refresh may have listed it already (syncWorktrees).
    const others = deps.store.get(projectId)?.worktrees.filter((worktree) => worktree.key !== key) ?? [];
    deps.store.setWorktrees(projectId, [...others, { key, path: target, branch }]);
    deps.openProjectRef(ref);
    deps.projectsChanged({ added: [ref], show: ref });
    // Read again for the worktree just stored; nothing removes the project within this turn.
    const project = deps.store.get(projectId);
    return project ? { ok: true, project, worktree: key } : { ok: false, error: PROJECT_NOT_FOUND };
  });
}

/**
 * Deletes a worktree TET made and its branch, which TET couples: its changes are asked about first —
 * answered as `uncommitted` before anything is closed — and forced once confirmed; a folder already
 * gone is pruned. The branch goes after the worktree (git refuses one checked out), and with
 * `onRemote` its upstream too, as a branch's own delete does. On failure the worktree opens again;
 * its sandboxes, removed with its terminals, are made anew at its next tab. Forced, it never asks.
 */
export async function deleteWorktree(
  deps: ProjectDeps,
  ref: ProjectRef,
  options: { force: true; onRemote: boolean },
): Promise<GitCommandResult>;
export async function deleteWorktree(
  deps: ProjectDeps,
  ref: ProjectRef,
  options: { force: boolean; onRemote: boolean },
): Promise<GitActionResult>;
export function deleteWorktree(
  deps: ProjectDeps,
  ref: ProjectRef,
  options: { force: boolean; onRemote: boolean },
): Promise<GitActionResult> {
  // In the project changes' turn, as a removal of its project deletes it too.
  return inTurn(changes, CHANGE, () => deleteNow(deps, ref, options));
}

/** `deleteWorktree` within the changes' turn: `removeNow` calls it there, as `inTurn` does not nest. */
async function deleteNow(deps: ProjectDeps, ref: ProjectRef, options: { force: true; onRemote: boolean }): Promise<GitCommandResult>;
async function deleteNow(deps: ProjectDeps, ref: ProjectRef, options: { force: boolean; onRemote: boolean }): Promise<GitActionResult>;
async function deleteNow(
  deps: ProjectDeps,
  ref: ProjectRef,
  { force, onRemote }: { force: boolean; onRemote: boolean },
): Promise<GitActionResult> {
  const project = deps.store.get(ref.projectId);
  const worktree = project && worktreeOf(project, ref);
  const repository = deps.repositories.get(projectRef(ref.projectId));
  if (!worktree || !repository) {
    return { ok: false, error: "Worktree not found" };
  }
  const gone = !fs.existsSync(worktree.path);
  // As git has it now: renamed in a shell, the store's name may lag behind.
  const branch = readHeadBranch(worktree.path) ?? worktree.branch;
  const uncommitted = async (): Promise<boolean> => !gone && !force && (await git.hasChanges(worktree.path));
  if (await uncommitted()) {
    return { ok: false, needsConfirmation: "uncommitted" };
  }
  // One hold of the repository: a command running elsewhere refuses this before the worktree closes.
  return repository.exclusive(async () => {
    // A throw (the git process gone, a session refusing to close) is a failure like git's own:
    // the worktree must open again rather than linger half-closed.
    let result: GitActionResult;
    try {
      // An open terminal holds the folder on Windows, and git would delete it half.
      await closeProjectRef(deps, ref);
      await removeRefSandboxes([ref]);
      // Held by other sandboxes: a worktree handed to a merging tab (worktrees-agent-merge), or a path in
      // it dropped into one.
      await releaseDropped(worktree.path);
      // Asked again with its terminals gone: one may have written meanwhile, and git would refuse
      // without the question being put.
      result = (await uncommitted())
        ? { ok: false, needsConfirmation: "uncommitted" }
        : gone
          ? await repository.pruneWorktrees()
          : await repository.removeWorktree(worktree.path, force);
    } catch (error) {
      result = failure(error);
    }
    if (!result.ok) {
      deps.openProjectRef(ref);
      return result;
    }
    await deleteWorktreeData(deps.dataRoot, [], ref.projectId, ref.worktree!);
    // Only once it is gone: a worktree that stays keeps its sessions. Not waited on — each may
    // start its agent's CLI, and nothing here needs them gone.
    void removeWorktreeSessions(deps, ref.projectId, worktree.path);
    const left = deps.store.get(ref.projectId)?.worktrees.filter((entry) => entry.key !== ref.worktree) ?? [];
    deps.store.setWorktrees(ref.projectId, left);
    deps.projectsChanged({ removed: [ref] });
    return branch === undefined ? result : repository.deleteBranch(branch, onRemote);
  });
}

/** A project's tet.json was written, by anyone. Read once here for every listener; the repository's
 *  file serves its worktrees too. Written broken, it still counts as its last readable version
 *  (tet-json.ts's `read`). */
export async function projectFileChanged(deps: ProjectDeps, projectId: string): Promise<void> {
  const project = deps.store.get(projectId);
  if (!project) {
    return;
  }
  const { problem, commands, sbx } = await readChanged(project.path);
  if (problem !== undefined) {
    deps.notice("warning", `${project.name} keeps its last readable tet.json until it is fixed: ${problem}`);
  }
  if (!commands || !sbx) {
    return;
  }
  deps.commandsChanged(projectId, commands);
  if (deps.store.setSandboxed(projectId, sbx.enabled)) {
    deps.projectsChanged({});
    void sandboxedChanged(deps, projectId).catch((error: unknown) =>
      logError("could not apply the SBX change to the agents' homes", error),
    );
  }
  // tet.json also holds whether SBX is enabled, which sbx-only agents must hear (sbxSettingsChanged) — in
  // every repository and worktree of the project.
  for (const manager of deps.tabManagers.forProject(projectId)) {
    void manager.sbxSettingsChanged(sbx.enabled).catch((error: unknown) => logError("could not apply the SBX settings change", error));
  }
}

/**
 * The project's worktrees as git lists them in any of its repositories' and worktrees' state, every
 * branch name as it now is. One TET made that git no longer lists and whose folder is gone was
 * deleted outside TET: it closes, and its data and sandboxes go. One still on disk stays whatever a
 * read says — another repository's or worktree's refresh may predate its add. It never opens one:
 * only the start, addProject and addWorktree do. Not on a failed read, which lists none.
 */
export function syncWorktrees(deps: ProjectDeps, projectId: string, state: RepositoryState): void {
  const project = deps.store.get(projectId);
  if (!project || state.error !== undefined) {
    return;
  }
  const listed: ProjectWorktree[] = state.worktrees
    .filter((worktree) => !worktree.isRepository)
    .map(({ path: worktreePath, branch, key }) => ({ path: worktreePath, branch, key }));
  const unlisted = project.worktrees.filter(
    (worktree) => worktree.key !== undefined && !listed.some((entry) => entry.key === worktree.key),
  );
  const stillThere = unlisted.filter((worktree) => fs.existsSync(path.join(worktree.path, ".git")));
  const gone = unlisted.filter((worktree) => !stillThere.includes(worktree));
  const changed = deps.store.setWorktrees(projectId, [...listed, ...stillThere]);
  if (!changed && gone.length === 0) {
    return;
  }
  for (const worktree of gone) {
    const ref = projectRef(projectId, worktree.key);
    void closeProjectRef(deps, ref)
      .then(() => deleteWorktreeData(deps.dataRoot, [ref], projectId, worktree.key!))
      .then(() => removeWorktreeSessions(deps, projectId, worktree.path))
      .catch((error: unknown) => logError(`could not clean up after the worktree ${worktree.path}`, error));
  }
  deps.projectsChanged({ removed: gone.map((worktree) => projectRef(projectId, worktree.key)) });
}
