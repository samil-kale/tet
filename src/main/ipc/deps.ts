import type { NoticeProgress, NoticeSeverity } from "../../shared/types/app";
import type { Requirements } from "../../shared/types/agents";
import type { TrackedKind } from "../../shared/types/providers";
import type { ChangeRequestDeps } from "../change-requests/create";
import type { ControlRecords } from "../ctl/ctl-records";
import type { ChangeRequestOps, IssueOps, TrackedOps } from "../ops";
import type { EnvRequests } from "../ctl/env-requests";
import type { EnvStore } from "../store/environment";
import type { GitLoginStore } from "../git/git-logins";
import type { RepositoryManager } from "../git/repository";
import type { TrackedDeps } from "../issues";
import type { ProjectDeps } from "../projects";
import type { ProjectStore } from "../store/project-store";
import type { AccountStore } from "../providers/accounts";
import type { RepositoryCache } from "../providers/repository-cache";
import type { SbxAccountStore } from "../sbx/sbx-accounts";
import type { SandboxChannel } from "../sbx/sbx-status";
import type { SbxLocalStore } from "../sbx/sbx-local";
import type { SettingsAccess } from "../store/settings";
import type { SessionManagerRegistry } from "../terminals/session-registry";
import type { Contacts } from "../contacts/contacts";

/** The singletons main.ts builds, for the renderer-facing IPC surface. */
export interface IpcDeps {
  store: ProjectStore;
  settings: SettingsAccess;
  accounts: AccountStore;
  repositoryCache: RepositoryCache;
  /** The logins typed into TET for git hosts without a credential helper. */
  logins: GitLoginStore;
  sbxLocal: SbxLocalStore;
  sbxAccounts: SbxAccountStore;
  /** What a sandboxed tab's checks read of TET, at each read. */
  sandboxChannel: () => SandboxChannel;
  /** The host whose account the project's host tabs get; undefined without one. */
  projectAccountHost: (projectId: string) => Promise<string | undefined>;
  environment: EnvStore;
  /** The environment of an agent TET runs itself, outside a tab: with the variables kept in TET as the
   *  project's tabs take them, the default profile's without one. */
  agentEnv: (projectId?: string) => Promise<NodeJS.ProcessEnv>;
  /** Shared with the control channel's `env-request`. */
  envRequests: EnvRequests;
  repositories: RepositoryManager;
  tabManagers: SessionManagerRegistry;
  /** The window's reports for the control verbs. */
  records: ControlRecords;
  /** Shared with the control channel (main.ts). */
  projectDeps: ProjectDeps;
  /** Shared with the control channel (main.ts). */
  trackedDeps: TrackedDeps;
  /** Shared with the control channel (main.ts). */
  changeRequestDeps: ChangeRequestDeps;
  /** issues.ts's `issueOps`, the same the control channel takes. */
  issues: IssueOps;
  /** change-requests/tracker.ts's `changeRequestOps`, the same the control channel takes. */
  changeRequests: ChangeRequestOps;
  /** tracked.ts's `trackedOps`, the same the control channel takes. */
  tracked: Record<TrackedKind, TrackedOps>;
  /** The contacts and their channels, WhatsApp and the mail account. */
  contacts: Contacts;
  /** Tells the user (Notices.tsx), as main.ts does; a handler with a dialog up answers it instead. */
  notice: (severity: NoticeSeverity, message: string) => void;
  /** A download's progress notice (Notices.tsx's `showProgress`), as the auto-update's. */
  noticeProgress: (progress: NoticeProgress) => void;
  /** The first requirements check, started while the window loads and after PATH is ready. */
  initialRequirements: Promise<Requirements>;
  /** Opens the stored projects, once, when the requirements are met; resolves once their ids are
   *  read, so the window's first list has them. */
  openWorkspace: (activeRefKey: string | null) => Promise<void>;
  /** main.ts's one way out, shared with the control channel's `app-restart`. */
  shutdown: (relaunch: boolean) => void;
}
