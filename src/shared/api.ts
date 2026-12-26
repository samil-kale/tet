import type { ActionResult } from "./types/action";
import type { AgentId, AgentInfo, AskModelsResult, Requirements, SuggestionResult } from "./types/agents";
import type { AppInfo, EditorReport, Notice, NoticeProgress, NoticeReport } from "./types/app";
import type { EnvAnswer, EnvProfile, EnvProfileEdit, EnvRequest, EnvSaveResult } from "./types/environment";
import type { CommitFileContent, ExplorerListing, FileContent, FileSearchQuery, FileSearchResult, FileWriteResult } from "./types/files";
import type {
  CheckoutTarget,
  CommitSearch,
  FileChange,
  GitActionResult,
  GitCommandResult,
  GitLogin,
  GraphCommit,
  RepositoryState,
  StashCommand,
} from "./types/git";
import type { AddRepositoryResult, Project, ProjectCommand, ProjectRef, ProjectsChange } from "./types/project";
import type {
  AddAccountResult,
  ChangeRequestCreateResult,
  ChangeRequestFindResult,
  ChangeRequestInput,
  ChangeRequestPeopleResult,
  ChangeRequestTargetResult,
  TrackedChange,
  IssueCreateResult,
  TrackedFieldOptionsResult,
  TrackedFieldValue,
  IssueFilter,
  TrackedFilterOptions,
  IssueLatestResult,
  IssueListResult,
  TrackedKind,
  TrackedReadResult,
  TrackedRef,
  TrackedSeenResult,
  ChangeRequestFilter,
  ChangeRequestLatestResult,
  ChangeRequestListResult,
  IssueUploadResult,
  IssueUploadSaveResult,
  ListRepositoriesResult,
  ProviderAccount,
  ProviderId,
  RemoteRepository,
} from "./types/providers";
import type {
  SbxAccount,
  SbxAccountEdit,
  SbxSkillsSettings,
  SbxRegisteredMcp,
  SbxSkillsSource,
  SbxLocalSave,
  SbxProblems,
  SbxProjectSettings,
  SbxSaveResult,
  SbxSignInResult,
  SbxStatus,
  SbxStoredLocal,
} from "./types/sbx";
import type { AppSettings, SettingsEdits } from "./types/settings";
import type {
  AddressAdded,
  Contact,
  ContactChange,
  ContactCreated,
  ContactEdit,
  ContactEdited,
  ContactMessages,
  MailSignIn,
  MailStatus,
  MediaResult,
  MediaSaveResult,
  MessageCursor,
  NewContact,
  NewNote,
  OutgoingMessage,
  PictureSize,
  WhatsAppStatus,
} from "./types/contacts";
import type {
  HandoverResult,
  LinkKind,
  LinkRef,
  LinkedSessionsResult,
  LinkResult,
  TabDescriptor,
  TabRef,
  TerminalOutput,
  TerminalStatus,
} from "./types/terminals";

export type Unsubscribe = () => void;

export interface TETApi {
  /** The programs TET cannot run without; the app shows only once they are there. */
  startup: {
    /** Runs the check and, when it passes, brings the stored projects up, the repository or worktree
     *  the window will show (`activeRefKey`) ahead of the others. */
    check: (activeRefKey: string | null) => Promise<Requirements>;
    /** Whether any agent CLI is installed now — what makes a project sbx-only. Spawns the checks
     *  fresh: ask where TET already refreshes host state, never on a timer. */
    anyAgentInstalled: () => Promise<boolean>;
    /** For the user who would rather install first. */
    quit: () => void;
  };
  app: {
    /** The settings dialog's Info tab. */
    info: () => Promise<AppInfo>;
    /** For `tet-ctl notices-list`. */
    reportNotice: (report: NoticeReport) => void;
    /** Ends every session and starts TET again, as `tet-ctl app-restart` does. */
    restart: () => void;
    /** The page has drawn what the user waits for (the workspace, or the requirements dialog):
     *  main shows the window. */
    drawn: () => void;
  };
  /** Docker Sandboxes, opt-in per project through the project row's "SBX Settings". */
  sbx: {
    /** All the dialog checks before showing its fields. Never cached, PATH re-read first. Per
     *  project: the policy must allow the project's folder. */
    status: (projectId: string) => Promise<SbxStatus>;
    /** Opens the OAuth page in the browser and waits; no terminal. */
    signInInBrowser: () => Promise<boolean>;
    /** Who sbx says is signed in; only once `status` said someone is. */
    signedInUser: () => Promise<string | undefined>;
    /** The access tokens kept for every project — never a token. */
    accounts: () => Promise<SbxAccount[]>;
    /** `sbx login` with `token`, or with the one kept for `accountId` when `token` is ""; the
     *  account is kept (or its token replaced) only once sbx took it. */
    signIn: (user: string, token: string, accountId?: string) => Promise<SbxSignInResult>;
    /** `sbx logout`, which stops every running sandbox; what sbx said on failing. */
    signOut: () => Promise<ActionResult>;
    /** The General tab's access token rows at Save; answers what refused them. */
    saveAccounts: (edits: SbxAccountEdit[]) => Promise<ActionResult>;
    /** Sets the machine-wide network policy to "balanced", Docker's recommended default. */
    initPolicy: () => Promise<boolean>;
    /** Kills a running `signInInBrowser`/`signedInUser`/`initPolicy`/`mcpSignIn` — the Cancel button. */
    cancelSetup: () => void;
    /** From tet.json. */
    getSettings: (projectId: string) => Promise<SbxProjectSettings>;
    /** What the dialog keeps on this machine — never a value. */
    stored: (projectId: string) => Promise<SbxStoredLocal>;
    /** The host whose account the project's tabs on this machine get; undefined without one. */
    projectAccountHost: (projectId: string) => Promise<string | undefined>;
    /** The agents installed here and what each brings of its own skills. */
    skillsSources: () => Promise<SbxSkillsSource[]>;
    /** The MCP servers sbx has registered, for the MCP tab's picker; undefined when sbx cannot say. */
    mcpRegistered: () => Promise<SbxRegisteredMcp[] | undefined>;
    /** Opens the browser for a registered MCP server's OAuth and waits; answers what sbx said on
     *  refusing. Killed by `cancelSetup`. */
    mcpSignIn: (name: string) => Promise<ActionResult>;
    /** Stores `local` (the values typed at this Save, the skills, the account's host) on this machine,
     *  then saves and applies the rows without a problem (sbx-settings.ts's saveProjectSbx); a sandbox
     *  whose folders changed is removed. */
    saveSettings: (projectId: string, request: SbxProjectSettings, local: SbxLocalSave) => Promise<SbxSaveResult>;
    /** What of the rows cannot be applied here, for their marks; `values` the env names that hold
     *  a value, as the rows have them; `status` the governance the dialog read (no check reads it
     *  again). */
    problems: (
      projectId: string,
      settings: SbxProjectSettings,
      skills: SbxSkillsSettings,
      values: Pick<SbxStoredLocal, "environment">,
      status: Pick<SbxStatus, "organization">,
    ) => Promise<SbxProblems>;
  };
  /** One set for the whole app. */
  settings: {
    get: () => Promise<AppSettings>;
    /** Writes the named keys and leaves the rest as stored (settings.ts's patch). A switch applies
     *  to agents set up after it. */
    patch: (edits: SettingsEdits) => Promise<void>;
  };
  projects: {
    list: () => Promise<Project[]>;
    /** Native folder picker opening at the first of `startPaths` on disk, or its nearest folder
     *  there; null when cancelled. */
    pickDirectory: (title: string, startPaths?: string[]) => Promise<string | null>;
    /** Native file picker, opening as `pickDirectory` does; null when cancelled. */
    pickFile: (title: string, startPaths?: string[]) => Promise<string | null>;
    /** Where the folder picker opens next: `directory`, or its parent when it is a repository root. */
    directoryToRemember: (directory: string) => Promise<string>;
    /** Opens the folder when it is a repository's root; a missing one, or one inside a repository,
     *  is an error. */
    open: (directory: string) => Promise<AddRepositoryResult>;
    /** `git clone` into `directory`/`name`; an account's token authenticates it, else `login`
     *  where the first try answered `loginUrl`. */
    clone: (url: string, directory: string, name: string, accountId?: string, login?: GitLogin) => Promise<AddRepositoryResult>;
    /** `git init` of `directory`, a folder `open` answered `notRepository` for (missing ones
     *  created), opened as a project. */
    initialize: (directory: string) => Promise<AddRepositoryResult>;
    /** Deletes the worktrees TET made with their branches, then TET's data of the project and its
     *  `tet.id`; the repository's folder stays. The caller confirms first when it has worktrees. */
    remove: (projectId: string) => Promise<GitCommandResult>;
    /** A worktree under `~/.tet/projects/<id>/worktrees` with a new branch of its own, `branch` at the
     *  default branch (`worktreeBase`), opened with its project. Worktree and branch are one: deleting
     *  either does both, renaming the branch renames the worktree. Announced as `onChanged`. */
    addWorktree: (projectId: string, branch: string) => Promise<AddRepositoryResult>;
    /** Unless `force`, answers `uncommitted` for a worktree with changes, closing nothing; else closes
     *  it and deletes its folder, then its branch — with `onRemote` the branch's upstream too. */
    deleteWorktree: (worktree: ProjectRef, options: { force: boolean; onRemote: boolean }) => Promise<GitActionResult>;
    /** The full dragged order of ids. */
    reorder: (projectIds: string[]) => Promise<void>;
    /** The project and its worktrees run in the environment profile from here on: every running tab of
     *  theirs is restarted, and an agent whose home is another folder there shows that one's sessions.
     *  Resolves once the old processes are gone. */
    setEnvProfile: (projectId: string, profileId: string) => Promise<ActionResult>;
    /** The agents whose home is another folder in that profile: `setEnvProfile` closes their tabs. */
    agentsMovedBy: (projectId: string, profileId: string) => Promise<AgentId[]>;
    /** A project or worktree was opened or closed, or what `Project` says of one changed. `show` is what the
     *  user (or tet-ctl) just opened, to make active. */
    onChanged: (listener: (payload: ProjectsChange & { projects: Project[] }) => void) => Unsubscribe;
  };
  providers: {
    accounts: () => Promise<ProviderAccount[]>;
    /** Validates the token against the host and stores it main-side. */
    addAccount: (provider: ProviderId, host: string, token: string) => Promise<AddAccountResult>;
    /** Answers why it could not be removed. */
    removeAccount: (accountId: string) => Promise<ActionResult>;
    /** The remote tab's group filter; "" (all) is a choice too. */
    setNamespace: (accountId: string, namespace: string) => Promise<void>;
    /** Most recently active first. */
    repositories: (accountId: string) => Promise<ListRepositoriesResult>;
    /** The last listing kept for the account, possibly stale; undefined when none was fetched yet. */
    cachedRepositories: (accountId: string) => Promise<RemoteRepository[] | undefined>;
  };
  issues: {
    /** At least the first `limit`, newest first, from the project's tracker; from `after` (a list's
     *  `after`) for a page more. */
    list: (projectId: string, filter: IssueFilter, limit: number, after?: string) => Promise<IssueListResult>;
    /** How many issues the filter leaves and when the latest changed: the list is read again once this
     *  differs from the `latest` of the list shown. */
    latest: (projectId: string, filter: IssueFilter) => Promise<IssueLatestResult>;
    filterOptions: (projectId: string) => Promise<TrackedFilterOptions>;
    create: (projectId: string, title: string, description: string, confidential: boolean) => Promise<IssueCreateResult>;
    /** For good, with its comments. */
    delete: (projectId: string, number: number) => Promise<ActionResult>;
    upload: (projectId: string, name: string, dataBase64: string) => Promise<IssueUploadResult>;
    /** The upload a link of an issue's text leads to, saved where the user picks; one leading to
     *  anything else is left to the caller (`IssueUploadSaveResult.upload`). */
    saveUpload: (projectId: string, source: string) => Promise<IssueUploadSaveResult>;
    /** Checks a path against the tracker and saves it in tet.json; empty removes it. Answers what
     *  refused it, for the question that is still up to show it at its field. */
    setSource: (projectId: string, source: string) => Promise<ActionResult>;
    /** Whether the project has a tracker to make issues on: its repository has a remote on a host TET
     *  has an account for. Read without asking the host. */
    hasTracker: (projectId: string) => Promise<boolean>;
  };
  /** The change requests section: the pull or merge requests of the project's repository's own remote,
   *  as `issues` reads its issues. */
  changeRequests: {
    /** As `issues.list`, of the repository's own branches. */
    list: (projectId: string, filter: ChangeRequestFilter, limit: number, after?: string) => Promise<ChangeRequestListResult>;
    /** As `issues.latest`, with each one's checks. */
    latest: (projectId: string, filter: ChangeRequestFilter) => Promise<ChangeRequestLatestResult>;
    filterOptions: (projectId: string) => Promise<TrackedFilterOptions>;
    approve: (projectId: string, number: number) => Promise<ActionResult>;
    /** By the repository's own method; `whenChecksPass` has the host merge it once they passed. The
     *  caller confirms first. */
    merge: (projectId: string, number: number, whenChecksPass: boolean) => Promise<ActionResult>;
  };
  /** An issue's tab and a change request's alike, by kind: what both read and write of their host,
   *  each answering its failure for the caller to notify (`issues` and `changeRequests` hold what one
   *  does alone). */
  tracked: {
    /** Whether the project has issues and change requests: neither without a remote on a host, else
     *  what its host has switched on. True where that cannot be read. */
    offered: (projectId: string) => Promise<Record<TrackedKind, boolean>>;
    /** It with its comments, for its tab and as the file a terminal it is dropped on reads. */
    read: (projectId: string, tracked: TrackedRef) => Promise<TrackedReadResult>;
    /** An image of its text that takes the account's token, as a data URL; null for any other. */
    image: (projectId: string, kind: TrackedKind, source: string) => Promise<string | null>;
    /** `internal` where its host has such comments (`IssueDetail.internalNotes`). */
    comment: (projectId: string, tracked: TrackedRef, body: string, internal: boolean) => Promise<ActionResult>;
    editComment: (projectId: string, kind: TrackedKind, id: string, body: string) => Promise<ActionResult>;
    deleteComment: (projectId: string, kind: TrackedKind, id: string) => Promise<ActionResult>;
    /** Its title, text or state; a change request is merged by `changeRequests.merge` alone. */
    update: (projectId: string, tracked: TrackedRef, change: TrackedChange) => Promise<ActionResult>;
    /** What a pick field of it can be set to. */
    fieldOptions: (projectId: string, tracked: TrackedRef, fieldId: string) => Promise<TrackedFieldOptionsResult>;
    setField: (projectId: string, tracked: TrackedRef, fieldId: string, value: TrackedFieldValue) => Promise<ActionResult>;
    /** Keeps its `updatedAt` as its tab showed it, and whether its checks had failed (`TrackedSeen`);
     *  a failure is logged. */
    markSeen: (projectId: string, tracked: TrackedRef, updatedAt: string, failed: boolean) => Promise<void>;
    /** Every one of the kind read, from now on: `TrackedSeen` starts afresh. */
    markAllSeen: (projectId: string, kind: TrackedKind) => Promise<TrackedSeenResult>;
    /** A new tab of the agent in the repository or worktree, read from the host, it the first prompt;
     *  the tab shows it as a file. Refused for one that has a session. */
    sendToAgent: (ref: ProjectRef, tracked: TrackedRef, agentId: AgentId) => Promise<HandoverResult>;
    /** The session linked to each of the project's issues, change requests or contacts, as its tab
     *  shows it (`LinkedSession`). */
    sessions: (projectId: string, kind: LinkKind) => Promise<LinkedSessionsResult>;
    /** A session of the project was linked to an issue, change request or contact, or taken off one, by
     *  hand; the tabs' own changes come as `tabs.onTabs` and `archive.onChanged`. */
    onSessionsChanged: (listener: (projectId: string) => void) => Unsubscribe;
  };
  env: {
    /** Never the values. */
    list: () => Promise<EnvProfile[]>;
    /** The Settings' Environment tab, whole, its checkbox with it. */
    save: (profiles: EnvProfileEdit[], encryptValues: boolean) => Promise<EnvSaveResult>;
    /** The profiles or their variables changed, whoever saved it. */
    onChanged: (listener: (profiles: EnvProfile[]) => void) => Unsubscribe;
    /** The dialog's Save (a row per variable) or Cancel (null): why it could not be saved, else nothing. */
    answer: (id: number, answer: EnvAnswer[] | null) => Promise<ActionResult>;
    /** An agent asked through `tet-ctl env-request`; one at a time. */
    onRequest: (listener: (request: EnvRequest) => void) => Unsubscribe;
    /** The asking agent is gone: the dialog of that request closes. */
    onWithdrawn: (listener: (id: number) => void) => Unsubscribe;
  };
  repository: {
    state: (ref: ProjectRef) => Promise<RepositoryState>;
    /** Schedules a refresh, for changes the watcher may have missed; the state arrives as a push. */
    refresh: (ref: ProjectRef) => Promise<void>;
    checkout: (ref: ProjectRef, target: CheckoutTarget) => Promise<GitCommandResult>;
    /** `git fetch --prune`. Also runs quietly on a timer (`AUTO_FETCH_INTERVAL_MS`). Each command
     *  reaching a remote takes the `login` typed after it answered `loginUrl`. */
    fetch: (ref: ProjectRef, login?: GitLogin) => Promise<GitCommandResult>;
    pull: (ref: ProjectRef, login?: GitLogin) => Promise<GitCommandResult>;
    /** Sets the upstream when there is none ("publish"). */
    push: (ref: ProjectRef, login?: GitLogin) => Promise<GitCommandResult>;
    /** The new url shows in the next state. */
    setRemoteUrl: (ref: ProjectRef, remote: string, url: string) => Promise<GitCommandResult>;
    /** Creates the branch off `startPoint` and switches to it. */
    createBranch: (ref: ProjectRef, name: string, startPoint: CheckoutTarget) => Promise<GitCommandResult>;
    renameBranch: (ref: ProjectRef, from: string, to: string) => Promise<GitCommandResult>;
    /** After `renameBranch`, for its upstream: publishes `name` on `remote`, as the branch's upstream,
     *  and deletes `previous` there. The caller confirms first. */
    renameRemoteBranch: (ref: ProjectRef, remote: string, name: string, previous: string, login?: GitLogin) => Promise<GitCommandResult>;
    /** The caller confirms first. The checked-out branch gives way to the default branch; `onRemote`
     *  deletes its upstream. */
    deleteBranch: (ref: ProjectRef, name: string, onRemote: boolean) => Promise<GitCommandResult>;
    /** A branch on a remote alone. The caller confirms first. */
    deleteRemoteBranch: (ref: ProjectRef, remote: string, name: string, login?: GitLogin) => Promise<GitCommandResult>;
    /** Into the current branch. A conflict is reported and left in the tree. */
    merge: (ref: ProjectRef, target: CheckoutTarget) => Promise<GitCommandResult>;
    /** Unless `confirmed`, answers `rewrites-pushed` instead where commits on the upstream would be
     *  rewritten; the caller asks and calls again. */
    rebase: (ref: ProjectRef, target: CheckoutTarget, confirmed: boolean) => Promise<GitActionResult>;
    /** Aborts `RepositoryState.operation`. */
    abort: (ref: ProjectRef) => Promise<GitCommandResult>;
    /** Always annotated, as in GitHub Desktop. */
    createTag: (ref: ProjectRef, name: string, target: CheckoutTarget, message: string) => Promise<GitCommandResult>;
    pushTag: (ref: ProjectRef, name: string, login?: GitLogin) => Promise<GitCommandResult>;
    deleteTag: (ref: ProjectRef, name: string, onRemote: boolean) => Promise<GitCommandResult>;
    /** The tag on the remote alone: a `deleteTag` whose remote half wanted a login, again. */
    deleteRemoteTag: (ref: ProjectRef, name: string, login?: GitLogin) => Promise<GitCommandResult>;
    /** Leaves HEAD detached. */
    checkoutTag: (ref: ProjectRef, name: string) => Promise<GitCommandResult>;
    /** Why these files, or all changes, cannot be committed — a conflict left unresolved — asked
     *  before the commit's question; nothing where they can. */
    commitRefusal: (ref: ProjectRef, paths?: string[]) => Promise<string | undefined>;
    /** Everything the changes list shows, untracked included. */
    commitAll: (ref: ProjectRef, message: string) => Promise<GitCommandResult>;
    /** These files alone, untracked included; nothing else staged goes with them. */
    commitPaths: (ref: ProjectRef, message: string, paths: string[]) => Promise<GitCommandResult>;
    /** The settings' `prompts.commitSuggesters` suggest one subject for all changes, or only `paths`. */
    suggestCommitMessage: (ref: ProjectRef, paths?: string[]) => Promise<SuggestionResult>;
    /** Kills the agent a running suggestion waits on (`suggestCommitMessage`,
     *  `suggestChangeRequest`) — its prompt's Cancel; one is up at a time. */
    cancelSuggestion: () => void;
    /** Where the pull or merge request of the local branch `from`, the checked-out one unless named,
     *  goes, read without asking the host; why it has none — no remote on a host, no account there,
     *  no branch to merge into. */
    changeRequestTarget: (ref: ProjectRef, from?: string) => Promise<ChangeRequestTargetResult>;
    /** The local branch `from`'s open pull or merge request, asked of its host. */
    findChangeRequest: (ref: ProjectRef, from: string) => Promise<ChangeRequestFindResult>;
    /** Who its host lets be assigned to one or review it, and the project's last picks among them. */
    changeRequestPeople: (ref: ProjectRef, from: string) => Promise<ChangeRequestPeopleResult>;
    /** The settings' `prompts.commitSuggesters` suggest the title and description of the local
     *  branch `from`'s pull or merge request into `into`, in the shape of a commit message: the first
     *  line is the title. */
    suggestChangeRequest: (ref: ProjectRef, from: string, into: string) => Promise<SuggestionResult>;
    /** Opens one from the local branch `input.from`, pushed first where the remote lacks what it has;
     *  a push wanting a login answers `loginUrl`, and the call again takes the `login` typed. */
    createChangeRequest: (ref: ProjectRef, input: ChangeRequestInput, login?: GitLogin) => Promise<ChangeRequestCreateResult>;
    /** Everything the changes list shows, untracked included. */
    stashPush: (ref: ProjectRef, message: string) => Promise<GitCommandResult>;
    /** By `StashEntry.sha`, looked up when it runs. */
    stash: (ref: ProjectRef, command: StashCommand, sha: string) => Promise<GitCommandResult>;
    /** The caller confirms first. Files go to the trash; where that fails the answer is `trash-failed`,
     *  and `permanently` deletes them instead. */
    discard: (ref: ProjectRef, paths: string[], permanently: boolean) => Promise<GitActionResult>;
    /** Appends the file, or its extension, to .gitignore. */
    ignore: (ref: ProjectRef, path: string, scope: "file" | "extension") => Promise<GitCommandResult>;
    /** With parent directories — the Explorer's "New File...". */
    createFile: (ref: ProjectRef, path: string) => Promise<ActionResult>;
    /** The Explorer's "New Folder...". */
    createFolder: (ref: ProjectRef, path: string) => Promise<ActionResult>;
    /** To the trash — the Explorer's "Delete...". */
    deletePath: (ref: ProjectRef, path: string) => Promise<ActionResult>;
    /** The Explorer's "Rename...". */
    renamePath: (ref: ProjectRef, from: string, to: string) => Promise<ActionResult>;
    /** tet.json's `folders` — "Add Folder to Explorer". */
    addFolder: (projectId: string, path: string) => Promise<ActionResult>;
    /** Removing the last one restores the whole repository as one tree. */
    removeFolder: (projectId: string, path: string) => Promise<ActionResult>;
    /** tet.json's `exclude` — "Exclude from Explorer". */
    excludePath: (projectId: string, path: string) => Promise<ActionResult>;
    listExplorer: (ref: ProjectRef) => Promise<ExplorerListing>;
    /** The Search section's matches, in the files the tree lists minus what git ignores. */
    searchFiles: (ref: ProjectRef, query: FileSearchQuery) => Promise<FileSearchResult>;
    readFile: (ref: ProjectRef, path: string) => Promise<FileContent>;
    /** The Graph's `limit` newest commits of HEAD, its upstream and the default branch, topologically
     *  ordered, after the `skip` newest; with `search`, only those it finds. */
    log: (ref: ProjectRef, limit: number, search?: CommitSearch, skip?: number) => Promise<GraphCommit[]>;
    /** The files a commit changed against its first parent (`parent` absent for a root commit). */
    commitFiles: (ref: ProjectRef, sha: string, parent: string | undefined) => Promise<FileChange[]>;
    /** One of them, both sides as the read-only diff shows them. */
    readCommitFile: (
      ref: ProjectRef,
      sha: string,
      parent: string | undefined,
      path: string,
      origPath: string | undefined,
    ) => Promise<CommitFileContent>;
    /** Nothing is written unless `expectedMtimeMs` matches the disk. */
    writeFile: (ref: ProjectRef, path: string, content: string, expectedMtimeMs: number) => Promise<FileWriteResult>;
    /** Git command, file watcher or refresh. */
    onState: (listener: (payload: { ref: ProjectRef; state: RepositoryState }) => void) => Unsubscribe;
    /** A working-tree entry appeared or vanished — ignored ones included, which no state reports. */
    onFilesChanged: (listener: (payload: { ref: ProjectRef }) => void) => Unsubscribe;
    /** The editor tabs' files, for `onFileChanged`; the whole set each time. */
    watchFiles: (ref: ProjectRef, paths: string[]) => Promise<void>;
    /** A `watchFiles` file was written, by anyone. */
    onFileChanged: (listener: (payload: { ref: ProjectRef; path: string }) => void) => Unsubscribe;
    /** For `tet-ctl editor-get` and `editor-list`; null once the tab is closed. */
    reportEditor: (ref: ProjectRef, tabId: string, report: EditorReport | null) => void;
    /** The repository's or worktree's active editor tab, which `editor-get` answers for. */
    reportActiveEditor: (ref: ProjectRef, tabId: string) => void;
    /** `tet-ctl editor-get` asks for the active editor tab's text; the listener answers. */
    onEditorContentRequest: (listener: (ref: ProjectRef) => string | undefined) => Unsubscribe;
    /** `tet-ctl editor-open`: in the preview tab, or kept with `--keep`; left behind the active tab
     *  with `--background`. `tet-ctl issues-open` and `change-requests-open` the same, with what they
     *  open as `tracked` and its `trackedFileName` as `path`; `contacts-open` with the contact's id as
     *  `contact` and its `contactFileName`. */
    onOpenEditor: (
      listener: (payload: {
        ref: ProjectRef;
        path: string;
        keep: boolean;
        background: boolean;
        tracked?: TrackedRef;
        contact?: number;
      }) => void,
    ) => Unsubscribe;
  };
  /** Saved shell commands, in the project root's tet.json so they travel with it. */
  commands: {
    list: (projectId: string) => Promise<ProjectCommand[]>;
    /** The whole list; add, remove and reorder all go through here. Answers what refused it, for
     *  the question that is still up to show it at its field. */
    save: (projectId: string, commands: ProjectCommand[]) => Promise<ActionResult>;
    /** A tab whose process is the command; null when nothing can run it. */
    run: (ref: ProjectRef, command: ProjectCommand) => Promise<TabDescriptor | null>;
    /** tet.json changed on disk, whoever wrote it: its commands as they now read. */
    onChanged: (listener: (payload: { projectId: string; commands: ProjectCommand[] }) => void) => Unsubscribe;
  };
  tabs: {
    list: (ref: ProjectRef) => Promise<TabDescriptor[]>;
    /** The session starts on first resize. */
    create: (ref: ProjectRef, agentId: AgentId) => Promise<TabDescriptor>;
    /** The window has brought back its own tabs: the plain shells it had open when it last closed
     *  come back under their ids where free, and the repository's or worktree's start ends. */
    restore: (ref: ProjectRef, shellIds: string[]) => void;
    /** Closes the tab and deletes its session for good, no archive. */
    close: (ref: ProjectRef, tabIds: string[]) => Promise<void>;
    /** Keeps the tab's session, archived until reopened (`archive.reopen`). */
    archive: (ref: ProjectRef, tabIds: string[]) => Promise<void>;
    /** Answers what the agent refused, for the question still up to show it at its field. */
    rename: (ref: ProjectRef, tabId: string, title: string) => Promise<ActionResult>;
    /** Links the tab's session to the project's issue, change request or contact in place of its own,
     *  as `tet-ctl issues-link-session` does, taking it off any other of its kind; answers what that
     *  changed, or what refused it. */
    link: (ref: ProjectRef, tabId: string, link: LinkRef) => Promise<LinkResult>;
    /** Takes the session of the tab, open or archived, off the project's issue, change request
     *  or contact; answers what refused it. */
    unlink: (ref: ProjectRef, tabId: string, link: LinkRef) => Promise<ActionResult>;
    /** A tab of `agentId` taking over this tab's session; this tab stays. */
    handOver: (ref: ProjectRef, tabId: string, agentId: AgentId) => Promise<HandoverResult>;
    /** A new tab of `agentId` resolving the conflicts left in the repository or worktree; refused
     *  where none are left. */
    resolveConflicts: (ref: ProjectRef, agentId: AgentId) => Promise<HandoverResult>;
    /** Respawns a saved command in the same tab. */
    restart: (ref: ProjectRef, tabId: string) => Promise<void>;
    /** Resumes the tab's session in the OS's own terminal, outside TET; the tab stays as it is. */
    openInTerminal: (ref: ProjectRef, tabId: string) => Promise<void>;
    /** Clears `finishedAt`. */
    seen: (ref: ProjectRef, tabId: string) => void;
    /** The active repository's or worktree's tabs on screen (focused window, no dialog); a turn
     *  there raises no notification. Sent whenever the set changes. */
    reportOnScreen: (ref: ProjectRef | null, tabIds: string[]) => void;
    input: (ref: ProjectRef, tabId: string, data: string) => void;
    /** The first resize starts the process (lazy spawn). */
    resize: (ref: ProjectRef, tabId: string, cols: number, rows: number) => void;
    /** The repository's or worktree's full tab list on every change. */
    onTabs: (listener: (payload: { ref: ProjectRef; tabs: TabDescriptor[] }) => void) => Unsubscribe;
    /** Tells main how many characters of a tab's output the terminal has parsed, so main can pause
     *  the tab's process while the window falls behind (AppWindow's flow control). */
    ackOutput: (ref: ProjectRef, tabId: string, length: number) => void;
    /** One message per flush for all terminals. */
    onOutput: (listener: (batch: TerminalOutput[]) => void) => Unsubscribe;
    onStatus: (listener: (payload: TabRef & { status: TerminalStatus }) => void) => Unsubscribe;
    /** Anything in the repository or worktree still starting (a CLI booting, sessions listing). */
    onStartupProgress: (listener: (payload: { ref: ProjectRef; show: boolean }) => void) => Unsubscribe;
    /** A tab the control channel opened, to bring to front. */
    onShow: (listener: (payload: TabRef) => void) => Unsubscribe;
    /** `tet-ctl tabs-output` asks for what a tab's terminal shows; the listener answers. */
    onTextRequest: (listener: (ref: ProjectRef, tabId: string) => Promise<string>) => Unsubscribe;
    /** onStartupProgress's current value. */
    starting: (ref: ProjectRef) => Promise<boolean>;
  };
  /** Tabs closed with their sessions kept (`tabs.archive`), per repository or worktree. */
  archive: {
    /** The archived tabs, newest archived or dragged first. */
    list: (ref: ProjectRef) => Promise<TabDescriptor[]>;
    /** Brings the archived tab back to the open ones, resuming its session. */
    reopen: (ref: ProjectRef, tabId: string) => Promise<ActionResult>;
    /** Renames the session behind an archived tab. */
    rename: (ref: ProjectRef, tabId: string, title: string) => Promise<ActionResult>;
    /** Deletes the session behind an archived tab. */
    delete: (ref: ProjectRef, tabId: string) => Promise<ActionResult>;
    /** A drag in the Archive lane: the tabs take `tabIds`' order, written down so it persists. */
    reorder: (ref: ProjectRef, tabIds: string[]) => Promise<ActionResult>;
    /** The repository's or worktree's full list of archived tabs on every change. */
    onChanged: (listener: (payload: { ref: ProjectRef; tabs: TabDescriptor[] }) => void) => Unsubscribe;
  };
  /** The contacts and their messages over every channel (the Contacts lane, a contact's tab). TET sends
   *  a contact what the user writes (`send`) and reacts with (`react`), and nothing else here does. */
  contacts: {
    /** Every contact: the unread first, then those with a note not done, each newest message first. */
    list: () => Promise<Contact[]>;
    /** The contacts as they now are, and those whose messages changed. */
    onChanged: (listener: (change: { contacts: Contact[]; messages: number[] }) => void) => Unsubscribe;
    /** The newest `limit` messages of the contact sent before `before`, of every channel, and its notes
     *  among them. */
    messages: (contactId: number, before: MessageCursor | undefined, limit: number) => Promise<ContactMessages>;
    /** Takes TET's name, the company, the notes, the fields or the projects of a contact; a project left
     *  out forgets the contact's session there. */
    update: (contactId: number, change: ContactChange) => Promise<ActionResult>;
    /** `fromId` merged into `intoId`, its addresses, projects and sessions with it; `fromId` is gone. */
    merge: (fromId: number, intoId: number) => Promise<ActionResult>;
    /** The address taken off the contact into a new one of its own, its messages with it. */
    detach: (contactId: number, addressId: number) => Promise<ActionResult>;
    /** The mail address added to the contact; the contact holding it already is merged in, named by
     *  `merged`. */
    addMailAddress: (contactId: number, email: string) => Promise<AddressAdded>;
    /** A contact the user created before they wrote; refused at the field whose address is none, or is
     *  another contact's. */
    create: (contact: NewContact) => Promise<ContactCreated>;
    /** The contact as the user edited it, all of it or nothing; refused at the address that is none, or
     *  is a contact's already. */
    saveEdit: (contactId: number, edit: ContactEdit) => Promise<ContactEdited>;
    /** The user saw the contact's messages up to `at`. */
    markSeen: (contactId: number, at: number) => void;
    /** The message marked done, or no longer; refused for one no longer kept. */
    setDone: (contactId: number, messageId: string, done: boolean) => Promise<ActionResult>;
    /** Sends the user's message to the contact's address; refused where the channel did not take it. */
    send: (contactId: number, message: OutgoingMessage) => Promise<ActionResult>;
    /** Posts the user's note among the contact's messages: kept in TET, never sent; refused where empty. */
    addNote: (contactId: number, note: NewNote) => Promise<ActionResult>;
    /** The note's text changed, its files left; refused where nothing would be left of it. */
    editNote: (contactId: number, noteId: string, text: string) => Promise<ActionResult>;
    /** The note deleted for good, its files with it. */
    deleteNote: (contactId: number, noteId: string) => Promise<ActionResult>;
    /** Sends the user's reaction to the WhatsApp message, in place of the one before, "" taking it back;
     *  refused where WhatsApp did not take it. */
    react: (contactId: number, messageId: string, emoji: string) => Promise<ActionResult>;
    /** A new tab of the agent in the repository or worktree, the message, what it is read with and the
     *  contact its first prompt, its media or attachments handed along, or without a message the
     *  contact alone; the tab's session is linked to the contact once it has one. Refused for a contact not in the project or with a session there
     *  already. */
    sendToAgent: (ref: ProjectRef, contactId: number, messageId: string | undefined, agentId: AgentId) => Promise<HandoverResult>;
    /** The message typed into the contact's session in the project without Enter, handed as `sendToAgent`
     *  hands it: an archived session reopened first, one not running typed into once it runs. Refused
     *  for a contact not in the project or without a session there, or a session waiting for an answer. */
    sendToSession: (projectId: string, contactId: number, messageId: string) => Promise<ActionResult>;
    /** A new tab of the agent in the repository or worktree that makes an issue of the message on the
     *  project's tracker and links its session to it, handed the message as `sendToAgent` hands it; the
     *  contact's session is left alone. Refused for a contact not in the project. */
    createIssue: (ref: ProjectRef, contactId: number, messageId: string, agentId: AgentId) => Promise<HandoverResult>;
    /** A WhatsApp message's media, fetched once and shown from a data URL; too large for one, it is opened. */
    media: (contactId: number, messageId: string) => Promise<MediaResult>;
    /** A WhatsApp address's profile picture of that size as a data URL, asked of WhatsApp once and kept;
     *  null where there is none to show, WhatsApp is not connected to ask, or it could not be fetched. */
    picture: (addressId: number, size: PictureSize) => Promise<string | null>;
    /** A message's media, or a mail's attachment by its `part`, with the system's own app; refused where
     *  it could not be fetched. */
    openMedia: (contactId: number, messageId: string, part?: string) => Promise<ActionResult>;
    /** A copy of a message's media, or of a mail's attachment by its `part`, saved where the user picks;
     *  refused where it could not be fetched or written. */
    saveMedia: (contactId: number, messageId: string, part?: string) => Promise<MediaSaveResult>;
  };
  /** The linked WhatsApp account (Settings' Contacts tab). */
  whatsapp: {
    status: () => Promise<WhatsAppStatus>;
    /** Every change of `status`: a new code to scan, linked, connected or not, unlinked. */
    onStatus: (listener: (status: WhatsAppStatus) => void) => Unsubscribe;
    /** Starts linking at once, like signing in; the codes arrive through `onStatus`. Again for new ones. */
    link: () => Promise<ActionResult>;
    /** Stops linking before the phone scanned a code. */
    cancelLink: () => void;
    /** Removes TET from the phone's linked devices and deletes its messages; the contacts stay. */
    unlink: () => Promise<ActionResult>;
  };
  /** The mail account, read over IMAP and sent from over SMTP (Settings' Contacts tab). */
  mail: {
    status: () => Promise<MailStatus>;
    /** Every change of `status`: signed in or out, connected or not, the password refused. */
    onStatus: (listener: (status: MailStatus) => void) => Unsubscribe;
    /** Signs in at once, as a host's account does; refused with the server's words where one of the
     *  two did not take the login. */
    signIn: (signIn: MailSignIn) => Promise<ActionResult>;
    /** Signs out at once, deleting the mails read; the contacts stay. */
    signOut: () => Promise<ActionResult>;
  };
  agents: {
    list: () => Promise<AgentInfo[]>;
    /** The installed agents that can suggest a value (`AgentAsk`), in registration order. */
    askable: () => Promise<AgentId[]>;
    /** The models `agentId` can suggest with. */
    askModels: (agentId: AgentId) => Promise<AskModelsResult>;
  };
  drops: {
    /** A dropped file's real path, or "" for content only. */
    pathOf: (file: File) => string;
    /** Saves pathless content into the tab's drops folder, returning its path on this machine, for
     *  handPaths like any other; null when the tab's repository or worktree is closed. */
    writeDrop: (ref: ProjectRef, tabId: string, name: string, dataBase64: string) => Promise<string | null>;
    /** The clipboard image, saved as writeDrop does; null without one. */
    clipboardImage: (ref: ProjectRef, tabId: string) => Promise<string | null>;
    /** Paths of this machine as the words the tab types: quoted for its input, a sandboxed tab's at
     *  their container path, what lies outside its sight mounted, a refused one left out. */
    handPaths: (ref: ProjectRef, tabId: string, paths: string[]) => Promise<string[]>;
  };
  shell: {
    openUrl: (url: string) => Promise<void>;
    /** A Markdown preview's https image as a data URL; null when it is none or too large. */
    fetchImage: (url: string) => Promise<string | null>;
    /** A path activated in a terminal: the repository-relative path for a file inside the
     *  repository, null when handed to the OS. */
    openFile: (ref: ProjectRef, path: string) => Promise<string | null>;
    /** Selected in the OS file manager. */
    revealFile: (ref: ProjectRef, path: string) => Promise<void>;
    /** With the OS's default app for the type. */
    openFileExternally: (ref: ProjectRef, path: string) => Promise<void>;
    /** In the OS file manager. */
    openProject: (ref: ProjectRef) => Promise<void>;
  };
  /** What the main process wants said — see Notice. */
  onNotice: (listener: (payload: Notice) => void) => Unsubscribe;
  /** A download the main process runs — see NoticeProgress. */
  onNoticeProgress: (listener: (payload: NoticeProgress) => void) => Unsubscribe;
  /** Read synchronously off `webPreferences.additionalArguments` before main.tsx runs. */
  initialTheme: string;
  /** From settings-access.ts's `applyTheme`, and after every page load. */
  onTheme: (listener: (themeId: string) => void) => Unsubscribe;
  /** window.ts's `isWaylandSession`, handed in the same way; terminals stay off WebGL there. */
  waylandSession: boolean;
  /** `GeneralSettings.backgroundGradient` as the window was built, handed in the same way. */
  initialBackgroundGradient: boolean;
  /** From settings-access.ts's patch, and after every page load. */
  onBackgroundGradient: (listener: (on: boolean) => void) => Unsubscribe;
}

/** window.ts's AppWindow.create hands `initialTheme`, `waylandSession` and `initialBackgroundGradient`
 *  to the preload through `webPreferences.additionalArguments`: the theme as `theme` + its id, the
 *  others as bare flags. */
export const WINDOW_ARGS = {
  theme: "--tet-theme=",
  wayland: "--tet-wayland",
  backgroundGradient: "--tet-background-gradient",
} as const;
