import * as path from "node:path";
import type { Project, ProjectWorktree } from "../../shared/types/project";
import type { ChangeRequestPeople } from "../../shared/types/providers";
import { isRecord, logFailure, readRows, writeJson } from "../util/json-file";
import { readHeadBranch } from "../util/linked-git-dir";
import { START_PROFILE } from "./environment";
import { ownedWorktreeKeys, worktreeDir } from "./project-dirs";

/** The picks a row holds, each kept only as a string: a broken one is never picked, nor drops its
 *  project. */
function changeRequestPeopleOf(value: unknown): { changeRequestPeople?: ChangeRequestPeople } {
  if (!isRecord(value)) {
    return {};
  }
  const { assignee, reviewer } = value;
  return {
    changeRequestPeople: {
      ...(typeof assignee === "string" && { assignee }),
      ...(typeof reviewer === "string" && { reviewer }),
    },
  };
}

/** Finding a project, all either transport needs to answer *about* one; the store's own edits
 *  are the window's (`ipc/projects.ts`). Taken by `ControlDeps`. */
export interface ProjectLookup {
  list(): Project[];
  get(projectId: string): Project | undefined;
}

/** A row of the file, its other fields unchecked. */
interface StoredProject {
  id: string;
  path: string;
  name: string;
  changeRequestPeople?: unknown;
  envProfile?: unknown;
}

/** The open repositories, persisted so the window comes back with the same projects. */
export class ProjectStore implements ProjectLookup {
  private readonly file: string;
  private projects: Project[] = [];
  /** Left closed this run, their tet.json broken at opening (openStoredProjects): stored with all
   *  TET keeps of them, worktrees and sessions alike, but listed nowhere until added again. */
  private readonly held = new Set<string>();

  constructor(private readonly dataRoot: string) {
    this.file = path.join(dataRoot, "projects.json");
    this.load();
  }

  list(): Project[] {
    return this.projects.filter((project) => !this.held.has(project.id));
  }

  get(projectId: string): Project | undefined {
    return this.list().find((project) => project.id === projectId);
  }

  /** Every stored project, held ones too: an id is taken by either. */
  all(): Project[] {
    return this.projects;
  }

  /** The names of those running in the environment profile, held ones too. */
  inEnvProfile(profileId: string): string[] {
    return this.projects.filter((project) => project.envProfile === profileId && !project.sandboxed).map((project) => project.name);
  }

  hold(projectId: string): void {
    this.held.add(projectId);
  }

  /** The held project at `repositoryPath`, listed again (addProject). */
  release(repositoryPath: string): Project | undefined {
    const project = this.projects.find((entry) => entry.path === repositoryPath && this.held.has(entry.id));
    if (project) {
      this.held.delete(project.id);
    }
    return project;
  }

  /** Adds the repository at `repositoryPath` (in on-disk spelling) under `id`, with the worktrees TET
   *  made for it, in the environment profile `envProfile`. */
  add(repositoryPath: string, id: string, envProfile: string): Project {
    const project: Project = {
      id,
      path: repositoryPath,
      name: path.basename(repositoryPath),
      worktrees: this.ownWorktrees(id),
      sandboxed: false,
      envProfile,
    };
    this.save([...this.projects, project]);
    return project;
  }

  /** Stores the profile `load` gave the projects from before the profiles. Goes on 2027-06-01. */
  storeEnvProfiles(): void {
    if (this.rows().some(({ envProfile }) => typeof envProfile !== "string")) {
      logFailure("store the projects' environment profiles", () => this.save(this.projects));
    }
  }

  /** The project's id as its repository now says (resolveStoredIds); its worktrees read for that id. */
  setId(projectId: string, id: string): void {
    const project = this.get(projectId);
    if (!project || project.id === id) {
      return;
    }
    this.save(this.projects.map((entry) => (entry === project ? { ...project, id, worktrees: this.ownWorktrees(id) } : entry)));
  }

  /** Replaces the project's worktrees; whether anything changed. Never stored. */
  setWorktrees(projectId: string, worktrees: ProjectWorktree[]): boolean {
    const project = this.get(projectId);
    if (!project || JSON.stringify(project.worktrees) === JSON.stringify(worktrees)) {
      return false;
    }
    this.projects = this.projects.map((entry) => (entry === project ? { ...project, worktrees } : entry));
    return true;
  }

  /** Whether the project's tet.json now enables SBX; whether anything changed. Never stored. */
  setSandboxed(projectId: string, sandboxed: boolean): boolean {
    const project = this.get(projectId);
    if (!project || project.sandboxed === sandboxed) {
      return false;
    }
    this.projects = this.projects.map((entry) => (entry === project ? { ...project, sandboxed } : entry));
    return true;
  }

  /** Remembers whom the project's pull or merge request just opened went to, for the next one. */
  setChangeRequestPeople(projectId: string, changeRequestPeople: ChangeRequestPeople): void {
    this.change(projectId, { changeRequestPeople });
  }

  setEnvProfile(projectId: string, envProfile: string): void {
    this.change(projectId, { envProfile });
  }

  /** Throws when it cannot be written, the project unchanged. */
  private change(projectId: string, changed: Partial<Pick<Project, "changeRequestPeople" | "envProfile">>): void {
    const project = this.get(projectId);
    if (project) {
      this.save(this.projects.map((entry) => (entry === project ? { ...project, ...changed } : entry)));
    }
  }

  remove(projectId: string): void {
    this.save(this.projects.filter((project) => project.id !== projectId));
  }

  /** Unknown ids are dropped, missing ones kept at the end: the renderer's list may lag behind. */
  reorder(projectIds: string[]): void {
    const known = new Map(this.projects.map((project) => [project.id, project]));
    const ordered = projectIds.map((projectId) => known.get(projectId)).filter((project): project is Project => project !== undefined);
    const seen = new Set(ordered.map((project) => project.id));
    this.save([...ordered, ...this.projects.filter((project) => !seen.has(project.id))]);
  }

  /** The worktrees TET made for the project, off the disk without git: the first frame has their
   *  rows, and the first state corrects them (syncWorktrees). */
  private ownWorktrees(projectId: string): ProjectWorktree[] {
    return ownedWorktreeKeys(this.dataRoot, projectId).map((key) => {
      const folder = worktreeDir(this.dataRoot, projectId, key);
      return { key, path: folder, branch: readHeadBranch(folder) };
    });
  }

  private load(): void {
    this.projects = this.rows().map(({ id, path: repositoryPath, name, changeRequestPeople, envProfile }) => ({
      id,
      path: repositoryPath,
      name,
      worktrees: this.ownWorktrees(id),
      sandboxed: false,
      ...changeRequestPeopleOf(changeRequestPeople),
      envProfile: typeof envProfile === "string" ? envProfile : START_PROFILE,
    }));
  }

  private rows(): StoredProject[] {
    return readRows<StoredProject>(this.file, ["id", "path", "name"]);
  }

  /** Throws when the file cannot be written, the projects unchanged. */
  private save(projects: Project[]): void {
    // Renamed into place: `load` reads a half-written file as none, and the next save would keep that.
    writeJson(
      this.file,
      projects.map(({ id, path: repositoryPath, name, changeRequestPeople, envProfile }) => ({
        id,
        path: repositoryPath,
        name,
        changeRequestPeople,
        envProfile,
      })),
    );
    this.projects = projects;
  }
}
