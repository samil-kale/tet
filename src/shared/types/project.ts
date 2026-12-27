import type { ActionDone, ActionRefused } from "./action";
import type { WorktreeInfo } from "./git";
import type { ChangeRequestOptions, ChangeRequestPeople } from "./providers";

/** A repository TET has open. Stored in `projects.json` as `{id, path, name, changeRequestPeople,
 *  changeRequestOptions, envProfile}`; `worktrees` and `sandboxed` are read off the disk, never stored. */
export interface Project {
  /** `tet.id` in the repository's git config (projects.ts's resolveProjectId), shared by its
   *  worktrees. */
  id: string;
  /** Absolute path of the repository. */
  path: string;
  name: string;
  /** Its linked worktrees, by branch (git.ts's readWorktrees). Those TET made carry their `key`;
   *  the others are shown greyed and never opened. */
  worktrees: ProjectWorktree[];
  /** Whether its tet.json enables SBX, for its worktrees too. */
  sandboxed: boolean;
  /** Whom its last pull or merge request opened in TET went to, preselected for the next one;
   *  absent until one was opened. */
  changeRequestPeople?: ChangeRequestPeople;
  /** The checkboxes of that one, as the next one starts with them (`startingOptions`). */
  changeRequestOptions?: Partial<ChangeRequestOptions>;
  /** The id of the environment profile it and its worktrees run in (`profileOf`), none while
   *  `sandboxed`. */
  envProfile: string;
}

export type ProjectWorktree = Pick<WorktreeInfo, "path" | "branch" | "key">;

/**
 * Where something runs: a project's repository, or one of the worktrees TET made (`worktree` its
 * key). A worktree has no id of its own.
 */
export interface ProjectRef {
  projectId: string;
  worktree?: string;
}

/** Without a `worktree` key at all for the repository, so that two refs of one place compare and
 *  print alike. */
export function projectRef(projectId: string, worktree?: string): ProjectRef {
  return worktree === undefined ? { projectId } : { projectId, worktree };
}

/**
 * The pair as one string, for what can hold only one (a map, localStorage, a sandbox's name, a
 * notification): the project id alone for the repository. Never passed on as an address. No space
 * (its terminals are disposed by the prefix `${refKey} `) and no ":" (Monaco's URI authority).
 */
export function refKeyOf(ref: ProjectRef): string {
  return ref.worktree === undefined ? ref.projectId : `${ref.projectId}-${ref.worktree}`;
}

/** The repository first, then the worktrees TET made. */
export function projectRefsOf(project: Project): ProjectRef[] {
  return [
    projectRef(project.id),
    ...project.worktrees.flatMap((worktree) => (worktree.key === undefined ? [] : [projectRef(project.id, worktree.key)])),
  ];
}

export function sameProjectRef(a: ProjectRef, b: ProjectRef | undefined): boolean {
  return b !== undefined && refKeyOf(a) === refKeyOf(b);
}

/** Undefined for the repository, and for a key the project does not list. */
export function worktreeOf(project: Project, ref: ProjectRef): ProjectWorktree | undefined {
  return ref.worktree === undefined ? undefined : project.worktrees.find((worktree) => worktree.key === ref.worktree);
}

/** What the window is told of a change to the projects (projects.ts): repositories and worktrees
 *  opened and closed, and the one just opened by the user or tet-ctl, to make active. */
export interface ProjectsChange {
  added?: ProjectRef[];
  removed?: ProjectRef[];
  show?: ProjectRef;
}

/** Its branch, else (detached) TET's key, else its folder's name. */
export function worktreeName(worktree: ProjectWorktree): string {
  return worktree.branch ?? worktree.key ?? worktree.path.split(/[\\/]/).pop() ?? worktree.path;
}

/** What a notice or notification calls it: the project's name, a worktree's with it. */
export function projectRefName(project: Project, ref: ProjectRef): string {
  const worktree = worktreeOf(project, ref);
  return worktree ? `${worktreeName(worktree)} (${project.name})` : project.name;
}

/** The project, or git's message. `worktree` names the worktree it was about, to make active. */
export type AddRepositoryResult =
  | (ActionDone & { project: Project; worktree?: string })
  | (ActionRefused & {
      /** The clone wants a login for this url, which the dialog asks for (GitActionResult). */
      loginUrl?: string;
      /** The folder holds no git repository or is missing; the dialog offers to initialize one
       *  (`initialize`). */
      notRepository?: boolean;
    });

/** The color of a row's label, stored as the ANSI name so a theme change recolors the rows: drawn
 *  in --tet-terminal-ansiBright<Name>. No black, white or grey: each is the terminal's own
 *  background or foreground in some theme. */
export const LABEL_COLORS = ["red", "green", "yellow", "blue", "magenta", "cyan"] as const;

export type LabelColor = (typeof LABEL_COLORS)[number];

/**
 * A saved command as tet.json holds it; `SavedCommand` (main/terminals/tab-place.ts) is the same
 * resolved to what a tab starts.
 */
export interface ProjectCommand {
  command: string;
  name?: string;
  /** Absent is the list's own foreground. */
  color?: LabelColor;
  /** Relative to the project root; absent means the root. */
  cwd?: string;
  /** Its own field because PowerShell reads `PROFILE=x java ...` as a command name. Wins over the
   *  inherited environment. */
  env?: Record<string, string>;
  /** The platform it runs on (`Platform.id`); absent is every one. Read only where it applies
   *  (tet-json.ts), so it shows nowhere else. */
  os?: string;
}
