import { SBX_SKILLS_KINDS } from "./sbx-rules";
import type { ThemeKind } from "./themes";
import type { AgentId } from "./types/agents";
import {
  CHANNELS,
  type Contact,
  type MailAttachment,
  type MailMessage,
  type MailStatus,
  type MessageMedia,
  type NoteMessage,
  type WhatsAppMessage,
  type WhatsAppStatus,
} from "./types/contacts";
import { NOTICE_SEVERITIES, type EditorListing, type EditorReport, type NoticeReport } from "./types/app";
import type { EnvVarInfo } from "./types/environment";
import { EXPLORER_SORT_ORDERS, type ExplorerListing } from "./types/files";
import type { RepositoryState } from "./types/git";
import { LABEL_COLORS, type LabelColor, type Project } from "./types/project";
import {
  CHANGE_REQUEST_STATE_FILTERS,
  ISSUE_STATE_FILTERS,
  ISSUE_STATES,
  type ChangeRequestFollowUps,
  type ChangeRequestInput,
  type ChangeRequestRow,
  type ChangeRequestsLatest,
  type ChecksState,
  type Issue,
  type IssueTrackerInfo,
  type TrackedDetail,
  type TrackedFieldValue,
  type TrackedLatest,
  type TrackedOption,
} from "./types/providers";
import type { SbxProblems, SbxProjectSettings, SbxStatus, SbxStoredLocal } from "./types/sbx";
import { COLOR_SCHEMES, GIT_SETTING_IDS, NEW_SENDER_DAYS, NOTIFICATION_IDS, PROMPT_IDS, type AppSettings } from "./types/settings";
import { TERMINAL_STATUSES, type InspectedTab, type TabDescriptor, type LinkedSession } from "./types/terminals";

/**
 * The control channel's wire contract, shared by `src/main/ctl/ctl-server.ts` and
 * `src/cli/tet-ctl.ts`. No electron or node imports: the CLI is bundled on its own.
 *
 * One HTTP POST per connection: JSON in, JSON out, connection closed.
 */

/** Set on every pty TET spawns; the CLI's whole configuration. */
export const CONTROL_ENV = {
  port: "TET_CONTROL_PORT",
  token: "TET_CONTROL_TOKEN",
  projectId: "TET_PROJECT_ID",
  /** The worktree's key; unset in a project's repository. */
  worktree: "TET_WORKTREE",
  tabId: "TET_TAB_ID",
  /** Only sbx sessions set it ("host.docker.internal" — the sandbox has its own loopback); unset
   *  means CONTROL_HOST. Also needs the policy allow in sbx-status.ts's isControlChannelAllowed. */
  host: "TET_CONTROL_HOST",
} as const;

/** Where the server listens, and where a caller outside a sandbox reaches it. */
export const CONTROL_HOST = "127.0.0.1";

export type ControlErrorCode = "unauthorized" | "unknown_verb" | "bad_args" | "not_found" | "internal" | "timeout";

export interface ControlRequest {
  /** The caller's tab's token (src/main/terminals/ctl-token.ts); the run's own without a caller. */
  token: string;
  verb: string;
  args: Record<string, unknown>;
  /** The tab the CLI ran in and its worktree: the default target without `--project` or
   *  `--worktree`, and a target a verb must answer *before* acting on. */
  caller: { projectId?: string; worktree?: string; tabId?: string };
  /**
   * When the caller spoke, by its own clock. Turn reports are ordered by this, not by arrival: two
   * hooks of one turn race each other.
   */
  at?: number;
}

export type ControlResponse = { ok: true; result: unknown } | { ok: false; error: { code: ControlErrorCode; message: string } };

/** The groups `tet-ctl help` lists its verbs under, in that order. */
export const CONTROL_GROUPS = [
  "app",
  "settings",
  "projects",
  "issues",
  "change-requests",
  "contacts",
  "worktrees",
  "repository",
  "tabs",
  "editor",
  "notices",
  "sbx",
  "env",
] as const;

type ControlGroup = (typeof CONTROL_GROUPS)[number];

export interface ControlVerb {
  verb: string;
  usage: string;
  summary: string;
  /** Lines `tet-ctl help <verb>` prints below the summary. */
  details?: readonly string[];
  /** Argument names for the positionals, in order; flags keep their own name (CONTROL_FLAGS). */
  positionals: readonly string[];
  /** The flags the verb reads, absent for none: the CLI refuses any other, which would be ignored
   *  while the caller counts on it. */
  flags?: readonly ControlFlag[];
  /** The group `tet-ctl help` lists the verb under, in this list's order. Absent only on an
   *  unlisted verb. */
  group?: ControlGroup;
  /** Left out of `tet-ctl help`: `help` itself, and `hook`, which only an agent's own hook command
   *  calls. */
  unlisted?: true;
  /**
   * What a caller running in an sbx sandbox may do; absent means refused, so a new verb is closed to
   * it until decided. `ownRef` answers only for the caller's own repository or worktree, the one its
   * sandbox mounts; `ownProject` for its project's repository and every worktree: the worktree verbs,
   * and the tab verbs, which reach there only tabs running in a sandbox (CallerSide.reachesTab);
   * `any` as far as from a host tab (HOST_SIDE.reach). The sandbox is the organization's policy: a
   * verb that starts a process on this machine, or reads outside the project it mounts, would walk
   * around it, so what acts on this machine (its settings, projects, environment, the SBX settings
   * but `sbx-get` and `sbx-set-environment`, a saved command, restarting TET) stays refused.
   */
  sandbox?: "any" | "ownRef" | "ownProject";
  /**
   * The key of the answer that names a file of the caller's project. A sandboxed caller gets it
   * only where the file really is inside the repository: a link made in the mounted repository
   * would otherwise hand it a file of this machine. Enforced centrally, so a new verb that gives
   * out a file cannot leave it out.
   */
  sandboxFile?: string;
  /** The last positional takes every argument left, as a list. */
  variadic?: true;
  /** Stdin goes in as `args.payload` — an agent's hook payload. */
  stdin?: true;
  /**
   * The CLI writes only `result.stdout`, verbatim, and never fails: a hook exiting non-zero can
   * hold back the prompt it reports.
   */
  stdout?: true;
}

/**
 * What an agent's hooks report, in TET's own vocabulary: what its output does not say.
 * `session-start` and `prompt-submit` name the session, `prompt-submit` also answers a `question`, one
 * the program status leaves out.
 */
export const HOOK_EVENTS = ["session-start", "prompt-submit", "question"] as const;

export type HookEvent = (typeof HOOK_EVENTS)[number];

/** How a program says its turn stands, by the program status protocol (OSC 7501). `idle` or `clear` in
 *  a turn is one the user cut short. */
export const PROGRAM_STATES = ["idle", "working", "done", "blocked", "error", "clear"] as const;

export type ProgramState = (typeof PROGRAM_STATES)[number];

/** A switch is `true` when given; a value flag takes the next argument. Which of them a verb takes:
 *  `ControlVerb.flags`. */
export const CONTROL_FLAGS = {
  project: "value",
  worktree: "value",
  profile: "value",
  agent: "value",
  confirm: "switch",
  prompt: "value",
  session: "switch",
  working: "switch",
  stopped: "switch",
  status: "value",
  tail: "value",
  kb: "value",
  timeout: "value",
  keep: "switch",
  background: "switch",
  force: "switch",
  auth: "switch",
  toast: "switch",
  title: "value",
  severity: "value",
  state: "value",
  author: "value",
  assignee: "value",
  label: "value",
  description: "value",
  internal: "switch",
  date: "value",
  summary: "value",
  remove: "value",
  reviewer: "value",
  auto: "switch",
  confidential: "switch",
  from: "value",
  into: "value",
  draft: "value",
  "auto-merge": "value",
  squash: "value",
  approve: "value",
  "delete-source-branch": "value",
  name: "value",
  color: "value",
  default: "switch",
  as: "value",
  all: "switch",
  channel: "value",
  limit: "value",
  before: "value",
  company: "value",
  notes: "value",
  email: "value",
  phone: "value",
} as const satisfies Record<string, "switch" | "value">;

export type ControlFlag = keyof typeof CONTROL_FLAGS;

/** The flags `[TARGET]` stands for in a usage (ctl-side.ts's OWN_LIMITS). */
const TARGET = ["project", "worktree"] as const;

export const NO_COLOR = "none";

/** The checkboxes of the dialog opening a change request, by their flags, each on or off. */
export const CHANGE_REQUEST_OPTION_FLAGS = {
  draft: "draft",
  autoMerge: "auto-merge",
  squash: "squash",
  approve: "approve",
  deleteSourceBranch: "delete-source-branch",
} as const;

/** The size `tabs-start` and `tabs-restart` give a tab no window has fitted yet, and so the size
 *  `tabs-output` reads it at. */
export const CONTROL_START_SIZE = { cols: 120, rows: 30 };

/** What `tabs-keys` presses, as a terminal sends each key. Single keys only: a burst of text is a
 *  paste to an agent's TUI, `tabs-text`'s. */
export const TAB_KEYS: Readonly<Record<string, string>> = {
  enter: "\r",
  esc: "\x1b",
  tab: "\t",
  "shift-tab": "\x1b[Z",
  backspace: "\x7f",
  "ctrl-c": "\x03",
  up: "\x1b[A",
  down: "\x1b[B",
  right: "\x1b[C",
  left: "\x1b[D",
};

/** An `events-tail` entry: what the session manager heard, in arrival order. */
export interface ControlEvent {
  /** When it arrived here, ms since epoch. */
  at: number;
  tabId: string;
  /** A hook's report; read off the output, a program status that changed the tab's marks
   *  (program-status.ts) and a command naming the session (program-resume.ts); a tab claiming a
   *  reported session (reconcile); a closed tab. */
  kind: "hook" | "status" | "resume" | "claimed" | "closed";
  /** For `hook`. */
  event?: HookEvent;
  /** ControlRequest.at, for `hook`. */
  reportedAt?: number;
  /** For `status`. */
  state?: ProgramState;
  /** What a `blocked` one waits for: `permission` or `question`. */
  waitsFor?: string;
  /** The part of the program a `status` is about; omitted: the program itself. */
  part?: string;
  /** The session the report named, or the one claimed. */
  sessionId?: string;
}

/** The settings of one of `settings-get`'s objects, by their path in its answer. */
function dotted<Prefix extends string, Id extends string>(prefix: Prefix, ids: readonly Id[]): `${Prefix}.${Id}`[] {
  return ids.map((id) => `${prefix}.${id}` as const);
}

/** What `settings-set` sets, by its path in `settings-get`'s answer, with what it takes. */
const CONTROL_SETTINGS = [
  {
    keys: ["general.colorScheme"],
    value: `<${COLOR_SCHEMES.join("|")}>`,
    summary: "Light or dark, system following the OS.",
  },
  {
    keys: ["general.darkTheme", "general.lightTheme"],
    value: "<theme-id>",
    summary: "The theme of that kind (see themes-list). Shown at once while TET is drawn in that kind.",
  },
  { keys: ["general.backgroundGradient"], value: "<on|off>", summary: "The accent gradient on the window's background. Shown at once." },
  {
    keys: ["general.keepAwake"],
    value: "<on|off>",
    summary: "Keep the computer awake while an agent works, and a minute after; the display may still turn off. Applies at once.",
  },
  {
    keys: dotted("notifications", NOTIFICATION_IDS),
    value: "<on|off>",
    summary:
      "The desktop's notification of a finished turn or an agent waiting for an answer; the window's notice of a new pull or merge request, or of failed checks of one of the account's.",
  },
  {
    keys: ["files.excludeGitIgnore", "files.compactFolders"],
    value: "<on|off>",
    summary: "How the Explorer lists every project: hide what git ignores too, compact single-child folders. Shown at once.",
  },
  { keys: ["files.sortOrder"], value: `<${EXPLORER_SORT_ORDERS.join("|")}>`, summary: "The Explorer's sort order. Shown at once." },
  {
    keys: ["files.editorKeybindingPreset"],
    value: "<preset-id>",
    summary: "The file editor's keybindings (see keybinding-presets-list). Applies to editor tabs opened afterwards.",
  },
  {
    keys: dotted("git", GIT_SETTING_IDS),
    value: "<on|off>",
    summary:
      'How git\'s checkboxes start: new changes checked, "Also push" on commit, and renaming or deleting a branch, or deleting a tag or worktree, on the remote too.',
  },
  {
    keys: dotted("prompts.texts", PROMPT_IDS),
    value: "[text]",
    summary:
      "The text of a prompt TET sends an agent: a background question or the first prompt of a handover or of a tab opened on an issue, a pull or merge request or a contact. No text restores TET's own. Applies from the next use.",
  },
  {
    keys: ["prompts.commitSuggesters"],
    value: "<agent-id[=model]>...",
    summary:
      "Who suggests commit messages, in the order they are asked until one answers: agents (see agents-list), each with one of its models; no model leaves it to the agent's own configuration. Agents left out are switched off. The models are those of the caller's project, or --project's.",
  },
  {
    keys: ["contacts.newSenderDays"],
    value: `<${NEW_SENDER_DAYS.min}-${NEW_SENDER_DAYS.max}>`,
    summary:
      "How many days back a mail from someone TET does not know yet makes them a contact; one never touched goes again once their last mail is older. Applies at once.",
  },
] as const satisfies readonly { keys: readonly string[]; value: string; summary: string }[];

/** The server's setters are keyed by it, so a key without one does not compile. */
export type ControlSettingKey = (typeof CONTROL_SETTINGS)[number]["keys"][number];

const VERBS = [
  // The CLI answers it and never asks the server, sandbox included.
  {
    verb: "help",
    usage: "help [<group or verb>...]",
    summary: "The verbs by group, or what those named take and answer.",
    positionals: ["topics"],
    variadic: true,
    sandbox: "any",
    unlisted: true,
  },
  { verb: "version", group: "app", usage: "version", summary: "TET's version.", positionals: [], sandbox: "any" },
  { verb: "settings-get", group: "settings", usage: "settings-get", summary: "All of TET's settings.", positionals: [], sandbox: "any" },
  {
    verb: "themes-list",
    group: "settings",
    usage: "themes-list",
    summary: "The color themes (id, label and kind).",
    positionals: [],
    sandbox: "any",
  },
  {
    verb: "keybinding-presets-list",
    group: "settings",
    usage: "keybinding-presets-list",
    summary: "The file editor's keybinding presets (id and label).",
    positionals: [],
    sandbox: "any",
  },
  {
    verb: "agents-list",
    group: "settings",
    usage: "agents-list",
    summary: "The supported agents and whether each is installed.",
    positionals: [],
    sandbox: "any",
  },
  {
    verb: "settings-set",
    group: "settings",
    usage: "settings-set <key> [<value>...] [--project <id>]",
    summary: "Set one of TET's settings, named as settings-get answers it; every other stays. The keys and what each takes:",
    details: CONTROL_SETTINGS.flatMap(({ keys, value, summary }) => [...keys.map((key) => `${key} ${value}`), `    ${summary}`]),
    positionals: ["key", "value"],
    flags: ["project"],
    variadic: true,
  },
  {
    verb: "projects-list",
    group: "projects",
    usage: "projects-list",
    summary:
      "The open projects (id, name, path) with their worktrees (path, branch, key; one without a key was made elsewhere and cannot be opened).",
    positionals: [],
    sandbox: "ownProject",
  },
  {
    verb: "projects-add",
    group: "projects",
    usage: "projects-add <path>",
    summary: "Open a folder as a project.",
    positionals: ["path"],
  },
  {
    verb: "projects-remove",
    group: "projects",
    usage: "projects-remove --project <id> [--confirm]",
    summary:
      "Remove a project: deletes the worktrees TET made with their branches and TET's data of it; the repository's folder stays. With worktrees needs --confirm; refused while an editor tab of it has unsaved changes.",
    positionals: [],
    flags: ["project", "confirm"],
  },
  {
    verb: "projects-set-env-profile",
    group: "projects",
    usage: "projects-set-env-profile <profile> [--project <id>] --confirm",
    summary:
      "Run the project in an environment profile (a name from env-profiles-list); the one it runs in already applies what changed of its agents' folders. Restarts its running tabs on this machine, its worktrees' and the caller's too, interrupting their agents: ask the user, then pass --confirm.",
    positionals: ["profile"],
    flags: ["project", "confirm"],
  },
  {
    verb: "worktrees-add",
    group: "worktrees",
    usage: "worktrees-add <branch> [--project <id>]",
    summary: "Add a worktree with a new branch <branch> at the default branch, under ~/.tet/projects, and open it with the project.",
    positionals: ["branch"],
    flags: ["project"],
    sandbox: "ownProject",
  },
  {
    verb: "worktrees-delete",
    group: "worktrees",
    usage: "worktrees-delete <branch|key> [--project <id>] [--force]",
    summary:
      "Close the worktree of branch <branch> (or key) and delete it with its branch. --force also deletes uncommitted changes. Never the caller's own worktree.",
    positionals: ["branch"],
    flags: ["project", "force"],
    sandbox: "ownProject",
  },
  {
    verb: "worktrees-agent-merge",
    group: "worktrees",
    usage: "worktrees-agent-merge <branch|key> [--project <id>]",
    summary:
      "Merge the worktree's base into it, fast-forward the base in the repository, then delete the worktree with its branch. On a conflict it answers the files and where to resolve them: resolve, commit, run it again. Not from the worktree it merges, since deleting a worktree closes its tabs.",
    positionals: ["branch"],
    flags: ["project"],
    sandbox: "ownProject",
  },
  {
    verb: "repository-get",
    group: "repository",
    usage: "repository-get [TARGET]",
    summary: "What the git lane shows for the repository or a worktree: branch, upstream, changed files, stashes.",
    positionals: [],
    flags: [...TARGET],
    sandbox: "ownRef",
  },
  {
    verb: "sbx-get",
    group: "sbx",
    usage: "sbx-get [--project <id>]",
    summary:
      "A project's SBX Settings: sbx's status, the configuration, which environment variables hold a value (never the values), and the problems per option (what cannot be applied here). Every sbx-set-* saves only what can be applied and answers notApplied (what was left out, and why) and restartRequired.",
    positionals: [],
    flags: ["project"],
    sandbox: "ownProject",
  },
  {
    verb: "sbx-accounts-list",
    group: "sbx",
    usage: "sbx-accounts-list",
    summary: "Whether sbx is signed in to Docker and as whom, and the users whose access tokens TET keeps (never a token).",
    positionals: [],
  },
  {
    verb: "sbx-sign-in",
    group: "sbx",
    usage: "sbx-sign-in <user>",
    summary:
      "Sign sbx in to Docker with the access token TET keeps for that user (running sandboxes keep running, the account's policy applies at once); notKept says why the token could not be kept afterwards. The user adds tokens in TET's SBX Settings, never you.",
    positionals: ["user"],
  },
  {
    verb: "sbx-set-enabled",
    group: "sbx",
    usage: "sbx-set-enabled <on|off> [--project <id>]",
    summary: "Run the project's agent tabs in sbx sandboxes, or not. Off removes its sandboxes.",
    positionals: ["value"],
    flags: ["project"],
  },
  {
    verb: "sbx-set-ports",
    group: "sbx",
    usage: "sbx-set-ports [<host>:<container>...] [--project <id>]",
    summary: "Replace the ports forwarded from this machine into the sandboxes; none clears them.",
    positionals: ["ports"],
    flags: ["project"],
    variadic: true,
  },
  {
    verb: "sbx-set-paths",
    group: "sbx",
    usage: "sbx-set-paths [<absolute-path>:<ro|rw>...] [--project <id>]",
    summary: "Replace the folders and files of this machine mounted into the sandboxes; none clears them.",
    positionals: ["paths"],
    flags: ["project"],
    variadic: true,
  },
  {
    verb: "sbx-set-hosts",
    group: "sbx",
    usage: "sbx-set-hosts [<host>...] [--project <id>]",
    summary: "Replace the hosts the sandboxes may reach beyond sbx's policy (host, *.domain, optional :port); none clears them.",
    positionals: ["hosts"],
    flags: ["project"],
    variadic: true,
  },
  {
    verb: "sbx-set-environment",
    group: "sbx",
    usage: "sbx-set-environment [<NAME>[=<value>]...] [--project <id>]",
    summary:
      "Replace the environment variables set in the sandboxes with their real value. NAME=value stores a value, a bare NAME keeps the stored one.",
    positionals: ["environment"],
    flags: ["project"],
    variadic: true,
    sandbox: "ownProject",
  },
  {
    verb: "sbx-set-mcp",
    group: "sbx",
    usage: "sbx-set-mcp [<NAME>[=<url>]...] [--auth] [--project <id>]",
    summary:
      "Replace the MCP servers loaded into the sandboxes. NAME=url registers it with sbx if new, a bare NAME uses one sbx has registered. A removed one is unloaded, its registration stays; none clears them. --auth then opens the user's browser for each of them that needs a sign-in, and waits.",
    positionals: ["servers"],
    flags: ["auth", "project"],
    variadic: true,
  },
  {
    verb: "sbx-set-skills",
    group: "sbx",
    usage: `sbx-set-skills <${SBX_SKILLS_KINDS.join("|")}> <off|ro|rw> [--project <id>]`,
    summary: "Mount the agents' own skills or instructions file (CLAUDE.md, AGENTS.md) into the sandboxes, or not.",
    positionals: ["kind", "access"],
    flags: ["project"],
  },
  {
    verb: "sbx-set-skills-folder",
    group: "sbx",
    usage: "sbx-set-skills-folder [absolute-path] [--project <id>]",
    summary: "Mount one folder as every agent's skills instead of each one's own; no path goes back to their own.",
    positionals: ["path"],
    flags: ["project"],
  },
  {
    verb: "sbx-set-account",
    group: "sbx",
    usage: "sbx-set-account <on|off> [--project <id>]",
    summary:
      "Pass the account added in TET for the project's host to the sandboxes, which then see its token, or not. Only when the user asked.",
    positionals: ["value"],
    flags: ["project"],
  },
  {
    verb: "app-restart",
    group: "app",
    usage: "app-restart --confirm",
    summary: "Restart TET, ending every tab in every project, this one included. Only when the user asked.",
    positionals: [],
    flags: ["confirm"],
  },
  {
    verb: "env-request",
    group: "env",
    usage: "env-request <NAME> [NAME...] [--profile <name>]",
    summary:
      "Open TET's dialog for the user to type environment variables into; waits for the answer. Every missing one in one request. Kept in the profile the caller's project runs in, unless another is named. Saved values reach only tabs started afterwards: the asking tab keeps running as it is, so tell the user to restart it (restartRequired). One naming an agent's folder (CLAUDE_CONFIG_DIR) applies once the profile is applied (projects-set-env-profile) or TET is restarted (appRestartRequired).",
    positionals: ["names"],
    flags: ["profile"],
    variadic: true,
  },
  {
    verb: "env-list",
    group: "env",
    usage: "env-list [--profile <name>]",
    summary:
      "The environment variables TET sets (never their values) in the profile the caller's project runs in, or the one named; overridesMachine: the machine sets it too, and TET's value replaces it.",
    positionals: [],
    flags: ["profile"],
  },
  {
    verb: "env-profiles-list",
    group: "env",
    usage: "env-profiles-list",
    summary:
      "The environment profiles with the names of their variables and of the projects running in them. applied: the caller's project runs in it; default: a project added from now on gets it.",
    positionals: [],
  },
  {
    verb: "env-profiles-add",
    group: "env",
    usage: `env-profiles-add <name> [--color <${LABEL_COLORS.join("|")}>]`,
    summary: "Add an environment profile, with no variables yet; a project is moved into it by projects-set-env-profile.",
    positionals: ["name"],
    flags: ["color"],
  },
  {
    verb: "env-profiles-update",
    group: "env",
    usage: `env-profiles-update <profile> [--name <name>] [--color <${[...LABEL_COLORS, NO_COLOR].join("|")}>] [--default]`,
    summary:
      "Rename an environment profile, set the color of its projects' names, or make it the default, which a project added from now on gets; what is left out stays.",
    positionals: ["profile"],
    flags: ["name", "color", "default"],
  },
  {
    verb: "env-profiles-remove",
    group: "env",
    usage: "env-profiles-remove <profile> --confirm",
    summary:
      "Delete an environment profile with its variables, for good; not the default one, nor one a project runs in. Ask the user, then pass --confirm.",
    positionals: ["profile"],
    flags: ["confirm"],
  },
  {
    verb: "env-copy",
    group: "env",
    usage: "env-copy <NAME> --from <profile> [--as <NAME>] [--profile <name>] --confirm",
    summary:
      "Copy a variable with its value from another environment profile into the one the caller's project runs in, unless another is named. Applies as env-request's answer does. It hands the value to that profile's projects: ask the user, then pass --confirm.",
    positionals: ["name"],
    flags: ["from", "as", "profile", "confirm"],
  },
  {
    verb: "env-remove",
    group: "env",
    usage: "env-remove <NAME> [--profile <name>] --confirm",
    summary:
      "Delete an environment variable TET keeps with its value, for good, from the profile the caller's project runs in unless another is named: ask the user, then pass --confirm; one naming an agent's folder stays in use until the profile is applied (projects-set-env-profile) or TET is restarted.",
    positionals: ["name"],
    flags: ["profile", "confirm"],
  },
  {
    verb: "tabs-list",
    group: "tabs",
    usage: "tabs-list [TARGET]",
    summary: "The tabs of the repository or a worktree with their state, the session each tab's CLI named and its sandbox.",
    positionals: [],
    flags: [...TARGET],
    sandbox: "ownProject",
  },
  {
    verb: "tabs-output",
    group: "tabs",
    usage: "tabs-output <tab-id> [--kb <n>] [TARGET]",
    summary: "The last n KB (16) of what a tab's terminal shows, as text: scrollback and screen, or a fullscreen TUI's screen.",
    positionals: ["tabId"],
    flags: ["kb", ...TARGET],
    sandbox: "ownProject",
  },
  {
    verb: "events-tail",
    group: "tabs",
    usage: "events-tail [--tail <count>] [TARGET]",
    summary:
      "The latest hook reports, turn status changes, sessions named and claimed and closed tabs, with when each arrived; shows why a tab shows what it shows.",
    positionals: [],
    flags: ["tail", ...TARGET],
    sandbox: "ownProject",
  },
  {
    verb: "tabs-wait",
    group: "tabs",
    usage: `tabs-wait <tab-id> [--session] [--working] [--stopped] [--status <${TERMINAL_STATUSES.join("|")}>] [--timeout <seconds>] [TARGET]`,
    summary:
      "Wait until every condition given holds: a session (--session), working a turn (--working), not working one (--stopped; a pending question counts), a status. Exits 4 after the timeout (30 s).",
    positionals: ["tabId"],
    flags: ["session", "working", "stopped", "status", "timeout", ...TARGET],
    sandbox: "ownProject",
  },
  {
    verb: "tabs-keys",
    group: "tabs",
    usage: `tabs-keys <tab-id> <${Object.keys(TAB_KEYS).join("|")}>... [TARGET]`,
    summary:
      "Press keys in a tab, one after another, e.g. to answer a question tabs-output shows, or Enter to submit what tabs-text typed.",
    positionals: ["tabId", "keys"],
    flags: [...TARGET],
    variadic: true,
    sandbox: "ownProject",
  },
  {
    verb: "tabs-text",
    group: "tabs",
    usage: "tabs-text <tab-id> <text> [TARGET]",
    summary:
      "Type text into a tab as one paste, without Enter (a TUI takes a newline in it as a new line); submit it with tabs-keys <tab-id> enter.",
    positionals: ["tabId", "text"],
    flags: [...TARGET],
    sandbox: "ownProject",
  },
  {
    verb: "tabs-create",
    group: "tabs",
    usage: "tabs-create --agent <id> [--prompt <text>] [--background] [TARGET]",
    summary:
      "Open a terminal tab for an agent (an id from agents-list) and bring it to the front. With --prompt the agent starts on that task: the way to give another agent work.",
    positionals: [],
    flags: ["agent", "prompt", "background", ...TARGET],
    sandbox: "ownProject",
  },
  {
    verb: "tabs-hand-over",
    group: "tabs",
    usage: "tabs-hand-over <tab-id> --agent <id> [--background] [TARGET]",
    summary:
      "Open a tab of another agent (see agents-list) that takes over the tab's session by reading its transcript, e.g. after a usage limit, and bring it to the front. The first tab stays.",
    positionals: ["tabId"],
    flags: ["agent", "background", ...TARGET],
    sandbox: "ownProject",
  },
  {
    verb: "issues-send-to-agent",
    group: "issues",
    usage: "issues-send-to-agent <number> --agent <id> [--background] [TARGET]",
    summary:
      "Open a tab of an agent (see agents-list) on the project's issue, read from the tracker as the Issues section's Send to Agent does, and bring it to the front. Refused for an issue that has a session (issues-session): an issue has one.",
    positionals: ["number"],
    flags: ["agent", "background", ...TARGET],
    sandbox: "ownProject",
  },
  {
    verb: "issues-link-session",
    group: "issues",
    usage: "issues-link-session <number> <tab-id> [TARGET]",
    summary:
      "Link a tab's session to the project's issue, for the issue's tab to show it, as Send to Agent does; a tab with no session yet links the one it gets. An issue has one session and a session one issue: the link takes the place of the issue's session (`replacedSession`) and takes the session off the issue it was on (`movedFrom`).",
    positionals: ["number", "tabId"],
    flags: [...TARGET],
    sandbox: "ownProject",
  },
  {
    verb: "issues-unlink-session",
    group: "issues",
    usage: "issues-unlink-session <number> <tab-id> [TARGET]",
    summary: "Take a tab's session off the project's issue.",
    positionals: ["number", "tabId"],
    flags: [...TARGET],
    sandbox: "ownProject",
  },
  {
    verb: "issues-session",
    group: "issues",
    usage: "issues-session <number> [--project <id>]",
    summary:
      "The session linked to the project's issue, as its tab shows it: worktree (none: the repository), tabId, agentId, title, archived; null for none, or one whose repository or worktree is not open.",
    positionals: ["number"],
    flags: ["project"],
    sandbox: "ownProject",
  },
  {
    verb: "change-requests-send-to-agent",
    group: "change-requests",
    usage: "change-requests-send-to-agent <number> --agent <id> [--background] [TARGET]",
    summary:
      "Open a tab of an agent (see agents-list) on the project's pull or merge request, read from its host as the section's Send to Agent does, and bring it to the front. Refused for one that has a session (change-requests-session).",
    positionals: ["number"],
    flags: ["agent", "background", ...TARGET],
    sandbox: "ownProject",
  },
  {
    verb: "change-requests-link-session",
    group: "change-requests",
    usage: "change-requests-link-session <number> <tab-id> [TARGET]",
    summary:
      "Link a tab's session to the project's pull or merge request, as issues-link-session links one to an issue. A session has at most one of each: an issue and a pull or merge request.",
    positionals: ["number", "tabId"],
    flags: [...TARGET],
    sandbox: "ownProject",
  },
  {
    verb: "change-requests-unlink-session",
    group: "change-requests",
    usage: "change-requests-unlink-session <number> <tab-id> [TARGET]",
    summary: "Take a tab's session off the project's pull or merge request.",
    positionals: ["number", "tabId"],
    flags: [...TARGET],
    sandbox: "ownProject",
  },
  {
    verb: "change-requests-session",
    group: "change-requests",
    usage: "change-requests-session <number> [--project <id>]",
    summary: "The session linked to the project's pull or merge request, as issues-session answers an issue's.",
    positionals: ["number"],
    flags: ["project"],
    sandbox: "ownProject",
  },
  {
    verb: "contacts-send-to-agent",
    group: "contacts",
    usage: "contacts-send-to-agent <id> [<message-id>] --agent <id> [--background] [TARGET]",
    summary:
      "Open a tab of an agent (see agents-list) on a message of the project's contact (its id from contacts-read), or without one on what TET keeps of the contact, as Send to Agent in the contact's tab does, and bring it to the front. Refused for a contact that has a session in the project (contacts-session): a contact has one per project.",
    positionals: ["contact", "messageId"],
    flags: ["agent", "background", ...TARGET],
    sandbox: "ownProject",
  },
  {
    verb: "contacts-link-session",
    group: "contacts",
    usage: "contacts-link-session <id> <tab-id> [TARGET]",
    summary:
      "Link a tab's session to the project's contact, as issues-link-session links one to an issue. A session has at most one of each: an issue, a pull or merge request and a contact.",
    positionals: ["contact", "tabId"],
    flags: [...TARGET],
    sandbox: "ownProject",
  },
  {
    verb: "contacts-unlink-session",
    group: "contacts",
    usage: "contacts-unlink-session <id> <tab-id> [TARGET]",
    summary: "Take a tab's session off the project's contact.",
    positionals: ["contact", "tabId"],
    flags: [...TARGET],
    sandbox: "ownProject",
  },
  {
    verb: "contacts-session",
    group: "contacts",
    usage: "contacts-session <id> [--project <id>]",
    summary: "The session linked to the project's contact, as issues-session answers an issue's.",
    positionals: ["contact"],
    flags: ["project"],
    sandbox: "ownProject",
  },
  {
    verb: "commands-list",
    group: "tabs",
    usage: "commands-list [--project <id>]",
    summary: "The project's saved commands (tet.json): the names tabs-run-command takes.",
    positionals: [],
    flags: ["project"],
  },
  {
    verb: "issues-set-source",
    group: "issues",
    usage: "issues-set-source [<path>] [--project <id>]",
    summary:
      "Read the project's issues from another repository on its host, group/subgroup/name or its url, checked against the tracker and saved in tet.json as the path. No path goes back to the repository's own.",
    positionals: ["source"],
    flags: ["project"],
    sandbox: "ownProject",
  },
  {
    verb: "issues-get-source",
    group: "issues",
    usage: "issues-get-source [--project <id>]",
    summary:
      "Where the project's issues are read from: provider, host and repository path, the source tet.json names (null: the repository's own) and the accounts for the host, by user name in the order they are tried (none: the issues cannot be read).",
    positionals: [],
    flags: ["project"],
    sandbox: "ownProject",
  },
  {
    verb: "issues-unread",
    group: "issues",
    usage: "issues-unread [--project <id>]",
    summary: "The project's open issues the tracker created or changed since their tab last showed them (number, title, url, updatedAt).",
    positionals: [],
    flags: ["project"],
    sandbox: "ownProject",
  },
  {
    verb: "issues-mark-seen",
    group: "issues",
    usage: "issues-mark-seen [<number>] [--project <id>]",
    summary:
      "Count the issue as shown at its current update, so issues-unread leaves it out; without a number every issue created or changed until now. The Issues section shows it at its next refresh.",
    positionals: ["number"],
    flags: ["project"],
    sandbox: "ownProject",
  },
  {
    verb: "issues-list",
    group: "issues",
    usage: `issues-list [--state <${ISSUE_STATE_FILTERS.join("|")}>] [--author <login>] [--assignee <login>] [--label <name>[,<name>...]] [--project <id>]`,
    summary:
      "The project's issues read from the tracker as the Issues section lists them (number, title, url, open, author, assignee, createdAt, updatedAt, labels): the open ones, or those the filter narrows to; --label needs an issue to carry all of them.",
    positionals: [],
    flags: ["state", "author", "assignee", "label", "project"],
    sandbox: "ownProject",
  },
  {
    verb: "issues-latest",
    group: "issues",
    usage: `issues-latest [--state <${ISSUE_STATE_FILTERS.join("|")}>] [--author <login>] [--assignee <login>] [--label <name>[,<name>...]] [--project <id>]`,
    summary:
      "What the tracker says of the same list without sending it: how many issues it holds (total) and when the latest changed (updatedAt). Two answers that agree found nothing new.",
    positionals: [],
    flags: ["state", "author", "assignee", "label", "project"],
    sandbox: "ownProject",
  },
  {
    verb: "issues-filter-options",
    group: "issues",
    usage: "issues-filter-options [--project <id>]",
    summary:
      "What the Issues section's filters offer: the labels, and the people for --author and --assignee (each its login as name, and fullName where the host has one).",
    positionals: [],
    flags: ["project"],
    sandbox: "ownProject",
  },
  {
    verb: "issues-read",
    group: "issues",
    usage: "issues-read <number> [--project <id>]",
    summary:
      "One issue as its tab shows it: text (description), comments (each with the id issues-edit-comment takes), events and fields (each with the id issues-set-field takes, its kind and value).",
    positionals: ["number"],
    flags: ["project"],
    sandbox: "ownProject",
  },
  {
    verb: "issues-image",
    group: "issues",
    usage: "issues-image <source> [--project <id>]",
    summary:
      "An image of an issue's text, by the address its Markdown gives, as a data url (dataUrl; null where it takes no token or cannot be read).",
    positionals: ["source"],
    flags: ["project"],
    sandbox: "ownProject",
  },
  {
    verb: "issues-field-options",
    group: "issues",
    usage: "issues-field-options <number> <field> [--project <id>]",
    summary:
      "What a pick field of the issue (its id from issues-read) can be set to: each its name, and a person's fullName where the host has one.",
    positionals: ["number", "field"],
    flags: ["project"],
    sandbox: "ownProject",
  },
  {
    verb: "issues-set-field",
    group: "issues",
    usage: "issues-set-field <number> <field> [<value>...] [--date <YYYY-MM-DD>] [--summary <text>] [--remove <id>] [--project <id>]",
    summary:
      "Set a field of the issue (its id and kind from issues-read), as its kind takes it: a pick the names from issues-field-options (none empties it), a text, date or duration one value (none takes it off), a number, a flag on or off, a timelog a booking <time spent> [--date] [--summary] or --remove <id of a booking>.",
    positionals: ["number", "field", "value"],
    flags: ["date", "summary", "remove", "project"],
    variadic: true,
    sandbox: "ownProject",
  },
  {
    verb: "issues-create",
    group: "issues",
    usage: "issues-create <title> [<description>] [--confidential] [--project <id>]",
    summary:
      "Create an issue on the project's tracker; answers its number. --confidential shows it to the project's members alone, refused where the tracker has no such issues.",
    positionals: ["title", "description"],
    flags: ["confidential", "project"],
    sandbox: "ownProject",
  },
  {
    verb: "issues-update",
    group: "issues",
    usage: `issues-update <number> [--title <text>] [--description <text>] [--state <${ISSUE_STATES.join("|")}>] [--project <id>]`,
    summary: "Change the issue's title, text or state; what is left out stays. Its fields are set one at a time (issues-set-field).",
    positionals: ["number"],
    flags: ["title", "description", "state", "project"],
    sandbox: "ownProject",
  },
  {
    verb: "issues-delete",
    group: "issues",
    usage: "issues-delete <number> --confirm [--project <id>]",
    summary: "Delete the issue from the tracker, for good. Ask the user, then pass --confirm.",
    positionals: ["number"],
    flags: ["confirm", "project"],
    sandbox: "ownProject",
  },
  {
    verb: "issues-comment",
    group: "issues",
    usage: "issues-comment <number> <body> [--internal] [--project <id>]",
    summary:
      "Comment on the issue as the account of the project's host. --internal shows it to the project's members alone, refused where the tracker has no such comments.",
    positionals: ["number", "body"],
    flags: ["internal", "project"],
    sandbox: "ownProject",
  },
  {
    verb: "issues-edit-comment",
    group: "issues",
    usage: "issues-edit-comment <comment-id> <body> [--project <id>]",
    summary: "Replace the text of a comment (its id from issues-read).",
    positionals: ["commentId", "body"],
    flags: ["project"],
    sandbox: "ownProject",
  },
  {
    verb: "issues-delete-comment",
    group: "issues",
    usage: "issues-delete-comment <comment-id> --confirm [--project <id>]",
    summary: "Delete a comment (its id from issues-read), for good. Ask the user, then pass --confirm.",
    positionals: ["commentId"],
    flags: ["confirm", "project"],
    sandbox: "ownProject",
  },
  {
    verb: "issues-upload",
    group: "issues",
    usage: "issues-upload <path> [--project <id>]",
    summary:
      "Upload a file (absolute, or relative to the repository or worktree) to the tracker; answers the Markdown (markdown) that shows it in an issue's text, for issues-comment, issues-create or issues-update.",
    positionals: ["path"],
    flags: ["project"],
    sandbox: "ownRef",
  },
  {
    verb: "change-requests-list",
    group: "change-requests",
    usage: `change-requests-list [--state <${CHANGE_REQUEST_STATE_FILTERS.join("|")}>] [--author <login>] [--assignee <login>] [--reviewer <login>] [--label <name>[,<name>...]] [--project <id>]`,
    summary:
      "The pull or merge requests of the project's repository, read from its own remote as their section lists them (number, title, url, state, draft, checks, author, assignee, createdAt, updatedAt, labels): the open ones, or those the filter narrows to; a fork's are left out.",
    positionals: [],
    flags: ["state", "author", "assignee", "reviewer", "label", "project"],
    sandbox: "ownProject",
  },
  {
    verb: "change-requests-latest",
    group: "change-requests",
    usage: `change-requests-latest [--state <${CHANGE_REQUEST_STATE_FILTERS.join("|")}>] [--author <login>] [--assignee <login>] [--reviewer <login>] [--label <name>[,<name>...]] [--project <id>]`,
    summary:
      "What the host says of the same list without sending it: total, updatedAt and each one's checks. Two answers that agree found nothing new.",
    positionals: [],
    flags: ["state", "author", "assignee", "reviewer", "label", "project"],
    sandbox: "ownProject",
  },
  {
    verb: "change-requests-filter-options",
    group: "change-requests",
    usage: "change-requests-filter-options [--project <id>]",
    summary:
      "What the section's filters offer: the labels, and the people for --author, --assignee and --reviewer (each its login as name, and fullName where the host has one).",
    positionals: [],
    flags: ["project"],
    sandbox: "ownProject",
  },
  {
    verb: "change-requests-read",
    group: "change-requests",
    usage: "change-requests-read <number> [--project <id>]",
    summary:
      "One pull or merge request as its tab shows it: its state, draft and checks, its status (the names of the checks failed, conflicts, branches), text, comments, review threads, events and fields, as issues-read answers an issue.",
    positionals: ["number"],
    flags: ["project"],
    sandbox: "ownProject",
  },
  {
    verb: "change-requests-unread",
    group: "change-requests",
    usage: "change-requests-unread [--project <id>]",
    summary:
      "The project's open pull or merge requests the host created or changed, or whose checks failed, since their tab last showed them (number, title, url, updatedAt, checks).",
    positionals: [],
    flags: ["project"],
    sandbox: "ownProject",
  },
  {
    verb: "change-requests-mark-seen",
    group: "change-requests",
    usage: "change-requests-mark-seen [<number>] [--project <id>]",
    summary:
      "Count it as shown at its current update and checks, so change-requests-unread leaves it out; without a number every one created or changed until now.",
    positionals: ["number"],
    flags: ["project"],
    sandbox: "ownProject",
  },
  {
    verb: "change-requests-field-options",
    group: "change-requests",
    usage: "change-requests-field-options <number> <field> [--project <id>]",
    summary:
      "What a pick field of the pull or merge request (its id from change-requests-read) can be set to: each its name, and a person's fullName where the host has one.",
    positionals: ["number", "field"],
    flags: ["project"],
    sandbox: "ownProject",
  },
  {
    verb: "change-requests-set-field",
    group: "change-requests",
    usage: "change-requests-set-field <number> <field> [<value>...] [--project <id>]",
    summary: "Set a pick field of the pull or merge request (reviewers, assignees, labels) to the values given; none empties it.",
    positionals: ["number", "field", "value"],
    flags: ["project"],
    variadic: true,
    sandbox: "ownProject",
  },
  {
    verb: "change-requests-create",
    group: "change-requests",
    usage: `change-requests-create <title> [<description>] [--from <branch>] [--into <branch>] [--assignee <login>] [--reviewer <login>] ${Object.values(
      CHANGE_REQUEST_OPTION_FLAGS,
    )
      .map((flag) => `[--${flag} <on|off>]`)
      .join(" ")} [--confirm] [TARGET]`,
    summary:
      "Open a pull or merge request from a local branch (the checked-out one unless --from), pushed first where the remote lacks what it has. What is left out is as TET's dialog starts: the branch it merges into, the people last picked (an empty login: nobody) and the options as the project's last one had them; a draft is never set to auto-merge, and only one set to auto-merge is squashed. Answers the number (created), the url and what was applied, with why an assignee, reviewer, approval or auto-merge failed. Auto-merge has the host merge it once its checks passed, not taken back: ask the user, then pass --confirm.",
    positionals: ["title", "description"],
    flags: ["from", "into", "assignee", "reviewer", "confirm", ...Object.values(CHANGE_REQUEST_OPTION_FLAGS), ...TARGET],
    sandbox: "ownProject",
  },
  {
    verb: "change-requests-update",
    group: "change-requests",
    usage: `change-requests-update <number> [--title <text>] [--description <text>] [--state <${ISSUE_STATES.join("|")}>] [--project <id>]`,
    summary: "Change its title, text or state (close or reopen it); what is left out stays. It is merged by change-requests-merge alone.",
    positionals: ["number"],
    flags: ["title", "description", "state", "project"],
    sandbox: "ownProject",
  },
  {
    verb: "change-requests-comment",
    group: "change-requests",
    usage: "change-requests-comment <number> <body> [--internal] [--project <id>]",
    summary: "Comment on the pull or merge request as the account of the project's host; --internal as in issues-comment.",
    positionals: ["number", "body"],
    flags: ["internal", "project"],
    sandbox: "ownProject",
  },
  {
    verb: "change-requests-edit-comment",
    group: "change-requests",
    usage: "change-requests-edit-comment <comment-id> <body> [--project <id>]",
    summary: "Replace the text of a comment (its id from change-requests-read).",
    positionals: ["commentId", "body"],
    flags: ["project"],
    sandbox: "ownProject",
  },
  {
    verb: "change-requests-delete-comment",
    group: "change-requests",
    usage: "change-requests-delete-comment <comment-id> --confirm [--project <id>]",
    summary: "Delete a comment (its id from change-requests-read), for good. Ask the user, then pass --confirm.",
    positionals: ["commentId"],
    flags: ["confirm", "project"],
    sandbox: "ownProject",
  },
  {
    verb: "change-requests-delete",
    group: "change-requests",
    usage: "change-requests-delete <number> --confirm [--project <id>]",
    summary: "Permanently delete a GitLab merge request. Ask the user, then pass --confirm.",
    positionals: ["number"],
    flags: ["confirm", "project"],
    sandbox: "ownProject",
  },
  {
    verb: "change-requests-approve",
    group: "change-requests",
    usage: "change-requests-approve <number> [--project <id>]",
    summary: "Approve the pull or merge request as the account of the project's host, where the host lets it.",
    positionals: ["number"],
    flags: ["project"],
    sandbox: "ownProject",
  },
  {
    verb: "change-requests-merge",
    group: "change-requests",
    usage: "change-requests-merge <number> [--auto] --confirm [--project <id>]",
    summary:
      "Merge the pull or merge request by the repository's own method; --auto has the host merge it once its checks passed. Not taken back: ask the user, then pass --confirm.",
    positionals: ["number"],
    flags: ["auto", "confirm", "project"],
    sandbox: "ownProject",
  },
  {
    verb: "contacts-status",
    group: "contacts",
    usage: "contacts-status",
    summary:
      "Where the linked WhatsApp account and the mail account stand, as Settings shows them: the contacts' messages are read from them. What is sent there the user writes in the contact's tab; tet-ctl sends nothing.",
    positionals: [],
    sandbox: "any",
  },
  {
    verb: "contacts-list",
    group: "contacts",
    usage: `contacts-list [--all] [--channel <${CHANNELS.join("|")}>] [--project <id>]`,
    summary:
      "The project's contacts as the Contacts section lists them, the unread first, then those with a note not done, each newest message first: id, name (TET's, \"\" for none), company, notes, fields, projects, addresses, the newest message, whether it is unread and how many of its notes are not done (openNotes). --all lists every contact, those of no project too; --channel those writing on it.",
    positionals: [],
    flags: ["all", "channel", "project"],
    sandbox: "ownProject",
  },
  {
    verb: "contacts-unread",
    group: "contacts",
    usage: "contacts-unread [--project <id>]",
    summary: "The project's contacts with a message since their tab last showed them (id, the name shown, the newest message).",
    positionals: [],
    flags: ["project"],
    sandbox: "ownProject",
  },
  {
    verb: "contacts-read",
    group: "contacts",
    usage: `contacts-read <id> [--limit <count>] [--before <cursor>] [--channel <${CHANNELS.join("|")}>]`,
    summary:
      "A contact and its newest messages of every channel, the user's internal notes among them (channel note, never sent to the contact), oldest first (default 20), with their files fetched: a WhatsApp message's media, a mail's attachments and a note's files each carry `path`, where your tab reads the file, or `notFetched`, why there is none (a video, one over 20 MB, one no longer to be had); --channel reads that one's alone, without notes; `older`, where there are more, is the --before that reads the ones before them. Reading marks nothing read (contacts-mark-seen).",
    positionals: ["contact"],
    flags: ["limit", "before", "channel"],
    sandbox: "ownProject",
  },
  {
    verb: "contacts-mark-seen",
    group: "contacts",
    usage: "contacts-mark-seen <id>",
    summary:
      "Count the contact's messages as seen, as its tab does on screen. In TET alone: WhatsApp and the mail account are told nothing.",
    positionals: ["contact"],
    sandbox: "ownProject",
  },
  {
    verb: "contacts-set-done",
    group: "contacts",
    usage: "contacts-set-done <id> <message-id> <on|off>",
    summary: "Mark a message of the contact (its id from contacts-read) done, or no longer, as the check in the contact's tab does.",
    positionals: ["contact", "messageId", "value"],
    sandbox: "ownProject",
  },
  {
    verb: "contacts-add-note",
    group: "contacts",
    usage: "contacts-add-note <id> <text>",
    summary:
      "Post an internal note among the contact's messages, as the Note tab of the contact's tab does: kept in TET, never sent to the contact. Answers its id, which contacts-set-done takes.",
    positionals: ["contact", "text"],
    sandbox: "ownProject",
  },
  {
    verb: "contacts-create",
    group: "contacts",
    usage: "contacts-create [--name <text>] [--email <address>] [--phone <number>] [--project <id>]",
    summary:
      "Create a contact before they wrote, as New Contact... does: of an email address, a WhatsApp number with its country code (after + or 00) or both, assigned to the project; TET reads what they write from then on. Refused for an address another contact has already.",
    positionals: [],
    flags: ["name", "email", "phone", "project"],
    sandbox: "ownProject",
  },
  {
    verb: "contacts-update",
    group: "contacts",
    usage: "contacts-update <id> [--name <text>] [--company <text>] [--notes <text>]",
    summary:
      "Change what TET keeps of a contact: an empty --name gives back the name its channel gives, an empty --company or --notes empties it.",
    positionals: ["contact"],
    flags: ["name", "company", "notes"],
    sandbox: "ownProject",
  },
  {
    verb: "contacts-set-field",
    group: "contacts",
    usage: "contacts-set-field <id> <name> <value>",
    summary: "Add a field to a contact (a user id, a customer number), or change the value of the one of that name, in any case.",
    positionals: ["contact", "field", "value"],
    sandbox: "ownProject",
  },
  {
    verb: "contacts-remove-field",
    group: "contacts",
    usage: "contacts-remove-field <id> <name>",
    summary: "Take the field of that name, in any case, off a contact.",
    positionals: ["contact", "field"],
    sandbox: "ownProject",
  },
  {
    verb: "contacts-add-to-project",
    group: "contacts",
    usage: "contacts-add-to-project <id> [--project <id>]",
    summary: "Assign a contact to the project, for its section to list it and its messages to go to the project's agents.",
    positionals: ["contact"],
    flags: ["project"],
    sandbox: "ownProject",
  },
  {
    verb: "contacts-remove-from-project",
    group: "contacts",
    usage: "contacts-remove-from-project <id> [--project <id>]",
    summary: "Take a contact off the project; its session there is no longer linked to it.",
    positionals: ["contact"],
    flags: ["project"],
    sandbox: "ownProject",
  },
  {
    verb: "contacts-merge",
    group: "contacts",
    usage: "contacts-merge <id> --into <id>",
    summary:
      "Merge a contact into another, as Merge Into... does: its addresses, messages, projects, fields and sessions move there; name, company and notes stay the other's, unless it has none. contacts-detach splits an address off again.",
    positionals: ["contact"],
    flags: ["into"],
  },
  {
    verb: "contacts-detach",
    group: "contacts",
    usage: "contacts-detach <id> <address-id>",
    summary:
      "Split an address (its id from contacts-list) off a contact into a contact of its own, its messages along; refused for a contact's last address.",
    positionals: ["contact", "addressId"],
  },
  {
    verb: "contacts-add-mail-address",
    group: "contacts",
    usage: "contacts-add-mail-address <id> <email>",
    summary:
      "Add an email address to a contact; TET reads the mails from and to it. A contact that has the address already is merged into this one (`merged`).",
    positionals: ["contact", "email"],
  },
  {
    verb: "tabs-run-command",
    group: "tabs",
    usage: "tabs-run-command <name> [--background] [TARGET]",
    summary: "Run a saved command (tet.json) in a new tab of the repository or a worktree and bring it to the front.",
    positionals: ["name"],
    flags: ["background", ...TARGET],
  },
  {
    verb: "tabs-start",
    group: "tabs",
    usage: "tabs-start <tab-id> [--background] [TARGET]",
    summary: "Start a tab's process and bring it to the front.",
    positionals: ["tabId"],
    flags: ["background", ...TARGET],
    sandbox: "ownProject",
  },
  {
    verb: "tabs-restart",
    group: "tabs",
    usage: "tabs-restart <tab-id> [--background] [TARGET]",
    summary: "Restart a tab that stopped or could not start, as its menu's Restart does, and bring it to the front.",
    positionals: ["tabId"],
    flags: ["background", ...TARGET],
    sandbox: "ownProject",
  },
  {
    verb: "tabs-rename",
    group: "tabs",
    usage: "tabs-rename <tab-id> <title> [TARGET]",
    summary: "Rename a tab.",
    positionals: ["tabId", "title"],
    flags: [...TARGET],
    sandbox: "ownProject",
  },
  {
    verb: "tabs-close",
    group: "tabs",
    usage: "tabs-close <tab-id> [TARGET]",
    summary: "Close a tab and delete its session; tabs-archive keeps it.",
    positionals: ["tabId"],
    flags: [...TARGET],
    sandbox: "ownProject",
  },
  {
    verb: "tabs-archive",
    group: "tabs",
    usage: "tabs-archive <tab-id> [TARGET]",
    summary: "Close a tab and keep its session in the Archive; refused for a tab without one.",
    positionals: ["tabId"],
    flags: [...TARGET],
    sandbox: "ownProject",
  },
  {
    verb: "archive-list",
    group: "tabs",
    usage: "archive-list [TARGET]",
    summary: "The archived tabs of the repository or a worktree, as the Archive lists them.",
    positionals: [],
    flags: [...TARGET],
    sandbox: "ownProject",
  },
  {
    verb: "archive-reopen",
    group: "tabs",
    usage: "archive-reopen <tab-id> [--background] [TARGET]",
    summary: "Bring an archived tab (its tabId from archive-list) back, resuming its session, and to the front.",
    positionals: ["tabId"],
    flags: ["background", ...TARGET],
    sandbox: "ownProject",
  },
  {
    verb: "editor-open",
    group: "editor",
    usage: "editor-open <path> [--keep] [--background] [TARGET]",
    summary:
      "Open a repository-relative file in the preview tab of the repository or a worktree and bring it to the front; the next file replaces it, --keep gives it a tab of its own.",
    positionals: ["path"],
    flags: ["keep", "background", ...TARGET],
    sandbox: "ownRef",
    sandboxFile: "opened",
  },
  {
    verb: "issues-open",
    group: "issues",
    usage: "issues-open <number> [--keep] [--background] [TARGET]",
    summary:
      "Open the project's issue in the preview tab of the repository or a worktree and bring it to the front, for the user to read; the next file or issue replaces it, --keep gives it a tab of its own.",
    positionals: ["number"],
    flags: ["keep", "background", ...TARGET],
    sandbox: "ownProject",
  },
  {
    verb: "change-requests-open",
    group: "change-requests",
    usage: "change-requests-open <number> [--keep] [--background] [TARGET]",
    summary:
      "Open the project's pull or merge request in the preview tab of the repository or a worktree and bring it to the front, as issues-open opens an issue.",
    positionals: ["number"],
    flags: ["keep", "background", ...TARGET],
    sandbox: "ownProject",
  },
  {
    verb: "contacts-open",
    group: "contacts",
    usage: "contacts-open <id> [--keep] [--background] [TARGET]",
    summary: "Open a contact in the preview tab of the repository or a worktree and bring it to the front, as issues-open opens an issue.",
    positionals: ["contact"],
    flags: ["keep", "background", ...TARGET],
    sandbox: "ownProject",
  },
  {
    verb: "editor-get",
    group: "editor",
    usage: "editor-get [TARGET]",
    summary:
      "What the active editor tab shows: file, text, edited, read-only or preview. Use it to see what the user has open and is editing.",
    positionals: [],
    flags: [...TARGET],
    sandbox: "ownRef",
    sandboxFile: "path",
  },
  {
    verb: "editor-list",
    group: "editor",
    usage: "editor-list [TARGET]",
    summary: "The open editor tabs: file, preview, edited, read-only, and which is active. Use it to see what the user has open.",
    positionals: [],
    flags: [...TARGET],
    sandbox: "ownRef",
  },
  {
    verb: "explorer-list",
    group: "repository",
    usage: "explorer-list [TARGET]",
    summary:
      "What the Explorer lists for the repository or a worktree, tet.json's folders and excludes applied: what the user sees, which ls does not show.",
    positionals: [],
    flags: [...TARGET],
    sandbox: "ownRef",
  },
  // Every notice, from a sandbox too: a notice names no repository or worktree to narrow it to, and
  // among them are those a sandboxed tab's own start raised (sbxProblemNotices).
  {
    verb: "notices-list",
    group: "notices",
    usage: "notices-list",
    summary: "The latest notices the window showed the user (errors, warnings, results), oldest first.",
    positionals: [],
    sandbox: "any",
  },
  {
    verb: "notify",
    group: "notices",
    usage: `notify <message> [--title <text>] [--toast [--severity <${NOTICE_SEVERITIES.join("|")}>]]`,
    summary:
      "Show a desktop notification from TET's own process, the one with a desktop session, to call the user back: a long task is done or you need an answer. A desktop notification needs a --title. --toast shows a notice in TET's window instead, info unless --severity says otherwise; without a --title it is one line, with one two.",
    positionals: ["message"],
    flags: ["title", "toast", "severity"],
    sandbox: "any",
  },
  {
    verb: "hook",
    usage: "hook <event>",
    summary: `An agent's hook reports (${HOOK_EVENTS.join("|")}). Not for you to call.`,
    positionals: ["event"],
    unlisted: true,
    stdin: true,
    stdout: true,
    sandbox: "any",
  },
] as const satisfies readonly ControlVerb[];

/** The CLI answers `help` itself; the server refuses anything not listed as `unknown_verb`. */
export const CONTROL_VERBS: readonly ControlVerb[] = VERBS;

/** The server's handlers are keyed by it, so a verb without one, or a handler without a verb, does
 *  not compile. */
export type ControlVerbName = (typeof VERBS)[number]["verb"];

export const HELP_VERB = "help";

/** `T`, refused unless it holds every verb but `help`, and nothing else. */
type EveryVerb<T extends Record<Exclude<ControlVerbName, typeof HELP_VERB>, unknown> & Record<Exclude<keyof T, ControlVerbName>, never>> =
  T;

/** Whether the change waits for a restart to show. */
interface SettingSaved {
  saved: true;
  restartRequired: boolean;
}

/** The variables saved reach only tabs started afterwards, and one naming an agent's folder waits for
 *  its profile to be applied, or TET's restart. */
interface VariablesSaved {
  restartRequired: boolean;
  appRestartRequired: boolean;
}

/** An SBX Settings verb's answer, with what this machine could not apply. */
interface SbxSaved extends SettingSaved {
  notApplied?: SbxProblems;
}

/** A session linked to an issue or change request, its repository or worktree by name. */
type ControlLinkedSession = Omit<LinkedSession, "ref"> | null;

/** What `contacts-read` adds to a message's file: where the caller's tab reads it, or why it cannot. */
export type ReadFile = { path: string } | { notFetched: string };

/** A contact's message as `contacts-read` answers it, its files fetched. */
export type ReadMessage =
  | (Omit<WhatsAppMessage, "media"> & { media?: MessageMedia & ReadFile })
  | (Omit<MailMessage, "attachments"> & { attachments: (MailAttachment & ReadFile)[] })
  | (Omit<NoteMessage, "attachments"> & { attachments: (MailAttachment & ReadFile)[] });

/**
 * What each verb answers, as `ControlResponse.result`: the JSON an agent reads off `tet-ctl`, held
 * by the server's handlers (ctl-verb.ts's `Handlers`), so an answer that changes its shape does
 * not compile until it is changed here too. `help` is the CLI's own.
 */
export type ControlResults = EveryVerb<{
  version: { version: string; pid: number };
  "themes-list": { id: string; label: string; kind: ThemeKind }[];
  "keybinding-presets-list": { id: string; label: string }[];
  "agents-list": { id: AgentId; name: string; installed: boolean }[];
  "settings-get": AppSettings;
  "settings-set": SettingSaved;
  "projects-list": Project[];
  "repository-get": RepositoryState;
  "projects-add": Project;
  "projects-remove": { removed: string };
  "projects-set-env-profile": { applied: string };
  "env-request": { cancelled: true } | ({ saved: string[] } & VariablesSaved);
  "env-list": EnvVarInfo[];
  "env-profiles-list": {
    id: string;
    name: string;
    color: LabelColor | undefined;
    variables: string[];
    projects: string[];
    default: boolean;
    applied: boolean;
  }[];
  "env-profiles-add": { added: string };
  "env-profiles-update": { updated: string };
  "env-profiles-remove": { removed: string };
  "env-copy": { copied: string } & VariablesSaved;
  "env-remove": { removed: string };
  "tabs-list": InspectedTab[];
  "tabs-start": { started: string };
  "tabs-restart": { restarted: string };
  "tabs-wait": InspectedTab;
  "tabs-keys": { pressed: string };
  "tabs-text": { typed: string };
  "tabs-output": { output: string };
  "events-tail": ControlEvent[];
  "editor-open": { opened: string; keep: boolean };
  "editor-get": (EditorReport & { content: string | undefined }) | null;
  "editor-list": EditorListing[];
  "explorer-list": ExplorerListing;
  "notices-list": NoticeReport[];
  "tabs-create": TabDescriptor;
  "tabs-hand-over": TabDescriptor;
  "commands-list": { name: string | undefined; command: string; cwd: string | undefined; os: string | undefined }[];
  "tabs-run-command": TabDescriptor;
  "tabs-close": { closed: string };
  "tabs-archive": { archived: string };
  "archive-list": TabDescriptor[];
  "archive-reopen": { reopened: string };
  "tabs-rename": { renamed: string };
  "app-restart": { restarting: true };
  notify: { notified: true };
  hook: { stdout: string };
  "sbx-accounts-list": { accounts: string[]; account?: string; signedIn: boolean };
  "sbx-sign-in": { notKept?: string; signedIn: boolean; account: string };
  "sbx-get": {
    status: SbxStatus;
    settings: SbxProjectSettings;
    stored: SbxStoredLocal;
    problems: SbxProblems;
  };
  "sbx-set-enabled": SbxSaved;
  "sbx-set-ports": SbxSaved;
  "sbx-set-paths": SbxSaved;
  "sbx-set-hosts": SbxSaved;
  "sbx-set-environment": SbxSaved;
  /** With `--auth`, which of the servers wanting one were signed in, and why the others were not. */
  "sbx-set-mcp": SbxSaved & { signedIn?: string[]; notSignedIn?: Record<string, string> };
  "sbx-set-skills": SbxSaved;
  "sbx-set-skills-folder": SbxSaved;
  "sbx-set-account": SbxSaved;
  "worktrees-add": { projectId: string; worktree: string | undefined; branch: string; path: string };
  "worktrees-delete": { deleted: string };
  "worktrees-agent-merge":
    { status: string; path: string; files: string[]; next: string } | { status: string; base: string; branch: string };
  "issues-read": Omit<TrackedDetail, "avatars">;
  "issues-mark-seen": { seen: number | "all" };
  "issues-field-options": { options: TrackedOption[] };
  "issues-set-field": { set: string; value: TrackedFieldValue };
  "issues-update": { updated: number };
  "issues-edit-comment": { edited: string };
  "issues-delete-comment": { deleted: string };
  "issues-open": { opened: number; keep: boolean };
  "issues-send-to-agent": TabDescriptor;
  "issues-link-session": { linked: number; tabId: string; movedFrom: number | undefined; replacedSession: true | undefined };
  "issues-unlink-session": { unlinked: number; tabId: string };
  "issues-session": ControlLinkedSession;
  "issues-set-source": { source: string | null };
  "issues-get-source": IssueTrackerInfo;
  "issues-unread": Pick<Issue, "number" | "title" | "url" | "updatedAt">[];
  "issues-list": Omit<Issue, "avatars">[];
  "issues-latest": TrackedLatest;
  "issues-filter-options": { labels: string[]; people: TrackedOption[] };
  "issues-image": { dataUrl: string | null };
  "issues-create": { created: number };
  "issues-delete": { deleted: number };
  "issues-comment": { commented: number; internal: boolean };
  "issues-upload": { markdown: string };
  "change-requests-read": Omit<TrackedDetail, "avatars">;
  "change-requests-mark-seen": { seen: number | "all" };
  "change-requests-field-options": { options: TrackedOption[] };
  "change-requests-set-field": { set: string; value: TrackedFieldValue };
  "change-requests-update": { updated: number };
  "change-requests-edit-comment": { edited: string };
  "change-requests-delete-comment": { deleted: string };
  "change-requests-open": { opened: number; keep: boolean };
  "change-requests-send-to-agent": TabDescriptor;
  "change-requests-link-session": { linked: number; tabId: string; movedFrom: number | undefined; replacedSession: true | undefined };
  "change-requests-unlink-session": { unlinked: number; tabId: string };
  "change-requests-session": ControlLinkedSession;
  "change-requests-list": Omit<ChangeRequestRow, "avatars">[];
  "change-requests-latest": ChangeRequestsLatest;
  "change-requests-filter-options": { labels: string[]; people: TrackedOption[] };
  "change-requests-unread": (Pick<ChangeRequestRow, "number" | "title" | "url" | "updatedAt"> & { checks: ChecksState | undefined })[];
  "change-requests-create": { created: number; url: string } & Omit<ChangeRequestInput, "title" | "description"> & ChangeRequestFollowUps;
  "change-requests-comment": { commented: number; internal: boolean };
  "change-requests-delete": { deleted: number };
  "change-requests-approve": { approved: number };
  "change-requests-merge": { autoMerge: number } | { merged: number };
  "contacts-status": { whatsapp: WhatsAppStatus; mail: MailStatus };
  "contacts-list": Contact[];
  "contacts-unread": ({ id: number; name: string } & Pick<Contact, "last">)[];
  "contacts-read": { contact: Contact; messages: ReadMessage[]; older?: string };
  "contacts-mark-seen": { seen: number };
  "contacts-set-done": { messageId: string; done: boolean };
  "contacts-add-note": { messageId: string };
  "contacts-create": { created: number };
  "contacts-update": { updated: number };
  "contacts-set-field": { set: string; value: string };
  "contacts-remove-field": { removed: string };
  "contacts-add-to-project": { added: number; projectId: string };
  "contacts-remove-from-project": { removed: number; projectId: string };
  "contacts-merge": { merged: number; into: number };
  "contacts-detach": { detached: number; contact: number };
  "contacts-add-mail-address": { added: string; merged?: number };
  "contacts-open": { opened: number; keep: boolean };
  "contacts-send-to-agent": TabDescriptor;
  "contacts-link-session": { linked: number; tabId: string; movedFrom: number | undefined; replacedSession: true | undefined };
  "contacts-unlink-session": { unlinked: number; tabId: string };
  "contacts-session": ControlLinkedSession;
}>;

/** `tet-ctl`'s exit codes, for an agent to branch on. */
export const EXIT_CODES = {
  ok: 0,
  internal: 1,
  unauthorized: 2,
  usage: 3,
  /** `tabs-wait` gave up. */
  timeout: 4,
} as const;

/** Everything the caller could correct is `usage`. */
export const ERROR_EXIT_CODES: Record<ControlErrorCode, number> = {
  unauthorized: EXIT_CODES.unauthorized,
  internal: EXIT_CODES.internal,
  timeout: EXIT_CODES.timeout,
  unknown_verb: EXIT_CODES.usage,
  bad_args: EXIT_CODES.usage,
  not_found: EXIT_CODES.usage,
};
