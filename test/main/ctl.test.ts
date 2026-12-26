import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { HOST_SIDE, SANDBOX_SIDE } from "../../src/shared/ctl-side";
import { PLATFORM } from "../../src/main/util/host-platform";
import { claudeAgent } from "../../src/main/agents/claude";
import { codexHookReply } from "../../src/main/agents/codex/hooks";
import { shellAgent } from "../../src/main/agents/shell";
import { systemPrompt } from "../../src/main/agents/system-prompt";
import { findControlPort } from "../../src/main/ctl/ctl-port";
import { HOST_CALLER } from "../../src/main/ctl/caller-side";
import { startControlServer } from "../../src/main/ctl/ctl-server";
import { verbs } from "../../src/main/ctl/ctl-verbs";
import { ControlError, type ControlDeps, type ControlTerminals } from "../../src/main/ctl/ctl-verb";
import type { EnvAsk } from "../../src/main/ctl/env-requests";
import type { Contact, ContactMessage } from "../../src/shared/types/contacts";
import type { EnvProfile, EnvProfileEdit } from "../../src/shared/types/environment";
import { START_PROFILE } from "../../src/main/store/environment";
import { tabControlToken } from "../../src/main/terminals/ctl-token";
import { CONTROL_ENV, CONTROL_GROUPS, CONTROL_VERBS, EXIT_CODES } from "../../src/shared/ctl";
import { EMPTY_REPOSITORY_STATE, refName, type FileChange, type GitActionResult, type WorktreeInfo } from "../../src/shared/types/git";
import type { ChangeRequestInput, ChangeRequestTargetResult, IssueDetail } from "../../src/shared/types/providers";
import { type Project, type ProjectCommand, type ProjectRef, refKeyOf } from "../../src/shared/types/project";
import {
  EMPTY_SBX_SETTINGS,
  EMPTY_SBX_SKILLS,
  type SbxSkillsSettings,
  type SbxLocalSave,
  type SbxProblems,
  type SbxProjectSettings,
  type SbxRegisteredMcp,
  type SbxStatus,
} from "../../src/shared/types/sbx";
import { type AppSettings, withSettings } from "../../src/shared/types/settings";
import type { TabDescriptor, TabRef } from "../../src/shared/types/terminals";
import { CLI, eventually, type Run, tempDir, tetCtl as runCli } from "../helpers";
import { spawn } from "node:child_process";
import { writeLaunchers } from "../../src/main/ctl/ctl-launcher";

/**
 * The control channel below the app: the real server on a loopback port, the real CLI as a child
 * process, and everything needing electron faked behind ControlDeps.
 */

const TOKEN = "test-token";

/** Its worktrees: "four" TET made, "five" made elsewhere. */
const PROJECT: Project = {
  id: "p1",
  path: "",
  name: "one",
  worktrees: [
    { path: "/wt/four", branch: "four", key: "k4" },
    { path: "/elsewhere/five", branch: "five" },
  ],
  sandboxed: false,
  envProfile: START_PROFILE,
};

const OTHER: Project = { id: "p2", path: "", name: "two", worktrees: [], sandboxed: false, envProfile: "work" };

/** PROJECT's worktree TET made. */
const WORKTREE: ProjectRef = { projectId: PROJECT.id, worktree: "k4" };

/** The worktrees of PROJECT's repository, as its repository state lists them. */
const WORKTREES: WorktreeInfo[] = [
  { path: "/repo/one", branch: "main", isRepository: true, current: false },
  { path: "/wt/four", branch: "four", base: "main", key: "k4", isRepository: false, current: false },
  { path: "/elsewhere/five", branch: "five", isRepository: false, current: false },
];

const OWN_TAB = "tab-own";

/** A tab of PROJECT whose process runs in its sbx sandbox. */
const SANDBOX_TAB = "tab-sbx";

/** The caller as SANDBOX_TAB, for `tetCtl`'s `env`. */
const FROM_SANDBOX = { [CONTROL_ENV.tabId]: SANDBOX_TAB };

/** The caller's own tab is a shell; "tab-2" an agent, with a session and a sandbox. */
function tab(tabId: string): TabDescriptor {
  return { tabId, agentId: tabId === OWN_TAB ? "shell" : "claude", title: "", status: "running" };
}

/** What the verbs did to the fakes. */
interface Calls {
  shown: [string, string][];
  closed: string[];
  /** Per tab archived or reopened, `archived:tabId` or `reopened:tabId`. */
  archived: string[];
  renamed: [string, string][];
  created: string[];
  /** `[tabId, agentId, sandboxOnly]` per handover. */
  handedOff: [string, string, boolean][];
  commands: string[];
  issueSources: [string, string][];
  /** `[refKey, number, keep, background]` per issue opened in a tab. */
  issuesOpened: [string, number, boolean, boolean][];
  /** `[refKey, number, agentId, sandboxOnly]` per tab opened on an issue. */
  issueAgents: [string, number, string, boolean][];
  /** `link:tabId:number` or `unlink:tabId:number` per session linked to an issue or taken off one. */
  issueLinks: string[];
  /** What each issue verb that reads or writes the tracker asked, as `verb:projectId:details`. */
  issueCalls: string[];
  /** What each contact verb asked of the contacts, as `call:contactId:details`. */
  contactCalls: string[];
  /** `[refKey, contactId, keep, background]` per contact opened. */
  contactsOpened: [string, number, boolean, boolean][];
  /** `[refKey, contactId, messageId, agentId, sandboxOnly]` per tab opened on a contact's message. */
  contactAgents: [string, number, string | undefined, string, boolean][];
  /** The same per tab opened to make an issue of a contact's message. */
  contactIssues: [string, number, string, string, boolean][];
  added: string[];
  removed: string[];
  /** `[projectId, profileId]` per environment profile applied to a project. */
  profilesApplied: [string, string][];
  /** The profiles a change of them left. */
  envChanges: EnvProfileEdit[][];
  /** Per change request opened. */
  changeRequestsCreated: ChangeRequestInput[];
  /** `[projectId, branch]` per worktrees-add, `[refKey, force]` per worktrees-delete. */
  worktreesAdded: [string, string][];
  worktreesDeleted: [string, boolean][];
  /** `[refKey, ref, fastForwardOnto]` per merge. */
  merges: [string, string, string | undefined][];
  /** `[tabId, hostPaths]` per path handed to a tab. */
  handed: [string, string[]][];
  shutdown: boolean[];
  desktopNotifications: [string, string, TabRef | undefined][];
  notices: [string, string, string | undefined, TabRef | undefined][];
  hooks: [string, string, string][];
  /** Each hook's own time — see ControlRequest.at. */
  hookTimes: (number | undefined)[];
  started: string[];
  restarted: string[];
  written: [string, string][];
  editorsOpened: [string, string, boolean][];
  /** One entry per `inspect`, the call `tabs-wait` polls. */
  inspected: string[];
  /** Per `env-request`, what the dialog was asked; the names of those whose caller left. */
  envAsks: EnvAsk[];
  envWithdrawn: string[][];
  /** Per SBX Settings save, the project, the configuration and what stays on this machine. */
  sbxSaved: [string, SbxProjectSettings, SbxLocalSave][];
  /** The users sbx was signed in as with a kept access token. */
  sbxSignedIn: string[];
  mcpSignedIn: string[];
}

/** What the window reported for PROJECT's active editor tab, a preview, beside a kept one. */
const ACTIVE_EDITOR = { path: "a.txt", loading: false, dirty: true, readOnly: false, preview: true };

const EDITOR_LISTING = [
  { path: "b.txt", loading: false, dirty: false, readOnly: false, preview: false, active: false },
  { ...ACTIVE_EDITOR, active: true },
];

/** What `editor-list` answers for PROJECT; a.txt holds unsaved changes. */
let editorListing = EDITOR_LISTING;

/** What the faked git does for worktrees-agent-merge: the branch the repository has checked out, the
 *  worktree's state, whether its merge conflicts or fails, the markers left, a fast-forward's and a
 *  delete's refusal. A conflicting merge leaves the worktree mid-merge, as git does. */
interface Merging {
  checkedOut: string;
  operation?: "merge";
  changes: FileChange[];
  merge?: "conflict" | "error";
  markers: string[];
  forwardError?: string;
  deleteRefused?: GitActionResult;
}

let merging: Merging;

/** Whether "tab-2" is mid-turn. */
let tab2Working: boolean;

/** What the window reported for the editor tabs of PROJECT's worktree. */
let worktreeEditors: typeof EDITOR_LISTING;

/** The session "tab-2" reports once set — what tabs-wait waits on. */
let tab2Session: string | undefined;

let workDir: string;

let port: number;

let server: { close: () => Promise<void> };

let settings: AppSettings;

/** Whether the faked settings patch says a theme waits for a restart. */
let themeWaits = false;

/** What the faked renameTab answers: an agent's refusal, as a real one can give. */
let refuseRename: string | undefined;

/** Why the faked archive.json cannot be written, and the project's profile not applied. */
let refuseArchive: string | undefined;
let refuseProfile: string | undefined;

/** Where the faked branch's change request goes, its open one, and what the push of it was refused with. */
let changeRequestTarget: ChangeRequestTargetResult;
let openChangeRequest: number | undefined;
let pushRefused: { error: string; loginUrl?: string } | undefined;
/** The change request people last picked in PROJECT. */
const LAST_PICKED = { assignee: "mira", reviewer: "jan" };

let calls: Calls;

/** The faked contacts: Mira is PROJECT's, on WhatsApp and mail, unread; Jan OTHER's, named by his
 *  mail alone; Ole no project's. */
let contactList: Contact[];

function contacts(): Contact[] {
  return [
    {
      id: 1,
      name: "Mira",
      company: "Keller Cars",
      notes: "",
      fields: [{ key: "Customer", value: "K-7" }],
      projects: [PROJECT.id],
      addresses: [
        { id: 11, channel: "whatsapp", phone: "49151000000", label: "Mira K." },
        { id: 12, channel: "mail", email: "mira@example.com", label: "" },
      ],
      last: { channel: "whatsapp", at: 2000, fromMe: false, text: "Is it ready?" },
      unread: true,
    },
    {
      id: 2,
      name: "",
      company: "",
      notes: "",
      fields: [],
      projects: [OTHER.id],
      addresses: [{ id: 21, channel: "mail", email: "jan@example.com", label: "Jan" }],
      last: { channel: "mail", at: 1000, fromMe: false, text: "Invoice" },
      unread: true,
    },
    {
      id: 3,
      name: "Ole",
      company: "",
      notes: "",
      fields: [],
      projects: [],
      addresses: [{ id: 31, channel: "mail", email: "ole@example.com", label: "" }],
      unread: false,
    },
  ];
}

/** Mira's messages, oldest first. */
const MIRA_MESSAGES: ContactMessage[] = [
  { channel: "whatsapp", id: "11:a", addressId: 11, at: 1000, fromMe: false, text: "Hello" },
  {
    channel: "mail",
    id: "12:b",
    addressId: 12,
    at: 1500,
    fromMe: true,
    text: "Almost",
    subject: "Your car",
    from: { name: "", email: "desk@example.com" },
    to: [{ name: "", email: "mira@example.com" }],
    cc: [],
    attachments: [],
  },
  { channel: "whatsapp", id: "11:c", addressId: 11, at: 2000, fromMe: false, text: "Is it ready?" },
];

/** The faked store: the names it keeps in its start profile, the default, and in another. */
let envNames: string[];
const WORK_NAMES = ["STRIPE_KEY"];

function envProfiles(): EnvProfile[] {
  const variables = (names: string[]) => names.map((name) => ({ name, overridesMachine: name === "PATH" }));
  return [
    { id: START_PROFILE, name: "Standard", isDefault: true, variables: variables(envNames), projects: [PROJECT.name] },
    { id: "work", name: "Work", color: "red", isDefault: false, variables: variables(WORK_NAMES), projects: [OTHER.name] },
    { id: "idle", name: "Idle", isDefault: false, variables: [], projects: [] },
  ];
}

/** What the faked dialog answers: the names saved, undefined for Cancel, or DIALOG_STAYS_OPEN to stay
 *  up until the caller leaves. */
let dialogAnswer: string[] | undefined;

const DIALOG_STAYS_OPEN = ["(stays open)"];

/** The faked SBX Settings: sbx's status, and what a save leaves behind. */
let sbxStatus: SbxStatus;

let sbxSettings: SbxProjectSettings;
/** The servers sbx lists as registered, and what its sign-in said for one it refused. */
let mcpRegistered: SbxRegisteredMcp[];
let mcpRefusal: Record<string, string>;

let sbxSkills: SbxSkillsSettings;
/** The host whose account is passed on, and the one of the project's account. */
let sbxAccountHost: string | undefined;
let projectAccountHost: string | undefined;

/** What the faked check finds, and so what a save leaves out. */
let sbxProblems: SbxProblems;

/** The users whose access tokens the faked store keeps; what the faked `sbx login` says on refusing,
 *  and whom it names while signed in. */
let sbxAccounts: string[];

let sbxRefusal: string | undefined;

let sbxUser: string | undefined;

/** Why the faked store could not keep a token sbx took. */
let sbxNotKept: string | undefined;

/** The terminals of the repository or a worktree, by its `refKey`. */
function terminalsOf(key: string): ControlTerminals {
  return {
    inspect: () => {
      calls.inspected.push(key);
      return [
        tab(OWN_TAB),
        {
          ...tab("tab-2"),
          sessionId: tab2Session,
          reportedSessionId: "reported-2",
          sandbox: "tet-claude-abc",
          ...(tab2Working && { inTurn: true }),
        },
      ];
    },
    // The caller's own tab is running: nothing to start or restart there.
    start: (tabId) => {
      calls.started.push(tabId);
      return tabId !== OWN_TAB;
    },
    restart: (tabId) => {
      calls.restarted.push(tabId);
      return tabId !== OWN_TAB;
    },
    write: (tabId, data) => {
      calls.written.push([tabId, data]);
    },
    // The caller's own tab's report, then tab-2's, which runs in the sandbox.
    events: () => [0, 1, 2, 3].map((at) => ({ at, tabId: at === 0 ? OWN_TAB : "tab-2", kind: "hook" as const, event: "stop" as const })),
    createTab: (agentId, sandboxOnly, prompt) => {
      calls.created.push(`${agentId}${sandboxOnly ? " (sandbox only)" : ""}${prompt === undefined ? "" : ` starting on "${prompt}"`}`);
      return tab("tab-new");
    },
    // The caller's own tab has no session to hand over, as a fresh one has none.
    handOver: async (tabId, agentId, sandboxOnly) => {
      calls.handedOff.push([tabId, agentId, sandboxOnly]);
      return tabId === OWN_TAB ? { ok: false, error: "This Shell tab has no session yet" } : { ok: true, tab: tab("tab-handover") };
    },
    createCommandTab: (command: ProjectCommand) => {
      calls.commands.push(command.command);
      return tab("tab-cmd");
    },
    closeTabs: async (tabIds) => {
      calls.closed.push(...tabIds);
    },
    // As TabSessionManager.archiveRefusal: a shell keeps no session, tab-2 has one once it reports it.
    archiveRefusal: (tabId) => (tabId === "tab-2" && tab2Session === undefined ? "This Claude Code tab has no session yet" : undefined),
    archiveTab: (tabId) => {
      if (refuseArchive !== undefined) {
        return { ok: false, error: refuseArchive };
      }
      calls.archived.push(`archived:${tabId}`);
      return { ok: true };
    },
    // One of this machine, one of the sandbox.
    archivedSnapshot: () => [tab("s-old"), { ...tab("s-sbx"), sandboxed: true }],
    reopenArchived: async (tabId) => {
      if (refuseArchive !== undefined) {
        return { ok: false, error: refuseArchive };
      }
      calls.archived.push(`reopened:${tabId}`);
      return { ok: true };
    },
    // A sandboxed tab sees the path at its container path, a host tab as it is.
    seenPaths: async (tabId, hostPaths) => {
      calls.handed.push([tabId, hostPaths]);
      return hostPaths.map((hostPath) => (tabId === SANDBOX_TAB ? `/sbx${hostPath}` : hostPath));
    },
    renameTab: async (tabId, title) => {
      calls.renamed.push([tabId, title]);
      return refuseRename === undefined ? { ok: true } : { ok: false, error: refuseRename };
    },
    // The caller's own tab is a shell, which keeps no session to link.
    link: (tabId, { kind, number }) => {
      calls.issueLinks.push(`link:${kind}:${tabId}:${number}`);
      return tabId === OWN_TAB ? { ok: false, error: "A Shell tab keeps no session" } : { ok: true, movedFrom: 3 };
    },
    unlink: (tabId, { kind, number }) => {
      calls.issueLinks.push(`unlink:${kind}:${tabId}:${number}`);
      return { ok: true };
    },
    hookEvent: (tabId, event, payload, at, side) => {
      calls.hooks.push([tabId, event, payload]);
      calls.hookTimes.push(at);
      // A Codex tab's answer, which is what a session start carries TET's system prompt in.
      const stdout = codexHookReply(event, side);
      if (tabId !== OWN_TAB) {
        return { stdout };
      }
      // As TabSessionManager.hookEvent: neither a session's start nor a prompt notifies.
      return event === "session-start" || event === "prompt-submit"
        ? { stdout }
        : { stdout, notification: { title: "Finished [Claude]", message: "Finished in one", mark: "finished", agentId: "claude" } };
    },
  };
}

function deps(): ControlDeps {
  const projects = [PROJECT, OTHER];
  const open = (ref: ProjectRef): boolean =>
    projects.some(
      (project) =>
        project.id === ref.projectId && (ref.worktree === undefined || project.worktrees.some((worktree) => worktree.key === ref.worktree)),
    );
  return {
    records: {
      editor: (ref) => (refKeyOf(ref) === PROJECT.id ? ACTIVE_EDITOR : undefined),
      editors: (ref) => (refKeyOf(ref) === PROJECT.id ? editorListing : refKeyOf(ref) === refKeyOf(WORKTREE) ? worktreeEditors : []),
      notices: () => [{ severity: "error", message: "Could not delete", at: 1 }],
    },
    projectRefPath: (ref) => {
      const project = projects.find((entry) => entry.id === ref.projectId);
      return ref.worktree === undefined ? project?.path : project?.worktrees.find((worktree) => worktree.key === ref.worktree)?.path;
    },
    editorContent: (ref) => Promise.resolve(refKeyOf(ref) === PROJECT.id ? "edited" : undefined),
    // The worktree's window question goes unanswered.
    terminalText: (ref, tabId) =>
      Promise.resolve(refKeyOf(ref) !== PROJECT.id ? undefined : tabId === OWN_TAB ? `${"x".repeat(2048)}end` : "bold line\nnext"),
    openEditor: (ref, filePath, keep) => {
      calls.editorsOpened.push([refKeyOf(ref), filePath, keep]);
    },
    version: "1.2.3",
    pid: 4242,
    store: { list: () => projects, get: (id) => projects.find((project) => project.id === id) },
    settings: {
      get: () => settings,
      // Stands in for main.ts's settingsAccess, which applies the theme and answers whether it waits.
      patch: (edits) => {
        settings = withSettings(settings, edits);
        return themeWaits;
      },
    },
    tabManagers: {
      get: (ref) => (open(ref) ? terminalsOf(refKeyOf(ref)) : undefined),
    },
    repositories: {
      get: (ref) =>
        open(ref)
          ? {
              at: { path: refKeyOf(ref) },
              started: () => Promise.resolve(),
              getState: () => ({
                ...EMPTY_REPOSITORY_STATE,
                head: `main-of-${refKeyOf(ref)}`,
                worktrees:
                  ref.projectId === OTHER.id
                    ? []
                    : WORKTREES.map((worktree) => (worktree.isRepository ? { ...worktree, branch: merging.checkedOut } : worktree)),
                ...(ref.worktree !== undefined && { operation: merging.operation, changes: merging.changes }),
              }),
              merge: async (target, fastForwardOnto) => {
                calls.merges.push([refKeyOf(ref), refName(target), fastForwardOnto]);
                if (fastForwardOnto !== undefined) {
                  return merging.forwardError === undefined ? { ok: true } : { ok: false, error: merging.forwardError };
                }
                if (merging.merge === "conflict") {
                  merging.operation = "merge";
                  merging.changes = [{ path: "a.ts", status: "conflicted" }];
                  return { ok: false, error: "CONFLICT (content): Merge conflict in a.ts" };
                }
                return merging.merge === "error" ? { ok: false, error: "fatal: refusing to merge unrelated histories" } : { ok: true };
              },
              refresh: async () => ({ ...EMPTY_REPOSITORY_STATE, head: `main-of-${refKeyOf(ref)}` }),
              conflictMarkers: async () => merging.markers,
              listExplorer: async () => ({
                files: [`${refKeyOf(ref)}.txt`],
                emptyDirs: [],
                compactFolders: true,
                sortOrder: "default" as const,
              }),
            }
          : undefined,
    },
    listAgents: async () => [{ id: "shell", name: "Shell", installed: true }],
    agents: [claudeAgent, shellAgent],
    // Installed wherever asked: the list is the agent's own.
    askModels: async (agent) => ({ models: await agent.ask!.models(agent.executable(), "", {}) }),
    addProject: async (directory) => {
      calls.added.push(directory);
      return directory === "/nowhere"
        ? { ok: false, error: "/nowhere is not a folder" }
        : { ok: true, project: { id: "p3", path: directory, name: "three", worktrees: [], sandboxed: false, envProfile: START_PROFILE } };
    },
    removeProject: async (id) => {
      calls.removed.push(id);
      return { ok: true };
    },
    setProjectEnvProfile: async (projectId, profileId) => {
      if (refuseProfile !== undefined) {
        return { ok: false, error: refuseProfile };
      }
      calls.profilesApplied.push([projectId, profileId]);
      return { ok: true };
    },
    addWorktree: async (projectId, branch) => {
      calls.worktreesAdded.push([projectId, branch]);
      return branch === "taken"
        ? { ok: false, error: "fatal: a branch named 'taken' already exists" }
        : {
            ok: true,
            project: { ...PROJECT, worktrees: [...PROJECT.worktrees, { path: `/wt/${branch}`, branch, key: "k5" }] },
            worktree: "k5",
          };
    },
    deleteWorktree: async (worktree, force) => {
      calls.worktreesDeleted.push([refKeyOf(worktree), force]);
      return force ? { ok: true } : (merging.deleteRefused ?? { ok: true });
    },
    readCommands: async () => [{ command: "npm run build", name: "build" }],
    issues: {
      // What only the window asks: the Issues section's page and an upload saved.
      source: async () => undefined,
      page: async () => ({ items: [] }),
      uploadName: async () => undefined,
      saveUpload: async () => undefined,
      setSource: async (projectId, source) => {
        if (source === "no/such") {
          throw new Error("404 Not Found");
        }
        calls.issueSources.push([projectId, source]);
        return source.replace("https://host/", "") || undefined;
      },
      tracker: async (projectId) => ({
        provider: "gitlab",
        host: "gitlab.example.com",
        path: `${projectId}/tracker`,
        source: null,
        accounts: ["skale"],
      }),
      // The other project has no account for its tracker's host.
      unread: async (projectId) => {
        if (projectId === OTHER.id) {
          throw new Error("No account for gitlab.example.com: add one under Accounts in Settings");
        }
        return [
          {
            number: 7,
            title: "Changed",
            url: "https://gitlab.example.com/g/r/-/issues/7",
            open: true,
            author: "mira",
            createdAt: "2026-11-01T00:00:00Z",
            updatedAt: "2026-11-06T09:00:00Z",
            labels: ["bug"],
            avatars: {},
          },
        ];
      },
      list: async (projectId, filter) => {
        calls.issueCalls.push(`list:${projectId}:${JSON.stringify(filter)}`);
        return [
          {
            number: 7,
            title: "Changed",
            url: "https://gitlab.example.com/g/r/-/issues/7",
            open: true,
            author: "mira",
            createdAt: "2026-11-01T00:00:00Z",
            updatedAt: "2026-11-06T09:00:00Z",
            labels: ["bug"],
            avatars: { mira: "https://gitlab.example.com/mira.png" },
          },
        ];
      },
      latest: async (projectId, filter) => {
        calls.issueCalls.push(`latest:${projectId}:${JSON.stringify(filter)}`);
        return { total: 1, updatedAt: "2026-11-06T09:00:00Z" };
      },
      filterOptions: async () => ({ labels: ["bug"], people: [{ name: "mira", fullName: "Mira Berg" }] }),
      create: async (projectId, title, body, confidential) => {
        calls.issueCalls.push(`create:${projectId}:${title}:${body}:${confidential}`);
        return 51;
      },
      delete: async (_projectId, number) => {
        calls.issueCalls.push(`delete:${number}`);
      },
      upload: async (_projectId, name, bytes) => {
        calls.issueCalls.push(`upload:${name}:${bytes.toString("utf8")}`);
        return `![${name}](/uploads/${name})`;
      },
    },
    changeRequests: {
      kind: async () => undefined,
      page: async () => ({ items: [] }),
      list: async () => [],
      latest: async () => ({ total: 0, checks: "" }),
      filterOptions: async () => ({ labels: [], people: [] }),
      unread: async () => [],
      approve: async () => undefined,
      merge: async () => undefined,
    },
    changeRequestTarget: (_ref, from) => (from === "gone" ? { refusal: "There is no local branch gone" } : changeRequestTarget),
    findChangeRequest: async () => ({
      ok: true,
      open: openChangeRequest === undefined ? undefined : { number: openChangeRequest, url: "https://gitlab.example.com/open" },
    }),
    changeRequestPeople: async () => ({ ok: true, people: [], ...LAST_PICKED }),
    createChangeRequest: async (_ref, input) => {
      if (pushRefused !== undefined) {
        return { ok: false, ...pushRefused };
      }
      calls.changeRequestsCreated.push(input);
      return {
        ok: true,
        number: 42,
        url: "https://gitlab.example.com/42",
        ...(input.reviewer === "nobody" && { reviewError: "unknown user" }),
      };
    },
    tracked: {
      issue: {
        nameOf: (number) => `issue #${number}`,
        agentFile: async () => ({ content: "", prompt: "" }),
        markSeen: async (projectId, number) => {
          calls.issueCalls.push(`seen:${projectId}:${number ?? "all"}`);
        },
        read: async (_projectId, number) => {
          if (number === 404) {
            throw new Error("404 Not Found");
          }
          const detail: IssueDetail = {
            number,
            title: "Changed",
            url: `https://gitlab.example.com/g/r/-/issues/${number}`,
            open: true,
            author: "mira",
            createdAt: "2026-11-01T00:00:00Z",
            updatedAt: "2026-11-06T09:00:00Z",
            labels: ["bug"],
            avatars: { mira: "https://gitlab.example.com/mira.png" },
            provider: "gitlab",
            description: "The text",
            comments: [{ id: "note-1", author: "mira", createdAt: "2026-11-02T00:00:00Z", body: "A comment" }],
            events: [],
            fields: [
              { id: "labels", name: "Labels", editable: true, kind: "pick", value: ["bug"], several: true, shown: "labels" },
              { id: "milestone", name: "Milestone", editable: true, kind: "pick", value: [], several: false, shown: "text" },
              { id: "weight", name: "Weight", editable: true, kind: "number" },
              { id: "due", name: "Due date", editable: true, kind: "date" },
              { id: "confidential", name: "Confidential", editable: true, kind: "flag", value: false },
              { id: "time", name: "Time", editable: true, kind: "timelog", entries: [] },
              { id: "type", name: "Type", editable: false, kind: "text", value: "Issue" },
            ],
          };
          return { detail, markdown: "" };
        },
        image: async (_projectId, source) => (source === "missing.png" ? null : `data:image/png;base64,${source}`),
        fieldOptions: async (_projectId, number, fieldId) => [{ name: `${number}:${fieldId}` }],
        setField: async (_projectId, number, fieldId, value) => {
          calls.issueCalls.push(`field:${number}:${fieldId}:${JSON.stringify(value)}`);
        },
        update: async (_projectId, number, change) => {
          calls.issueCalls.push(`update:${number}:${JSON.stringify(change)}`);
        },
        comment: async (_projectId, number, body, internal) => {
          calls.issueCalls.push(`comment:${number}:${body}:${internal}`);
        },
        editComment: async (_projectId, id, body) => {
          calls.issueCalls.push(`edit-comment:${id}:${body}`);
        },
        deleteComment: async (_projectId, id) => {
          calls.issueCalls.push(`delete-comment:${id}`);
        },
      },
      "change-request": {
        nameOf: (number) => `change request ${number}`,
        read: async () => {
          throw new Error("404 Not Found");
        },
        agentFile: async () => ({ content: "", prompt: "" }),
        image: async () => null,
        fieldOptions: async () => [],
        setField: async () => undefined,
        update: async () => undefined,
        // As tracked.ts: no host keeps an internal one.
        comment: async (_projectId, number, body, internal) => {
          if (internal) {
            throw new Error("A pull or merge request has no internal comments");
          }
          calls.issueCalls.push(`change-request-comment:${number}:${body}`);
        },
        editComment: async () => undefined,
        deleteComment: async () => undefined,
        markSeen: async () => undefined,
      },
    },
    openTracked: (ref, { number }, keep, background) => {
      calls.issuesOpened.push([refKeyOf(ref), number, keep, background]);
    },
    sendTrackedToAgent: async (ref, { number }, agentId, sandboxOnly) => {
      calls.issueAgents.push([refKeyOf(ref), number, agentId, sandboxOnly]);
      return number === 404 ? { ok: false, error: "404 Not Found" } : { ok: true, tab: tab("tab-issue") };
    },
    // Issue 7 has a open session in the repository, issue 8 an archived one in the worktree;
    // Mira one in the repository.
    linkedSession: (projectId, { kind, number }) =>
      kind === "contact" && projectId === PROJECT.id && number === 1
        ? { ref: { projectId }, tabId: "tab-2", agentId: "claude", title: "Mira's car", archived: false }
        : projectId !== PROJECT.id || kind !== "issue"
          ? undefined
          : number === 7
            ? { ref: { projectId }, tabId: "tab-2", agentId: "claude", title: "Fix it", archived: false }
            : number === 8
              ? { ref: WORKTREE, worktree: "four", tabId: "s-old", agentId: "claude", title: "", archived: true }
              : undefined,
    contacts: {
      list: async () => structuredClone(contactList),
      get: async (contactId) => structuredClone(contactList.find((contact) => contact.id === contactId)),
      // As the store: oldest first, those before the cursor, of the channel alone where one is given.
      messages: async (contactId, before, limit, channel) => {
        calls.contactCalls.push(`messages:${contactId}:${before ? `${before.at}:${before.id}` : "-"}:${limit}:${channel ?? "all"}`);
        const kept = (contactId === 1 ? MIRA_MESSAGES : []).filter(
          (message) => (before === undefined || message.at < before.at) && (channel === undefined || message.channel === channel),
        );
        return { messages: kept.slice(-limit), more: kept.length > limit };
      },
      update: async (contactId, change) => {
        calls.contactCalls.push(`update:${contactId}:${JSON.stringify(change)}`);
      },
      merge: async (fromId, intoId) => {
        calls.contactCalls.push(`merge:${fromId}:${intoId}`);
      },
      // As the store, which refuses an address the contact has not.
      detach: async (contactId, addressId) => {
        if (addressId === 99) {
          throw new Error("The contact has no such address");
        }
        calls.contactCalls.push(`detach:${contactId}:${addressId}`);
        return 4;
      },
      // Jan's address merges him in.
      addMailAddress: async (contactId, email) => {
        calls.contactCalls.push(`add-mail-address:${contactId}:${email}`);
        return email === "jan@example.com" ? { merged: 2 } : {};
      },
      // As contact-sessions.ts, which refuses an address another contact has.
      create: async (contact) => {
        if (contact.email === "mira@example.org") {
          throw new Error("Mira has this address already.");
        }
        calls.contactCalls.push(`create:${JSON.stringify(contact)}`);
        return 5;
      },
      markSeen: async (contactId, at) => {
        calls.contactCalls.push(`read:${contactId}:${at}`);
      },
      // As the store, which refuses a message it no longer keeps.
      setDone: async (contactId, messageId, done) => {
        if (messageId === "11:gone") {
          throw new Error("The message is no longer kept");
        }
        calls.contactCalls.push(`done:${contactId}:${messageId}:${done}`);
      },
      addNote: async (contactId, text) => {
        calls.contactCalls.push(`note:${contactId}:${text}`);
        return "note:n1";
      },
      status: () => ({
        whatsapp: { state: "linking", qr: "2@code-to-scan", expired: true },
        mail: {
          state: "signedIn",
          account: { email: "desk@example.com", host: "imap.example.com", port: 993, smtpHost: "smtp.example.com", smtpPort: 465 },
          connected: true,
          folders: ["INBOX"],
        },
      }),
    },
    openContact: (ref, contactId, keep, background) => {
      calls.contactsOpened.push([refKeyOf(ref), contactId, keep, background]);
    },
    sendContactToAgent: async (ref, contactId, messageId, agentId, sandboxOnly) => {
      calls.contactAgents.push([refKeyOf(ref), contactId, messageId, agentId, sandboxOnly]);
      return messageId === "11:gone" ? { ok: false, error: "The message is not known" } : { ok: true, tab: tab("tab-contact") };
    },
    createContactIssue: async (ref, contactId, messageId, agentId, sandboxOnly) => {
      calls.contactIssues.push([refKeyOf(ref), contactId, messageId, agentId, sandboxOnly]);
      return messageId === "11:gone" ? { ok: false, error: "The message is not known" } : { ok: true, tab: tab("tab-issue") };
    },
    shutdown: (relaunch) => {
      calls.shutdown.push(relaunch);
    },
    showTab: (ref, tabId) => {
      calls.shown.push([refKeyOf(ref), tabId]);
    },
    showDesktopNotification: (title, message, target) => {
      calls.desktopNotifications.push([title, message, target]);
    },
    notice: (severity, message, title, target) => {
      calls.notices.push([severity, message, title, target]);
    },
    environment: {
      profiles: envProfiles,
      profile: (id) => envProfiles().find((profile) => profile.id === id) ?? envProfiles()[0],
      // Stands in for EnvStore.change, its refusals its own tests'.
      change: async (change) => {
        const unedited = envProfiles().map(({ id, name, color, isDefault, variables }) => ({
          id,
          name,
          color,
          isDefault,
          variables: variables.map((variable) => ({ name: variable.name, from: variable.name })),
        }));
        const changed = change(unedited);
        if (changed.some(({ name }) => name === "Refused")) {
          throw new Error("There are two profiles named Refused");
        }
        calls.envChanges.push(changed);
      },
      remove: async (profileId, name) => {
        if (profileId !== START_PROFILE) {
          return false;
        }
        const kept = envNames.filter((entry) => entry !== name);
        const removed = kept.length < envNames.length;
        envNames = kept;
        return removed;
      },
    },
    envRequests: {
      ask: (ask, gone) => {
        calls.envAsks.push(ask);
        if (dialogAnswer !== DIALOG_STAYS_OPEN) {
          return Promise.resolve(dialogAnswer);
        }
        return new Promise((resolve) =>
          gone.addEventListener("abort", () => {
            calls.envWithdrawn.push(ask.names);
            resolve(undefined);
          }),
        );
      },
    },
    sbx: {
      status: async () => ({ status: sbxStatus }),
      anyAgentInstalled: async () => true,
      settings: async () => structuredClone(sbxSettings),
      stored: async () => ({ environment: ["API_KEY"], skills: structuredClone(sbxSkills), accountHost: sbxAccountHost }),
      projectAccountHost: async () => projectAccountHost,
      problems: async () => sbxProblems,
      save: async (project, request, local) => {
        calls.sbxSaved.push([project.id, request, local]);
        sbxSettings = { ...request, hosts: request.hosts.filter((host) => sbxProblems.hosts?.[host] === undefined) };
        sbxSkills = local.skills;
        sbxAccountHost = local.accountHost;
        return { ok: true, problems: sbxProblems };
      },
      accounts: () => sbxAccounts.map((user) => ({ id: `id-${user}`, user })),
      signedIn: async () => sbxStatus.signedIn,
      signedInUser: async () => sbxUser,
      mcpRegistered: async () => mcpRegistered,
      mcpSignIn: async (name) => {
        calls.mcpSignedIn.push(name);
        const refused = mcpRefusal[name];
        return refused === undefined ? { ok: true } : { ok: false, error: refused };
      },
      signIn: async (account) => {
        if (sbxRefusal !== undefined) {
          return { ok: false, error: sbxRefusal };
        }
        calls.sbxSignedIn.push(account.user);
        sbxStatus = { ...sbxStatus, signedIn: true };
        sbxUser = account.user;
        return sbxNotKept === undefined ? { ok: true, account } : { ok: true, notKept: sbxNotKept };
      },
    },
  };
}

/**
 * The CLI as run from the caller's own tab of PROJECT; `env` overrides that. The token is the one a
 * tab with the resulting ids is started with, unless `env` names one.
 */
function tetCtl(args: string[], env: Record<string, string | undefined> = {}, input = ""): Promise<Run> {
  const ids = { [CONTROL_ENV.projectId]: PROJECT.id, [CONTROL_ENV.worktree]: undefined, [CONTROL_ENV.tabId]: OWN_TAB, ...env };
  const projectId = ids[CONTROL_ENV.projectId];
  const worktree = ids[CONTROL_ENV.worktree];
  const tabId = ids[CONTROL_ENV.tabId];
  const token =
    projectId === undefined && tabId === undefined
      ? TOKEN
      : // The sandbox is in the token, as it is for a real tab (pty.ts's buildEnv).
        tabControlToken(TOKEN, { projectId: projectId ?? "", worktree }, tabId ?? "", tabId === SANDBOX_TAB ? SANDBOX_SIDE : HOST_SIDE);
  return runCli(args, { [CONTROL_ENV.port]: String(port), [CONTROL_ENV.token]: token, ...ids }, input);
}

function assertRefused(run: Run, stderr: RegExp, what: string): void {
  assert.equal(run.status, EXIT_CODES.unauthorized, what);
  assert.match(run.stderr, stderr, what);
}

/** A run the CLI refused as wrongly used, saying why. */
function assertUsage(run: Run, stderr: RegExp, what?: string): void {
  assert.equal(run.status, EXIT_CODES.usage, what);
  assert.match(run.stderr, stderr, what);
}

/** How often `help` lists `usage` as a line of its own. */
function helpLines(stdout: string, usage: string): number {
  return stdout.split("\n").filter((line) => line === usage).length;
}

describe("tet-ctl against the control server", () => {
  before(async () => {
    workDir = tempDir("tet-control-");
    port = await findControlPort(workDir);
    calls = {
      shown: [],
      closed: [],
      archived: [],
      renamed: [],
      created: [],
      handedOff: [],
      commands: [],
      issueSources: [],
      issuesOpened: [],
      issueAgents: [],
      issueLinks: [],
      issueCalls: [],
      contactCalls: [],
      contactsOpened: [],
      contactAgents: [],
      contactIssues: [],
      added: [],
      removed: [],
      profilesApplied: [],
      envChanges: [],
      changeRequestsCreated: [],
      worktreesAdded: [],
      worktreesDeleted: [],
      merges: [],
      handed: [],
      shutdown: [],
      desktopNotifications: [],
      notices: [],
      hooks: [],
      hookTimes: [],
      started: [],
      restarted: [],
      written: [],
      editorsOpened: [],
      inspected: [],
      envAsks: [],
      envWithdrawn: [],
      sbxSaved: [],
      sbxSignedIn: [],
      mcpSignedIn: [],
    };
    server = await startControlServer(deps(), TOKEN, port);
  });

  after(async () => {
    await server.close();
  });

  beforeEach(() => {
    settings = {
      general: {
        colorScheme: "system",
        darkTheme: "dark-modern",
        lightTheme: "light-modern",
        backgroundGradient: true,
        keepAwake: true,
      },
      notifications: { finished: true, waiting: true, idleReminder: false, changeRequestOpened: true, changeRequestFailed: true },
      files: { editorKeybindingPreset: "tet", excludeGitIgnore: false, compactFolders: true, sortOrder: "default" },
      git: {
        checkNewChanges: false,
        pushOnCommit: false,
        renameBranchOnRemote: false,
        deleteBranchOnRemote: false,
        deleteTagOnRemote: false,
        deleteWorktreeOnRemote: false,
        approveChangeRequest: false,
        autoMergeChangeRequest: false,
        squashChangeRequest: false,
        draftChangeRequest: false,
        deleteSourceBranchChangeRequest: false,
      },
      prompts: {
        texts: {
          commitMessage: "",
          handover: "",
          conflicts: "",
          issue: "",
          changeRequest: "",
          changeRequestTab: "",
          contact: "",
          contactMessage: "",
          contactIssue: "",
        },
        commitSuggesters: [],
      },
      environment: { encryptValues: true },
      contacts: { newSenderDays: 30 },
    };
    for (const list of Object.values(calls) as unknown[][]) {
      list.length = 0;
    }
    tab2Session = undefined;
    tab2Working = false;
    contactList = contacts();
    editorListing = EDITOR_LISTING;
    worktreeEditors = [];
    merging = { checkedOut: "main", changes: [], markers: [], deleteRefused: { ok: false, needsConfirmation: "uncommitted" } };
    themeWaits = false;
    refuseRename = undefined;
    refuseArchive = undefined;
    refuseProfile = undefined;
    changeRequestTarget = {
      kind: { noun: "merge request", prefix: "!", checks: "pipeline", selfApproval: true, deletesSourceBranch: true },
      into: "main",
      branches: ["main", "next"],
    };
    openChangeRequest = undefined;
    pushRefused = undefined;
    envNames = ["GITLAB_TOKEN"];
    OTHER.sandboxed = false;
    dialogAnswer = undefined;
    sbxStatus = { installed: true, signedIn: true, policyInitialized: true, blockers: [] };
    sbxSettings = { ...EMPTY_SBX_SETTINGS, enabled: true, environment: ["API_KEY"] };
    mcpRegistered = [];
    mcpRefusal = {};
    sbxSkills = EMPTY_SBX_SKILLS;
    sbxAccountHost = "github.com";
    projectAccountHost = "gitlab.example.com";
    sbxProblems = {};
    sbxAccounts = ["skale", "work"];
    sbxRefusal = undefined;
    sbxUser = undefined;
    sbxNotKept = undefined;
  });

  /** What `tet-ctl help` prints outside every tab, or in a sandbox. */
  const help = (topics: string[], host?: string) =>
    tetCtl(["help", ...topics], { [CONTROL_ENV.port]: undefined, [CONTROL_ENV.host]: host });

  /** The verbs the overview lists. */
  const verbsListed = (stdout: string): string[] => {
    const lines = stdout.split("\n");
    return lines
      .slice(lines.findIndex((line) => line.startsWith("The verbs, by group.")))
      .filter((line) => line.startsWith("  "))
      .flatMap((line) => line.trim().replace(/,$/, "").split(", "));
  };

  it("answers help by itself, with every verb by its name", async () => {
    const run = await help([]);
    assert.equal(run.status, EXIT_CODES.ok);
    // An agent's shell gives up on a command after its own timeout, which takes the dialog down
    // before the user has seen it.
    assert.match(run.stdout, /env-request waits[^.]*timeout/);
    assert.deepEqual(
      verbsListed(run.stdout).sort(),
      CONTROL_VERBS.filter((entry) => !entry.unlisted)
        .map((entry) => entry.verb)
        .sort(),
    );
    // Past that, an agent's shell cuts an output off.
    assert.ok(run.stdout.length < 10_000, String(run.stdout.length));
  });

  it("answers what the verbs of a group take, or those named", async () => {
    for (const group of CONTROL_GROUPS) {
      const run = await help([group]);
      for (const entry of CONTROL_VERBS) {
        assert.equal(helpLines(run.stdout, entry.usage), entry.group === group ? 1 : 0, `${entry.verb} in ${group}`);
      }
      assert.ok(run.stdout.length < 20_000, group);
    }
    const run = await help(["app-restart", "app", "settings-set"]);
    assert.equal(helpLines(run.stdout, "app-restart --confirm"), 1, "once, though named twice");
    assert.match(run.stdout, /general\.keepAwake <on\|off>/);
    assertUsage(await help(["tabs-explode"]), /no group or verb: tabs-explode/);
  });

  it("leaves the verbs a sandbox is refused out of help, and says what is missing", async () => {
    // TET_CONTROL_HOST is an sbx session's alone (sbx.ts), so the CLI needs nothing else to know.
    const run = await help([], "host.docker.internal");
    assert.equal(run.status, EXIT_CODES.ok);
    const admitted = CONTROL_VERBS.filter((entry) => entry.sandbox !== undefined && !entry.unlisted).map((entry) => entry.verb);
    assert.deepEqual(verbsListed(run.stdout).sort(), admitted.sort());
    assert.match(run.stdout, /runs in an sbx sandbox/);
    assertUsage(await help(["settings-set"], "host.docker.internal"), /settings-set does not answer from inside a sandbox/);
  });

  it("names in each verb's usage the flags it takes, and no other", () => {
    for (const entry of CONTROL_VERBS) {
      const named = [...entry.usage.matchAll(/--([a-z-]+)/g)].map((match) => match[1]);
      const target = entry.usage.includes("[TARGET]") ? ["project", "worktree"] : [];
      assert.deepEqual([...(entry.flags ?? [])].sort(), [...new Set([...named, ...target])].sort(), entry.verb);
    }
  });

  it("refuses a flag the verb does not take instead of ignoring it", async () => {
    assertUsage(await tetCtl(["issues-list", "--reviewer", "mira"]), /issues-list takes no --reviewer\n\n {2}issues-list \[--state/);
    assertUsage(await tetCtl(["projects-remove", "--project", OTHER.id, "--worktree", "four", "--confirm"]), /takes no --worktree/);
    assert.deepEqual(calls.removed, []);
  });

  it("says where it is when not inside a TET terminal", async () => {
    const run = await tetCtl(["version"], { [CONTROL_ENV.port]: undefined });
    assert.equal(run.status, EXIT_CODES.internal);
    assert.match(run.stderr, /not inside a TET terminal/);
  });

  it("refuses a wrong token", async () => {
    const run = await tetCtl(["version"], { [CONTROL_ENV.token]: "other" });
    assert.equal(run.status, EXIT_CODES.unauthorized);
    assert.match(run.stderr, /not a terminal of this TET/);
  });

  it("takes a caller's ids only with the token made for them", async () => {
    const ownToken = tabControlToken(TOKEN, { projectId: PROJECT.id }, OWN_TAB, HOST_SIDE);
    const otherProject = await tetCtl(["tabs-list"], { [CONTROL_ENV.token]: ownToken, [CONTROL_ENV.projectId]: OTHER.id });
    assertRefused(otherProject, /not a terminal of this TET/, "another project named");
    assertRefused(
      await tetCtl(["tabs-list"], { [CONTROL_ENV.token]: TOKEN }),
      /not a terminal of this TET/,
      "the run's token with a tab's ids",
    );
    // A hook ends quietly whatever the answer: seen only in what reached the terminals.
    await tetCtl(["hook", "stop"], { [CONTROL_ENV.token]: ownToken, [CONTROL_ENV.tabId]: "tab-2" });
    assert.deepEqual(calls.hooks, [], "no report for a tab the caller is not");
    const bare = await tetCtl(["version"], { [CONTROL_ENV.projectId]: undefined, [CONTROL_ENV.tabId]: undefined });
    assert.equal(bare.status, EXIT_CODES.ok, "the run's token alone, as the tests' own caller");
  });

  it("refuses an unknown verb before connecting", async () => {
    assertUsage(await tetCtl(["frobnicate"]), /unknown verb: frobnicate/);
  });

  /** A raw HTTP request, bypassing the CLI, which would not send such a request. */
  function send(body: string): http.ClientRequest {
    const req = http.request({ host: "127.0.0.1", port, method: "POST", path: "/", headers: { "Content-Type": "application/json" } });
    // A server answering past the cap closes the socket while the body is still being sent, and a
    // request destroyed as a gone CLI fails alike.
    req.on("error", () => undefined);
    req.end(body);
    return req;
  }

  /** `send`, answering the server's response body. */
  function post(body: string): Promise<string> {
    return new Promise<string>((resolve) => {
      send(body).on("response", (res) => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => (data += chunk));
        res.on("end", () => resolve(data));
      });
    });
  }

  it("refuses a request the server does not know, even with a valid token", async () => {
    const body = await post(JSON.stringify({ token: TOKEN, verb: "help", args: {}, caller: {} }));
    assert.equal((JSON.parse(body) as { error: { code: string } }).error.code, "unknown_verb");
  });

  it("answers a JSON body that is not an object", async () => {
    assert.equal((JSON.parse(await post("null")) as { error: { code: string } }).error.code, "bad_args");
  });

  it("refuses a request past the cap instead of holding it, token or not", async () => {
    // The token is only checked once the body is whole, so the cap is what stands between an
    // unauthenticated caller and this process's memory.
    for (const token of [TOKEN, "wrong"]) {
      const body = await post(JSON.stringify({ token, verb: "version", args: { pad: "x".repeat(2 * 1024 * 1024) }, caller: {} }));
      const answer = JSON.parse(body) as { error: { code: string; message: string } };
      assert.equal(answer.error.code, "bad_args", token);
      assert.match(answer.error.message, /longer than/);
    }
    // Still answering afterwards.
    assert.equal((JSON.parse(await post("null")) as { error: { code: string } }).error.code, "bad_args");
  });

  it("takes a request just under the cap", async () => {
    const pad = "x".repeat(900 * 1024);
    const answer = JSON.parse(await post(JSON.stringify({ token: TOKEN, verb: "version", args: { pad }, caller: {} }))) as { ok: boolean };
    assert.equal(answer.ok, true, "a long but legitimate request is answered");
  });

  it("reports the version", async () => {
    assert.deepEqual((await tetCtl(["version"])).result, { version: "1.2.3", pid: 4242 });
  });

  it("lists the themes with their kind", async () => {
    const run = await tetCtl(["themes-list"]);
    assert.equal(run.status, EXIT_CODES.ok);
    const themes = (run.result as { id: string; kind: string }[]).map(({ id, kind }) => `${id}:${kind}`);
    assert.deepEqual(themes, [
      "dark-modern:dark",
      "dark-slate:dark",
      "dark-github:dark",
      "dark-intellij:dark",
      "dark-dracula:dark",
      "dark-claude:dark",
      "light-modern:light",
      "light-github:light",
      "light-intellij:light",
      "light-claude:light",
    ]);
  });

  it("sets a known theme for its own kind and relays whether a restart is needed, without restarting", async () => {
    const dark = await tetCtl(["settings-set", "general.darkTheme", "dark-slate"]);
    assert.deepEqual(dark.result, { saved: true, restartRequired: false });
    assert.equal(settings.general.darkTheme, "dark-slate");
    assert.equal(settings.general.lightTheme, "light-modern");
    themeWaits = true;
    const light = await tetCtl(["settings-set", "general.lightTheme", "light-modern"]);
    assert.deepEqual(light.result, { saved: true, restartRequired: true });
    assert.equal(settings.general.lightTheme, "light-modern");
    assert.equal(settings.general.colorScheme, "system", "the kind is not the theme's to change");
    assert.deepEqual(calls.shutdown, []);
  });

  it("refuses an unknown theme rather than storing it", async () => {
    assertUsage(await tetCtl(["settings-set", "general.darkTheme", "solarized"]), /unknown theme: solarized/);
    assertUsage(
      await tetCtl(["settings-set", "general.darkTheme", "light-claude"]),
      /light-claude is a light theme: set general\.lightTheme/,
    );
    assert.equal(settings.general.darkTheme, "dark-modern");
  });

  it("refuses a setting no agent may change, and more values than a setting takes", async () => {
    assertUsage(await tetCtl(["settings-set", "environment.encryptValues", "off"]), /no setting to set: environment\.encryptValues/);
    assertUsage(await tetCtl(["settings-set", "general.keepAwake", "off", "on"]), /general\.keepAwake takes one value/);
    assertUsage(await tetCtl(["settings-set", "general.keepAwake"]), /missing value/);
    assert.equal(settings.general.keepAwake, true);
  });

  it("asks for no restart a setting does not need, while a theme waits for one", async () => {
    themeWaits = true;
    assert.deepEqual((await tetCtl(["settings-set", "git.pushOnCommit", "on"])).result, { saved: true, restartRequired: false });
  });

  it("sets the color scheme, relays whether a restart is needed, and refuses an unknown one", async () => {
    themeWaits = true;
    const set = await tetCtl(["settings-set", "general.colorScheme", "light"]);
    assert.deepEqual(set.result, { saved: true, restartRequired: true });
    assert.equal(settings.general.colorScheme, "light");
    assertUsage(await tetCtl(["settings-set", "general.colorScheme", "sepia"]), /unknown color scheme: sepia/);
    assert.equal(settings.general.colorScheme, "light");
    assert.deepEqual(calls.shutdown, []);
  });

  it("switches the background gradient and refuses anything but on and off", async () => {
    const off = await tetCtl(["settings-set", "general.backgroundGradient", "off"]);
    assert.deepEqual(off.result, { saved: true, restartRequired: false });
    assert.equal(settings.general.backgroundGradient, false);
    assertUsage(await tetCtl(["settings-set", "general.backgroundGradient", "yes"]), /unknown value: yes/);
    assert.equal(settings.general.backgroundGradient, false);
  });

  it("switches keeping the computer awake and refuses anything but on and off", async () => {
    const off = await tetCtl(["settings-set", "general.keepAwake", "off"]);
    assert.deepEqual(off.result, { saved: true, restartRequired: false });
    assert.equal(settings.general.keepAwake, false);
    assertUsage(await tetCtl(["settings-set", "general.keepAwake", "yes"]), /unknown value: yes/);
    assert.equal(settings.general.keepAwake, false);
  });

  it("sets how many days back a new sender's mail makes a contact, within its range", async () => {
    assert.deepEqual((await tetCtl(["settings-set", "contacts.newSenderDays", "60"])).result, { saved: true, restartRequired: false });
    assert.equal(settings.contacts.newSenderDays, 60);
    for (const days of ["0", "366", "x"]) {
      assertUsage(await tetCtl(["settings-set", "contacts.newSenderDays", days]), /whole days from 1 to 365/, days);
    }
    assertUsage(await tetCtl(["settings-set", "contacts.oldSenderDays", "60"]), /no setting to set: contacts\.oldSenderDays/);
    assert.equal(settings.contacts.newSenderDays, 60);
  });

  it("sets a prompt's text, puts TET's own back without one, and refuses an unknown id", async () => {
    const set = await tetCtl(["settings-set", "prompts.texts.commitMessage", "write a subject"]);
    assert.deepEqual(set.result, { saved: true, restartRequired: false });
    assert.equal(settings.prompts.texts.commitMessage, "write a subject");
    const reset = await tetCtl(["settings-set", "prompts.texts.commitMessage"]);
    assert.equal(reset.status, EXIT_CODES.ok);
    assert.equal(settings.prompts.texts.commitMessage, "");
    assertUsage(await tetCtl(["settings-set", "prompts.texts.commands", "x"]), /no setting to set: prompts\.texts\.commands/);
  });

  it("lists the keybinding presets", async () => {
    const run = await tetCtl(["keybinding-presets-list"]);
    assert.equal(run.status, EXIT_CODES.ok);
    assert.deepEqual((run.result as { id: string; label: string }[])[0], { id: "vscode", label: "VS Code (default)" });
  });

  it("sets a known keybinding preset and refuses an unknown one rather than storing it", async () => {
    const set = await tetCtl(["settings-set", "files.editorKeybindingPreset", "jetbrains"]);
    assert.deepEqual(set.result, { saved: true, restartRequired: true });
    assert.equal(settings.files.editorKeybindingPreset, "jetbrains");
    assertUsage(await tetCtl(["settings-set", "files.editorKeybindingPreset", "emacs"]), /unknown keybinding preset: emacs/);
    assert.equal(settings.files.editorKeybindingPreset, "jetbrains");
  });

  it("switches one notification, leaves the others alone, and refuses an unknown one", async () => {
    const on = await tetCtl(["settings-set", "notifications.idleReminder", "on"]);
    assert.deepEqual(on.result, { saved: true, restartRequired: true });
    const off = await tetCtl(["settings-set", "notifications.finished", "off"]);
    assert.equal(off.status, EXIT_CODES.ok);
    assert.deepEqual(settings.notifications, {
      finished: false,
      waiting: true,
      idleReminder: true,
      changeRequestOpened: true,
      changeRequestFailed: true,
    });
    assertUsage(await tetCtl(["settings-set", "notifications.errors", "on"]), /no setting to set: notifications\.errors/);
    const badValue = await tetCtl(["settings-set", "notifications.waiting", "yes"]);
    assert.equal(badValue.status, EXIT_CODES.usage);
    assert.equal(settings.notifications.waiting, true);
  });

  it("sets one Git setting, leaves the others alone, and refuses an unknown one or a bad value", async () => {
    const previous = { ...settings.git };
    const set = await tetCtl(["settings-set", "git.pushOnCommit", previous.pushOnCommit ? "off" : "on"]);
    assert.deepEqual(set.result, { saved: true, restartRequired: false });
    assert.deepEqual(settings.git, { ...previous, pushOnCommit: !previous.pushOnCommit });
    assertUsage(await tetCtl(["settings-set", "git.force", "on"]), /no setting to set: git\.force/);
    const badValue = await tetCtl(["settings-set", "git.checkNewChanges", "yes"]);
    assert.equal(badValue.status, EXIT_CODES.usage);
    assert.equal(settings.git.checkNewChanges, previous.checkNewChanges);
  });

  it("sets one Explorer setting, leaves the others alone, and refuses an unknown one or a bad value", async () => {
    const hide = await tetCtl(["settings-set", "files.excludeGitIgnore", "on"]);
    assert.deepEqual(hide.result, { saved: true, restartRequired: false });
    const sort = await tetCtl(["settings-set", "files.sortOrder", "modified"]);
    assert.equal(sort.status, EXIT_CODES.ok);
    assert.deepEqual(settings.files, {
      editorKeybindingPreset: "tet",
      excludeGitIgnore: true,
      compactFolders: true,
      sortOrder: "modified",
    });
    assertUsage(await tetCtl(["settings-set", "files.nesting", "on"]), /no setting to set: files\.nesting/);
    const badOrder = await tetCtl(["settings-set", "files.sortOrder", "sideways"]);
    assert.equal(badOrder.status, EXIT_CODES.usage);
    const badValue = await tetCtl(["settings-set", "files.compactFolders", "yes"]);
    assert.equal(badValue.status, EXIT_CODES.usage);
    assert.equal(settings.files.sortOrder, "modified");
    assert.equal(settings.files.compactFolders, true);
  });

  it("sets who suggests a commit message and refuses an agent or model that cannot", async () => {
    const set = await tetCtl(["settings-set", "prompts.commitSuggesters", "claude=sonnet"]);
    assert.deepEqual(set.result, { saved: true, restartRequired: false });
    assert.deepEqual(settings.prompts.commitSuggesters, [{ agentId: "claude", model: "sonnet", enabled: true }]);
    const byDefault = await tetCtl(["settings-set", "prompts.commitSuggesters", "claude"]);
    assert.equal(byDefault.status, EXIT_CODES.ok);
    assert.deepEqual(settings.prompts.commitSuggesters, [{ agentId: "claude", model: "", enabled: true }]);
    assertUsage(
      await tetCtl(["settings-set", "prompts.commitSuggesters", "claude=gpt"]),
      /unknown claude model: gpt \(known: fable, opus, sonnet, haiku\)/,
    );
    assertUsage(await tetCtl(["settings-set", "prompts.commitSuggesters", "shell"]), /shell cannot suggest a commit message/);
    assertUsage(await tetCtl(["settings-set", "prompts.commitSuggesters", "gemini"]), /unknown agent: gemini/);
    assertUsage(await tetCtl(["settings-set", "prompts.commitSuggesters", "claude", "claude=sonnet"]), /agent named twice: claude/);
    assert.deepEqual(settings.prompts.commitSuggesters, [{ agentId: "claude", model: "", enabled: true }]);
  });

  it("acts on the caller's own repository or worktree when none is given", async () => {
    const run = await tetCtl(["tabs-list"]);
    assert.equal(run.status, EXIT_CODES.ok);
    assert.deepEqual(calls.inspected, [PROJECT.id]);
    await tetCtl(["tabs-list"], { [CONTROL_ENV.worktree]: WORKTREE.worktree });
    assert.deepEqual(calls.inspected, [PROJECT.id, refKeyOf(WORKTREE)], "a worktree tab's is its worktree");
  });

  it("finds a worktree TET made by its branch or key, never one made elsewhere", async () => {
    const head = async (args: string[]): Promise<string> => ((await tetCtl(["repository-get", ...args])).result as { head: string }).head;
    assert.equal(await head(["--worktree", "four"]), `main-of-${refKeyOf(WORKTREE)}`);
    assert.equal(await head(["--worktree", "k4"]), `main-of-${refKeyOf(WORKTREE)}`);
    assert.equal(await head(["--project", PROJECT.id]), "main-of-p1", "--project alone is the repository");
    assert.equal(await head([]), "main-of-p1");
    assertUsage(await tetCtl(["repository-get", "--worktree", "five"]), /made elsewhere/);
    assert.match((await tetCtl(["repository-get", "--worktree", "nope"])).stderr, /has no worktree nope/);
  });

  it("takes a worktree tab's ids only with its own token", async () => {
    const mainToken = tabControlToken(TOKEN, { projectId: PROJECT.id }, OWN_TAB, HOST_SIDE);
    const run = await tetCtl(["tabs-list"], { [CONTROL_ENV.token]: mainToken, [CONTROL_ENV.worktree]: WORKTREE.worktree });
    assertRefused(run, /not a terminal of this TET/, "the repository's token for a worktree's tab");
  });

  it("lets a host tab reach its repository and every worktree, a sandboxed one only its own", async () => {
    const fromWorktree = { [CONTROL_ENV.worktree]: WORKTREE.worktree };
    assert.equal(
      (await tetCtl(["tabs-output", "tab-2", "--project", PROJECT.id], fromWorktree)).status,
      EXIT_CODES.ok,
      "its project's main",
    );
    const sandboxed = { ...fromWorktree, [CONTROL_ENV.tabId]: SANDBOX_TAB };
    assertRefused(
      await tetCtl(["repository-get", "--project", PROJECT.id], sandboxed),
      /own repository or worktree/,
      "the repository from a worktree's sandbox",
    );
    assert.equal((await tetCtl(["repository-get"], sandboxed)).status, EXIT_CODES.ok, "its own");
  });

  it("answers the repository's state for the caller's project, or the one given", async () => {
    assert.equal(((await tetCtl(["repository-get"])).result as { head: string }).head, "main-of-p1");
    assert.equal(((await tetCtl(["repository-get", "--project", OTHER.id])).result as { head: string }).head, "main-of-p2");
  });

  it("takes --project over the caller's own", async () => {
    await tetCtl(["tabs-list", "--project", OTHER.id]);
    assert.deepEqual(calls.inspected, [OTHER.id]);
  });

  it("refuses an unknown project", async () => {
    assertUsage(await tetCtl(["tabs-list", "--project", "p9"]), /Project not found/);
  });

  it("needs a project when the caller has none", async () => {
    assertUsage(await tetCtl(["tabs-list"], { [CONTROL_ENV.projectId]: undefined }), /pass --project/);
  });

  it("opens a tab and brings it to the front", async () => {
    const run = await tetCtl(["tabs-create", "--agent", "shell"]);
    assert.equal((run.result as TabDescriptor).tabId, "tab-new");
    assert.deepEqual(calls.created, ["shell"]);
    assert.deepEqual(calls.shown, [[PROJECT.id, "tab-new"]]);
  });

  it("leaves a tab it opens or starts behind with --background", async () => {
    assert.equal((await tetCtl(["tabs-create", "--agent", "shell", "--background"])).status, EXIT_CODES.ok);
    assert.equal((await tetCtl(["tabs-run-command", "build", "--background"])).status, EXIT_CODES.ok);
    assert.equal((await tetCtl(["tabs-start", "tab-2", "--background"])).status, EXIT_CODES.ok);
    assert.deepEqual(calls.shown, []);
  });

  it("refuses an agent it does not know", async () => {
    const run = await tetCtl(["tabs-create", "--agent", "gpt"]);
    assert.equal(run.status, EXIT_CODES.usage);
    assert.deepEqual(calls.created, []);
  });

  it("opens an agent's tab starting on a prompt, and refuses one to a shell or an empty one", async () => {
    assert.equal((await tetCtl(["tabs-create", "--agent", "claude", "--prompt", "fix the build"])).status, EXIT_CODES.ok);
    assert.deepEqual(calls.created, ['claude starting on "fix the build"']);
    assertUsage(await tetCtl(["tabs-create", "--agent", "shell", "--prompt", "ls"]), /takes no prompt/);
    assert.equal((await tetCtl(["tabs-create", "--agent", "claude", "--prompt", " "])).status, EXIT_CODES.usage, "an empty one");
    assert.equal(calls.created.length, 1);
  });

  it("hands a tab's session to another agent and brings the new tab to the front", async () => {
    assert.deepEqual((await tetCtl(["tabs-hand-over", "tab-2", "--agent", "claude"])).result, tab("tab-handover"));
    assert.deepEqual(calls.handedOff, [["tab-2", "claude", false]]);
    assert.deepEqual(calls.shown, [[PROJECT.id, "tab-handover"]]);
  });

  it("says why a session cannot be handed over, and refuses an agent it does not know", async () => {
    const fresh = await tetCtl(["tabs-hand-over", OWN_TAB, "--agent", "claude"]);
    assert.equal(fresh.status, EXIT_CODES.internal);
    assert.match(fresh.stderr, /no session yet/);
    assert.equal((await tetCtl(["tabs-hand-over", "tab-2", "--agent", "gpt"])).status, EXIT_CODES.usage);
    assert.equal((await tetCtl(["tabs-hand-over", "tab-2"])).status, EXIT_CODES.usage, "no agent");
    assert.deepEqual(calls.shown, []);
  });

  it("runs a saved command by name, and by its command line", async () => {
    assert.equal(((await tetCtl(["tabs-run-command", "build"])).result as TabDescriptor).tabId, "tab-cmd");
    assert.equal((await tetCtl(["tabs-run-command", "npm run build"])).status, EXIT_CODES.ok);
    assert.deepEqual(calls.commands, ["npm run build", "npm run build"]);
    assert.equal(calls.shown.length, 2);
  });

  it("lists the saved commands by the names tabs-run-command takes", async () => {
    assert.deepEqual((await tetCtl(["commands-list"])).result, [{ name: "build", command: "npm run build" }]);
  });

  it("sets the issue source, removes it without a path, and answers what the tracker refused", async () => {
    assert.deepEqual((await tetCtl(["issues-set-source", "group/tracker"])).result, { source: "group/tracker" });
    assert.deepEqual((await tetCtl(["issues-set-source", "https://host/group/tracker"])).result, { source: "group/tracker" });
    assert.deepEqual((await tetCtl(["issues-set-source"])).result, { source: null });
    assert.deepEqual(calls.issueSources, [
      [PROJECT.id, "group/tracker"],
      [PROJECT.id, "https://host/group/tracker"],
      [PROJECT.id, ""],
    ]);
    assertUsage(await tetCtl(["issues-set-source", "no/such"]), /404 Not Found/);
  });

  it("tells where the project's issues are read from", async () => {
    assert.deepEqual((await tetCtl(["issues-get-source"])).result, {
      provider: "gitlab",
      host: "gitlab.example.com",
      path: `${PROJECT.id}/tracker`,
      source: null,
      accounts: ["skale"],
    });
  });

  it("lists the open issues the tracker changed since their tab showed them, and says why it cannot", async () => {
    assert.deepEqual((await tetCtl(["issues-unread"])).result, [
      { number: 7, title: "Changed", url: "https://gitlab.example.com/g/r/-/issues/7", updatedAt: "2026-11-06T09:00:00Z" },
    ]);
    assertUsage(await tetCtl(["issues-unread", "--project", OTHER.id]), /No account for gitlab\.example\.com/);
  });

  it("counts an issue or all of them as shown, and refuses what is no issue number", async () => {
    assert.deepEqual((await tetCtl(["issues-mark-seen", "7"])).result, { seen: 7 });
    assert.deepEqual((await tetCtl(["issues-mark-seen"])).result, { seen: "all" });
    assert.deepEqual(calls.issueCalls, [`seen:${PROJECT.id}:7`, `seen:${PROJECT.id}:all`]);
    assertUsage(await tetCtl(["issues-mark-seen", "four"]), /not an issue number: four/);
  });

  it("lists the issues the filter narrows to, the open ones until told otherwise, and what the tracker says of them", async () => {
    const listed = (await tetCtl(["issues-list"])).result as Record<string, unknown>[];
    assert.equal(listed.length, 1);
    assert.equal(listed[0].number, 7);
    assert.equal("avatars" in listed[0], false, "the pictures belong to the section");
    await tetCtl(["issues-list", "--state", "all", "--author", "mira", "--assignee", "jo", "--label", "bug, ui"]);
    await tetCtl(["issues-latest", "--state", "closed"]);
    assert.deepEqual(calls.issueCalls, [
      `list:${PROJECT.id}:${JSON.stringify({ state: "open", labels: [] })}`,
      `list:${PROJECT.id}:${JSON.stringify({ author: "mira", assignee: "jo", labels: ["bug", "ui"] })}`,
      `latest:${PROJECT.id}:${JSON.stringify({ state: "closed", labels: [] })}`,
    ]);
    assert.deepEqual((await tetCtl(["issues-latest"])).result, { total: 1, updatedAt: "2026-11-06T09:00:00Z" });
    assertUsage(await tetCtl(["issues-list", "--state", "done"]), /unknown state: done \(one of open, closed, all\)/);
    assert.deepEqual((await tetCtl(["issues-filter-options"])).result, {
      labels: ["bug"],
      people: [{ name: "mira", fullName: "Mira Berg" }],
    });
  });

  it("reads an issue with its comments and fields, and an image of its text", async () => {
    const read = (await tetCtl(["issues-read", "7"])).result as { number: number; comments: { id: string }[]; fields: { id: string }[] };
    assert.equal(read.number, 7);
    assert.equal(read.comments[0].id, "note-1");
    assert.equal(read.fields[0].id, "labels");
    assert.equal("avatars" in read, false);
    assertUsage(await tetCtl(["issues-read", "404"]), /404 Not Found/);
    assert.deepEqual((await tetCtl(["issues-image", "abc"])).result, { dataUrl: "data:image/png;base64,abc" });
    assert.deepEqual((await tetCtl(["issues-image", "missing.png"])).result, { dataUrl: null });
    assert.deepEqual((await tetCtl(["issues-field-options", "7", "labels"])).result, { options: [{ name: "7:labels" }] });
  });

  it("sets a field as its kind takes it, and refuses what it does not", async () => {
    await tetCtl(["issues-set-field", "7", "labels", "bug", "ui"]);
    await tetCtl(["issues-set-field", "7", "labels"]);
    await tetCtl(["issues-set-field", "7", "milestone", "v2"]);
    await tetCtl(["issues-set-field", "7", "weight", "3"]);
    await tetCtl(["issues-set-field", "7", "weight"]);
    await tetCtl(["issues-set-field", "7", "due", "2026-12-01"]);
    await tetCtl(["issues-set-field", "7", "confidential", "on"]);
    await tetCtl(["issues-set-field", "7", "time", "1h 30m", "--date", "2026-11-05", "--summary", "review"]);
    await tetCtl(["issues-set-field", "7", "time", "--remove", "log-1"]);
    assert.deepEqual(calls.issueCalls, [
      'field:7:labels:["bug","ui"]',
      "field:7:labels:[]",
      'field:7:milestone:["v2"]',
      "field:7:weight:3",
      "field:7:weight:null",
      'field:7:due:"2026-12-01"',
      "field:7:confidential:true",
      'field:7:time:{"timeSpent":"1h 30m","spentAt":"2026-11-05","summary":"review"}',
      'field:7:time:{"remove":"log-1"}',
    ]);
    calls.issueCalls.length = 0;
    assertUsage(await tetCtl(["issues-set-field", "7", "milestone", "v1", "v2"]), /takes one value/);
    assertUsage(await tetCtl(["issues-set-field", "7", "weight", "heavy"]), /not a number: heavy/);
    assertUsage(await tetCtl(["issues-set-field", "7", "confidential", "yes"]), /takes on or off/);
    assertUsage(await tetCtl(["issues-set-field", "7", "time"]), /takes the time spent/);
    assertUsage(await tetCtl(["issues-set-field", "7", "type", "Bug"]), /cannot be changed/);
    assertUsage(await tetCtl(["issues-set-field", "7", "nope", "x"]), /has no field nope/);
    assert.deepEqual(calls.issueCalls, []);
  });

  it("creates, changes and comments on issues, and deletes them and their comments only when confirmed", async () => {
    assert.deepEqual((await tetCtl(["issues-create", "A title", "The text"])).result, { created: 51 });
    await tetCtl(["issues-create", "Only a title"]);
    await tetCtl(["issues-create", "Members only", "--confidential"]);
    await tetCtl(["issues-update", "7", "--title", "New", "--state", "closed"]);
    await tetCtl(["issues-update", "7", "--description", ""]);
    await tetCtl(["issues-comment", "7", "A comment"]);
    await tetCtl(["issues-comment", "7", "Members only", "--internal"]);
    await tetCtl(["issues-edit-comment", "note-1", "Edited"]);
    await tetCtl(["issues-delete", "7", "--confirm"]);
    await tetCtl(["issues-delete-comment", "note-1", "--confirm"]);
    assert.deepEqual(calls.issueCalls, [
      `create:${PROJECT.id}:A title:The text:false`,
      `create:${PROJECT.id}:Only a title::false`,
      `create:${PROJECT.id}:Members only::true`,
      'update:7:{"title":"New","state":"closed"}',
      'update:7:{"description":""}',
      "comment:7:A comment:false",
      "comment:7:Members only:true",
      "edit-comment:note-1:Edited",
      "delete:7",
      "delete-comment:note-1",
    ]);
    calls.issueCalls.length = 0;
    assertUsage(await tetCtl(["issues-update", "7"]), /nothing to change/);
    assertUsage(await tetCtl(["issues-update", "7", "--state", "merged"]), /unknown state: merged \(one of open, closed\)/);
    assertUsage(await tetCtl(["issues-delete", "7"]), /Ask the user, then pass --confirm/);
    assertUsage(await tetCtl(["issues-delete-comment", "note-1"]), /Ask the user, then pass --confirm/);
    assert.equal((await tetCtl(["issues-create"])).status, EXIT_CODES.usage, "no title");
    assert.equal((await tetCtl(["issues-comment", "7"])).status, EXIT_CODES.usage, "no text");
    assert.deepEqual(calls.issueCalls, []);
  });

  it("uploads a file to the tracker, and refuses what is no file", async () => {
    const file = path.join(workDir, "shot.png");
    fs.writeFileSync(file, "pixels");
    assert.deepEqual((await tetCtl(["issues-upload", file])).result, { markdown: "![shot.png](/uploads/shot.png)" });
    assert.deepEqual(calls.issueCalls, ["upload:shot.png:pixels"]);
    assertUsage(await tetCtl(["issues-upload", workDir]), /not a file/);
    assertUsage(await tetCtl(["issues-upload", path.join(workDir, "none.png")]), /ENOENT/);
  });

  it("uploads only a file inside the repository for a sandbox, links followed", async (t) => {
    const root = fs.mkdtempSync(path.join(workDir, "repo-"));
    const outside = fs.mkdtempSync(path.join(workDir, "outside-"));
    fs.writeFileSync(path.join(root, "shot.png"), "pixels");
    fs.writeFileSync(path.join(outside, "secret.txt"), "host");
    // A junction on win32, where a file symlink needs developer mode; ignored elsewhere.
    fs.symlinkSync(outside, path.join(root, "leak"), "junction");
    const original = PROJECT.path;
    PROJECT.path = root;
    t.after(() => {
      PROJECT.path = original;
    });
    calls.issueCalls.length = 0;
    assert.deepEqual((await tetCtl(["issues-upload", "shot.png"], FROM_SANDBOX)).result, { markdown: "![shot.png](/uploads/shot.png)" });
    assert.deepEqual(calls.issueCalls, ["upload:shot.png:pixels"]);
    for (const typed of ["leak/secret.txt", path.join(outside, "secret.txt"), "../outside/secret.txt"]) {
      assert.notEqual((await tetCtl(["issues-upload", typed], FROM_SANDBOX)).status, EXIT_CODES.ok, typed);
    }
    assert.deepEqual(calls.issueCalls, ["upload:shot.png:pixels"]);
    assertRefused(await tetCtl(["issues-upload", "shot.png", "--project", OTHER.id], FROM_SANDBOX), /own/, "other project");
  });

  it("opens a tab on an issue for a sandbox held to the sandbox, and for an agent that runs in one only", async () => {
    await tetCtl(["issues-send-to-agent", "7", "--agent", "claude"], FROM_SANDBOX);
    assert.deepEqual(calls.issueAgents, [[PROJECT.id, 7, "claude", true]]);
    assertRefused(await tetCtl(["issues-send-to-agent", "7", "--agent", "shell"], FROM_SANDBOX), /does not run in a sandbox/, "shell");
    assert.equal(calls.issueAgents.length, 1);
  });

  it("opens an issue in the preview tab, kept or in the background on request", async () => {
    assert.deepEqual((await tetCtl(["issues-open", "42"])).result, { opened: 42, keep: false });
    assert.deepEqual((await tetCtl(["issues-open", "43", "--keep", "--background"])).result, { opened: 43, keep: true });
    assert.deepEqual(calls.issuesOpened, [
      [PROJECT.id, 42, false, false],
      [PROJECT.id, 43, true, true],
    ]);
    assert.equal((await tetCtl(["issues-open"])).status, EXIT_CODES.usage, "no number");
    assertUsage(await tetCtl(["issues-open", "four"]), /not an issue number: four/);
    assertUsage(await tetCtl(["issues-open", "0"]), /not an issue number: 0/);
    assert.equal(calls.issuesOpened.length, 2);
  });

  it("opens a tab of an agent on an issue and brings it to the front", async () => {
    assert.deepEqual((await tetCtl(["issues-send-to-agent", "42", "--agent", "claude"])).result, tab("tab-issue"));
    assert.deepEqual(calls.issueAgents, [[PROJECT.id, 42, "claude", false]]);
    assert.deepEqual(calls.shown, [[PROJECT.id, "tab-issue"]]);
  });

  it("opens no tab on an issue for an agent that takes none, an unknown one or one the tracker cannot read", async () => {
    assertUsage(await tetCtl(["issues-send-to-agent", "42", "--agent", "shell"]), /a shell tab takes no issue/);
    assertUsage(await tetCtl(["issues-send-to-agent", "42", "--agent", "gpt"]), /unknown agent: gpt/);
    assert.equal((await tetCtl(["issues-send-to-agent", "42"])).status, EXIT_CODES.usage, "no agent");
    assertUsage(await tetCtl(["issues-send-to-agent", "404", "--agent", "claude"]), /404 Not Found/);
    assert.deepEqual(calls.issueAgents, [[PROJECT.id, 404, "claude", false]]);
    assert.deepEqual(calls.shown, []);
  });

  it("links a tab's session to an issue and takes it off again", async () => {
    assert.deepEqual((await tetCtl(["issues-link-session", "7", "tab-2"])).result, { linked: 7, tabId: "tab-2", movedFrom: 3 });
    assert.deepEqual((await tetCtl(["issues-unlink-session", "7", "tab-2"])).result, { unlinked: 7, tabId: "tab-2" });
    assert.deepEqual(calls.issueLinks, ["link:issue:tab-2:7", "unlink:issue:tab-2:7"]);
  });

  it("links no session of a tab that keeps none, an unknown tab or what is no issue number", async () => {
    assertUsage(await tetCtl(["issues-link-session", "7", OWN_TAB]), /keeps no session/);
    assertUsage(await tetCtl(["issues-link-session", "7", "tab-9"]), /unknown tab: tab-9/);
    assertUsage(await tetCtl(["issues-link-session", "four", "tab-2"]), /not an issue number: four/);
    assert.equal((await tetCtl(["issues-link-session", "7"])).status, EXIT_CODES.usage, "no tab");
    assert.deepEqual(calls.issueLinks, [`link:issue:${OWN_TAB}:7`]);
  });

  it("answers the session linked to an issue, a worktree's by its name", async () => {
    assert.deepEqual((await tetCtl(["issues-session", "7"])).result, {
      tabId: "tab-2",
      agentId: "claude",
      title: "Fix it",
      archived: false,
    });
    assert.deepEqual((await tetCtl(["issues-session", "8"])).result, {
      worktree: "four",
      tabId: "s-old",
      agentId: "claude",
      title: "",
      archived: true,
    });
    assert.equal((await tetCtl(["issues-session", "9"])).result, null);
  });

  it("lists the project's contacts, every one with --all, those of a channel with --channel", async () => {
    const ids = async (args: string[]): Promise<number[]> => ((await tetCtl(args)).result as Contact[]).map(({ id }) => id);
    assert.deepEqual(await ids(["contacts-list"]), [1]);
    assert.deepEqual(await ids(["contacts-list", "--project", OTHER.id]), [2]);
    assert.deepEqual(await ids(["contacts-list", "--all"]), [1, 2, 3]);
    assert.deepEqual(await ids(["contacts-list", "--all", "--channel", "whatsapp"]), [1]);
    assertUsage(await tetCtl(["contacts-list", "--channel", "fax"]), /unknown channel: fax/);
  });

  it("answers the project's unread contacts by the name they are shown by", async () => {
    assert.deepEqual((await tetCtl(["contacts-unread"])).result, [
      { id: 1, name: "Mira", last: { channel: "whatsapp", at: 2000, fromMe: false, text: "Is it ready?" } },
    ]);
    assert.deepEqual((await tetCtl(["contacts-unread", "--project", OTHER.id])).result, [
      { id: 2, name: "Jan", last: { channel: "mail", at: 1000, fromMe: false, text: "Invoice" } },
    ]);
  });

  it("reads a contact's newest messages, and with their `older` the ones before them", async () => {
    const newest = (await tetCtl(["contacts-read", "1", "--limit", "2"])).result as {
      contact: Contact;
      messages: ContactMessage[];
      older?: string;
    };
    assert.equal(newest.contact.id, 1);
    assert.deepEqual(
      newest.messages.map(({ id }) => id),
      ["12:b", "11:c"],
    );
    assert.equal(newest.older, "1500:12:b");
    const before = (await tetCtl(["contacts-read", "1", "--limit", "2", "--before", "1500:12:b"])).result;
    assert.deepEqual(before, { contact: newest.contact, messages: [MIRA_MESSAGES[0]] });
    await tetCtl(["contacts-read", "1", "--channel", "mail"]);
    assert.deepEqual(calls.contactCalls, ["messages:1:-:2:all", "messages:1:1500:12:b:2:all", "messages:1:-:50:mail"]);
    assertUsage(await tetCtl(["contacts-read", "1", "--before", "12b"]), /not a cursor/);
    assertUsage(await tetCtl(["contacts-read", "four"]), /not a contact id: four/);
    assertUsage(await tetCtl(["contacts-read", "9"]), /unknown contact: 9/);
  });

  it("marks a contact read until its newest message", async () => {
    assert.deepEqual((await tetCtl(["contacts-mark-seen", "1"])).result, { seen: 1 });
    // Ole has no message to mark.
    assert.deepEqual((await tetCtl(["contacts-mark-seen", "3"])).result, { seen: 3 });
    assert.deepEqual(calls.contactCalls, ["read:1:2000"]);
  });

  it("marks a contact's message done and no longer", async () => {
    assert.deepEqual((await tetCtl(["contacts-set-done", "1", "11:c", "on"])).result, { messageId: "11:c", done: true });
    assert.deepEqual((await tetCtl(["contacts-set-done", "1", "11:c", "off"])).result, { messageId: "11:c", done: false });
    assertUsage(await tetCtl(["contacts-set-done", "1", "11:c", "yes"]), /on, off/);
    assertUsage(await tetCtl(["contacts-set-done", "1", "11:gone", "on"]), /no longer kept/);
    assert.deepEqual(calls.contactCalls, ["done:1:11:c:true", "done:1:11:c:false"]);
  });

  it("posts a note among a contact's messages, from a sandbox its own project's contact's alone", async () => {
    assert.deepEqual((await tetCtl(["contacts-add-note", "1", "Wants a refund"])).result, { messageId: "note:n1" });
    assertUsage(await tetCtl(["contacts-add-note", "1"]), /note text/);
    assertUsage(await tetCtl(["contacts-add-note", "3", "x"], FROM_SANDBOX), /unknown contact: 3/);
    assert.deepEqual(calls.contactCalls, ["note:1:Wants a refund"]);
  });

  it("changes what TET keeps of a contact, an empty text emptying its own", async () => {
    assert.deepEqual((await tetCtl(["contacts-update", "1", "--name", "", "--notes", "Calls back"])).result, { updated: 1 });
    assertUsage(await tetCtl(["contacts-update", "1"]), /nothing to change/);
    assert.deepEqual(calls.contactCalls, ['update:1:{"name":"","notes":"Calls back"}']);
  });

  it("sets a contact's field, one of the same name in any case taking the new value, and removes one", async () => {
    assert.deepEqual((await tetCtl(["contacts-set-field", "1", "customer", "K-8"])).result, { set: "customer", value: "K-8" });
    await tetCtl(["contacts-set-field", "1", "Plan", "Pro"]);
    assert.deepEqual((await tetCtl(["contacts-remove-field", "1", "CUSTOMER"])).result, { removed: "CUSTOMER" });
    assertUsage(await tetCtl(["contacts-remove-field", "1", "Plan"]), /contact 1 has no field Plan/);
    assert.deepEqual(calls.contactCalls, [
      'update:1:{"fields":[{"key":"customer","value":"K-8"}]}',
      'update:1:{"fields":[{"key":"Customer","value":"K-7"},{"key":"Plan","value":"Pro"}]}',
      'update:1:{"fields":[]}',
    ]);
  });

  it("assigns a contact to the project and takes it off, changing nothing where it already is", async () => {
    assert.deepEqual((await tetCtl(["contacts-add-to-project", "3"])).result, { added: 3, projectId: PROJECT.id });
    await tetCtl(["contacts-add-to-project", "1"]);
    assert.deepEqual((await tetCtl(["contacts-remove-from-project", "1"])).result, { removed: 1, projectId: PROJECT.id });
    await tetCtl(["contacts-remove-from-project", "3"]);
    assert.deepEqual(calls.contactCalls, [`update:3:{"projects":["${PROJECT.id}"]}`, 'update:1:{"projects":[]}']);
  });

  it("merges a contact into another, detaches an address and adds a mail address", async () => {
    assert.deepEqual((await tetCtl(["contacts-merge", "3", "--into", "1"])).result, { merged: 3, into: 1 });
    assertUsage(await tetCtl(["contacts-merge", "1", "--into", "1"]), /into itself/);
    assertUsage(await tetCtl(["contacts-merge", "1", "--into", "9"]), /unknown contact: 9/);
    assertUsage(await tetCtl(["contacts-merge", "1"]), /missing contact id/);
    assert.deepEqual((await tetCtl(["contacts-detach", "1", "12"])).result, { detached: 12, contact: 4 });
    assertUsage(await tetCtl(["contacts-detach", "1", "99"]), /no such address/);
    assert.deepEqual((await tetCtl(["contacts-add-mail-address", "3", "ole@example.org"])).result, { added: "ole@example.org" });
    assert.deepEqual((await tetCtl(["contacts-add-mail-address", "1", "jan@example.com"])).result, {
      added: "jan@example.com",
      merged: 2,
    });
    assert.deepEqual(calls.contactCalls, [
      "merge:3:1",
      "detach:1:12",
      "add-mail-address:3:ole@example.org",
      "add-mail-address:1:jan@example.com",
    ]);
  });

  it("creates a contact in the project, of what was passed, refused for an address another has", async () => {
    assert.deepEqual((await tetCtl(["contacts-create", "--name", "Ole", "--phone", "+49 151 2345678"])).result, { created: 5 });
    await tetCtl(["contacts-create", "--email", "ole@example.org", "--project", OTHER.id]);
    assertUsage(await tetCtl(["contacts-create", "--email", "mira@example.org"]), /Mira has this address already/);
    assert.deepEqual(calls.contactCalls, [
      `create:{"name":"Ole","email":"","phone":"+49 151 2345678","projects":["${PROJECT.id}"]}`,
      `create:{"name":"","email":"ole@example.org","phone":"","projects":["${OTHER.id}"]}`,
    ]);
  });

  it("answers where WhatsApp and the mail account stand, without the code that links a phone", async () => {
    assert.deepEqual((await tetCtl(["contacts-status"])).result, {
      whatsapp: { state: "linking", expired: true },
      mail: {
        state: "signedIn",
        account: { email: "desk@example.com", host: "imap.example.com", port: 993, smtpHost: "smtp.example.com", smtpPort: 465 },
        connected: true,
        folders: ["INBOX"],
      },
    });
  });

  it("opens any contact in the preview tab, kept or in the background on request", async () => {
    assert.deepEqual((await tetCtl(["contacts-open", "3"])).result, { opened: 3, keep: false });
    assert.deepEqual((await tetCtl(["contacts-open", "1", "--keep", "--background", "--worktree", "four"])).result, {
      opened: 1,
      keep: true,
    });
    assert.deepEqual(calls.contactsOpened, [
      [PROJECT.id, 3, false, false],
      [refKeyOf(WORKTREE), 1, true, true],
    ]);
  });

  it("opens a tab of an agent on a message of the project's contact and brings it to the front", async () => {
    assert.deepEqual((await tetCtl(["contacts-send-to-agent", "1", "11:c", "--agent", "claude"])).result, tab("tab-contact"));
    assert.deepEqual(calls.shown, [[PROJECT.id, "tab-contact"]]);
    assertUsage(await tetCtl(["contacts-send-to-agent", "3", "31:a", "--agent", "claude"]), /contact 3 is not in one/);
    assertUsage(await tetCtl(["contacts-send-to-agent", "1", "11:c", "--agent", "shell"]), /a shell tab takes no contact/);
    assertUsage(await tetCtl(["contacts-send-to-agent", "1", "11:gone", "--agent", "claude"]), /The message is not known/);
    assert.deepEqual(calls.contactAgents, [
      [PROJECT.id, 1, "11:c", "claude", false],
      [PROJECT.id, 1, "11:gone", "claude", false],
    ]);
  });

  it("opens a tab of an agent on the project's contact alone where no message is named", async () => {
    assert.deepEqual((await tetCtl(["contacts-send-to-agent", "1", "--agent", "claude"])).result, tab("tab-contact"));
    assertUsage(await tetCtl(["contacts-send-to-agent", "3", "--agent", "claude"]), /contact 3 is not in one/);
    assert.deepEqual(calls.contactAgents, [[PROJECT.id, 1, undefined, "claude", false]]);
    assert.equal((await tetCtl(["contacts-create-issue", "1", "--agent", "claude"])).status, EXIT_CODES.usage, "no message");
    assert.deepEqual(calls.contactIssues, []);
  });

  it("opens a tab of an agent making an issue of a message of the project's contact and brings it to the front", async () => {
    assert.deepEqual(
      (await tetCtl(["contacts-create-issue", "1", "11:c", "--agent", "claude", "--worktree", "four"])).result,
      tab("tab-issue"),
    );
    assert.deepEqual(calls.shown, [[refKeyOf(WORKTREE), "tab-issue"]]);
    await tetCtl(["contacts-create-issue", "1", "11:c", "--agent", "claude", "--background"]);
    assert.equal(calls.shown.length, 1, "--background leaves it behind");
    assertUsage(await tetCtl(["contacts-create-issue", "3", "31:a", "--agent", "claude"]), /contact 3 is not in one/);
    assertUsage(await tetCtl(["contacts-create-issue", "1", "11:c", "--agent", "shell"]), /a shell tab takes no contact/);
    assertUsage(await tetCtl(["contacts-create-issue", "1", "11:gone", "--agent", "claude"]), /The message is not known/);
    assert.deepEqual(calls.contactIssues, [
      [refKeyOf(WORKTREE), 1, "11:c", "claude", false],
      [PROJECT.id, 1, "11:c", "claude", false],
      [PROJECT.id, 1, "11:gone", "claude", false],
    ]);
    assert.deepEqual(calls.contactAgents, [], "Send to Agent's path is not taken");
  });

  it("links a tab's session to the project's contact, takes it off and answers it", async () => {
    assert.deepEqual((await tetCtl(["contacts-link-session", "1", "tab-2"])).result, { linked: 1, tabId: "tab-2", movedFrom: 3 });
    assertUsage(await tetCtl(["contacts-link-session", "3", "tab-2"]), /contact 3 is not in one/);
    assert.deepEqual((await tetCtl(["contacts-unlink-session", "1", "tab-2"])).result, { unlinked: 1, tabId: "tab-2" });
    assert.deepEqual(calls.issueLinks, ["link:contact:tab-2:1", "unlink:contact:tab-2:1"]);
    assert.deepEqual((await tetCtl(["contacts-session", "1"])).result, {
      tabId: "tab-2",
      agentId: "claude",
      title: "Mira's car",
      archived: false,
    });
    assert.equal((await tetCtl(["contacts-session", "1", "--project", OTHER.id])).result, null);
  });

  it("reaches from a sandbox its own project's contacts alone", async () => {
    assertRefused(await tetCtl(["contacts-list", "--all"], FROM_SANDBOX), /--all answers on this machine alone/, "contacts-list --all");
    assert.deepEqual(
      ((await tetCtl(["contacts-list"], FROM_SANDBOX)).result as Contact[]).map(({ id }) => id),
      [1],
    );
    for (const args of [
      ["contacts-read", "3"],
      ["contacts-update", "3", "--notes", "x"],
      ["contacts-add-to-project", "3"],
      ["contacts-open", "3"],
    ]) {
      assertUsage(await tetCtl(args, FROM_SANDBOX), /unknown contact: 3/, args[0]);
    }
    assert.deepEqual([calls.contactCalls, calls.contactsOpened], [[], []]);
    await tetCtl(["contacts-send-to-agent", "1", "11:c", "--agent", "claude"], FROM_SANDBOX);
    assert.deepEqual(calls.contactAgents, [[PROJECT.id, 1, "11:c", "claude", true]]);
    await tetCtl(["contacts-create-issue", "1", "11:c", "--agent", "claude"], FROM_SANDBOX);
    assert.deepEqual(calls.contactIssues, [[PROJECT.id, 1, "11:c", "claude", true]]);
    assertRefused(
      await tetCtl(["contacts-create", "--email", "ole@example.org", "--project", OTHER.id], FROM_SANDBOX),
      /own project/,
      "contacts-create in another project",
    );
    assert.deepEqual((await tetCtl(["contacts-create", "--email", "ole@example.org"], FROM_SANDBOX)).result, { created: 5 });
    assert.deepEqual(calls.contactCalls, [`create:{"name":"","email":"ole@example.org","phone":"","projects":["${PROJECT.id}"]}`]);
  });

  it("reports a saved command that does not exist", async () => {
    assertUsage(await tetCtl(["tabs-run-command", "deploy"]), /no saved command named deploy/);
  });

  it("closes another tab at once", async () => {
    const run = await tetCtl(["tabs-close", "tab-2"]);
    assert.deepEqual(run.result, { closed: "tab-2" });
    assert.deepEqual(calls.closed, ["tab-2"]);
  });

  it("answers before closing the caller's own tab", async () => {
    const run = await tetCtl(["tabs-close", OWN_TAB]);
    assert.deepEqual(run.result, { closed: OWN_TAB });
    await eventually("what the answer was followed by", () => calls.closed.includes(OWN_TAB));
  });

  it("refuses to close a tab it does not know", async () => {
    assert.equal((await tetCtl(["tabs-close", "tab-9"])).status, EXIT_CODES.usage);
    assert.deepEqual(calls.closed, []);
  });

  it("archives a tab with a session, and no other", async () => {
    const refused = await tetCtl(["tabs-archive", "tab-2"]);
    assert.equal(refused.status, EXIT_CODES.internal);
    assert.match(refused.stderr, /no session yet/);
    tab2Session = "s2";
    assert.deepEqual((await tetCtl(["tabs-archive", "tab-2"])).result, { archived: "tab-2" });
    assert.deepEqual(calls.archived, ["archived:tab-2"]);
    assert.equal((await tetCtl(["tabs-archive", "tab-9"])).status, EXIT_CODES.usage, "unknown");
    refuseArchive = "Could not keep the Claude Code session: disk full";
    assert.match((await tetCtl(["tabs-archive", "tab-2"])).stderr, /disk full/);
    assert.deepEqual([calls.archived, calls.closed, calls.notices], [["archived:tab-2"], [], []]);
  });

  it("answers before archiving the caller's own tab, and tells the user what refused that", async () => {
    assert.deepEqual((await tetCtl(["tabs-archive", OWN_TAB])).result, { archived: OWN_TAB });
    await eventually("what the answer was followed by", () => calls.archived.includes(`archived:${OWN_TAB}`));
    refuseArchive = "disk full";
    await tetCtl(["tabs-archive", OWN_TAB]);
    await eventually("the notice", () => calls.notices.some(([severity, message]) => severity === "error" && message === "disk full"));
  });

  it("lists the archived tabs and reopens one, in front unless asked otherwise", async () => {
    const listed = (await tetCtl(["archive-list"])).result as TabDescriptor[];
    assert.deepEqual(
      listed.map(({ tabId }) => tabId),
      ["s-old", "s-sbx"],
    );
    assert.deepEqual((await tetCtl(["archive-reopen", "s-old"])).result, { reopened: "s-old" });
    await tetCtl(["archive-reopen", "s-sbx", "--background"]);
    assert.deepEqual(calls.archived, ["reopened:s-old", "reopened:s-sbx"]);
    assert.deepEqual(calls.shown, [[PROJECT.id, "s-old"]]);
    assertUsage(await tetCtl(["archive-reopen", "tab-2"]), /unknown archived tab: tab-2 \(see archive-list\)/);
    refuseArchive = "The Claude Code session was deleted outside TET";
    const refused = await tetCtl(["archive-reopen", "s-old"]);
    assert.equal(refused.status, EXIT_CODES.internal);
    assert.match(refused.stderr, /deleted outside TET/);
  });

  it("renames a tab", async () => {
    assert.deepEqual((await tetCtl(["tabs-rename", "tab-2", "Build log"])).result, { renamed: "tab-2" });
    assert.deepEqual(calls.renamed, [["tab-2", "Build log"]]);
  });

  it("fails rather than reporting a rename the agent refused", async () => {
    refuseRename = "Could not rename Claude Code session: no such session";
    const answer = await tetCtl(["tabs-rename", "tab-2", "Build log"]);
    assert.equal(answer.status, EXIT_CODES.internal);
    assert.match(answer.stderr, /no such session/);
  });

  it("refuses to rename a tab it does not know", async () => {
    assert.equal((await tetCtl(["tabs-rename", "tab-9", "Build log"])).status, EXIT_CODES.usage);
    assert.deepEqual(calls.renamed, []);
  });

  it("lists what only the session manager knows of a tab", async () => {
    const [, second] = (await tetCtl(["tabs-list"])).result as { reportedSessionId?: string; sandbox?: string }[];
    assert.deepEqual([second.reportedSessionId, second.sandbox], ["reported-2", "tet-claude-abc"]);
  });

  it("starts and restarts a tab it knows, and refuses one it does not", async () => {
    assert.deepEqual((await tetCtl(["tabs-start", "tab-2"])).result, { started: "tab-2" });
    assert.deepEqual((await tetCtl(["tabs-restart", "tab-2"])).result, { restarted: "tab-2" });
    assert.equal((await tetCtl(["tabs-start", "tab-9"])).status, EXIT_CODES.usage);
    assert.deepEqual([calls.started, calls.restarted], [["tab-2"], ["tab-2"]]);
    assert.deepEqual(
      calls.shown,
      [
        [PROJECT.id, "tab-2"],
        [PROJECT.id, "tab-2"],
      ],
      "brought to the front",
    );
  });

  it("refuses to start or restart a tab with nothing to do", async () => {
    assertUsage(await tetCtl(["tabs-start", OWN_TAB]), /not waiting for its first start/);
    assertUsage(await tetCtl(["tabs-restart", OWN_TAB]), /nothing to restart/);
  });

  it("waits until a tab has what was asked for", async () => {
    const waiting = tetCtl(["tabs-wait", "tab-2", "--session", "--status", "running"]);
    // Bound only once the wait polls: earlier, the CLI's start could outlast it and nothing would wait.
    await eventually("the wait polling", () => calls.inspected.length > 2, 5000);
    tab2Session = "s-2";
    const run = await waiting;
    assert.equal(run.status, EXIT_CODES.ok);
    assert.equal((run.result as TabDescriptor).sessionId, "s-2");
  });

  it("gives up waiting after the timeout, saying what is missing", async () => {
    const run = await tetCtl(["tabs-wait", "tab-2", "--session", "--timeout", "1"]);
    assert.equal(run.status, EXIT_CODES.timeout);
    assert.match(run.stderr, /tab-2 is still not bound to a session/);
  });

  it("stops waiting once the CLI is gone", async () => {
    // The verb itself, handed what the server hands it once a closed connection is seen (the wiring
    // is held by the env-request that is withdrawn when its caller leaves).
    const gone = new AbortController();
    const waiting = Promise.resolve(
      verbs(deps())["tabs-wait"](
        { tabId: "tab-2", session: true, timeout: 3600, project: PROJECT.id },
        { side: HOST_CALLER },
        undefined,
        gone.signal,
      ),
    );
    const refused = waiting.then(
      () => undefined,
      (error: unknown) => error,
    );
    await eventually("the wait polling", () => calls.inspected.length > 2, 5000);
    gone.abort();
    const error = await refused;
    assert.ok(error instanceof ControlError);
    assert.equal(error.code, "timeout");
    assert.ok(error.message.includes("the caller is gone"), error.message);
    const polled = calls.inspected.length;
    // An await later, nothing is left that could look again.
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls.inspected.length, polled, "no polling for a caller that is gone");
  });

  it("refuses to wait for nothing", async () => {
    assert.equal((await tetCtl(["tabs-wait", "tab-2"])).status, EXIT_CODES.usage);
  });

  it("refuses to wait for a status there is none of", async () => {
    assert.equal((await tetCtl(["tabs-wait", "tab-2", "--status", "runing"])).status, EXIT_CODES.usage);
  });

  it("presses keys in a tab, one write each", async () => {
    assert.deepEqual((await tetCtl(["tabs-keys", "tab-2", "down", "enter"])).result, { pressed: "tab-2" });
    assert.deepEqual(calls.written, [
      ["tab-2", "\x1b[B"],
      ["tab-2", "\r"],
    ]);
  });

  it("presses the keys that interrupt and correct", async () => {
    await tetCtl(["tabs-keys", "tab-2", "ctrl-c", "backspace", "shift-tab"]);
    assert.deepEqual(calls.written, [
      ["tab-2", ""],
      ["tab-2", ""],
      ["tab-2", "[Z"],
    ]);
  });

  it("presses no key it does not know, and types no text", async () => {
    assert.equal((await tetCtl(["tabs-keys", "tab-2"])).status, EXIT_CODES.usage, "no key");
    assertUsage(await tetCtl(["tabs-keys", "tab-2", "enter", "hello"]), /unknown key: hello/);
    assert.deepEqual(calls.written, [], "not even the keys before it");
  });

  it("types text into a tab as one write, without Enter", async () => {
    assert.deepEqual((await tetCtl(["tabs-text", "tab-2", "fix the build\nthen test"])).result, { typed: "tab-2" });
    assert.deepEqual(calls.written, [["tab-2", "fix the build\nthen test"]]);
    assert.equal((await tetCtl(["tabs-text", "tab-2"])).status, EXIT_CODES.usage, "no text");
  });

  it("answers what a tab's terminal shows, its last n KB", async () => {
    assert.deepEqual((await tetCtl(["tabs-output", "tab-2"])).result, { output: "bold line\nnext" });
    const last = (await tetCtl(["tabs-output", OWN_TAB, "--kb", "1"])).result as { output: string };
    assert.equal(last.output.length, 1024);
    assert.ok(last.output.endsWith("end"));
    assert.equal((await tetCtl(["tabs-output", "tab-2", "--kb", "x"])).status, EXIT_CODES.usage);
    assert.equal((await tetCtl(["tabs-output", "tab-2", "--kb", "0"])).status, EXIT_CODES.usage);
  });

  it("fails a tab's output the window does not answer", async () => {
    const run = await tetCtl(["tabs-output", "tab-2", "--worktree", "four"]);
    assert.equal(run.status, EXIT_CODES.internal);
    assert.match(run.stderr, /window did not answer/);
  });

  it("refuses a sandboxed tab every verb that acts on this machine", async () => {
    const refused = [
      ["tabs-run-command", "build"],
      ["commands-list"],
      ["projects-add", workDir],
      ["projects-remove", "--project", OTHER.id],
      ["projects-set-env-profile", "Work", "--confirm"],
      ["settings-set", "general.darkTheme", "dark-modern"],
      ["contacts-merge", "1", "--into", "2"],
      ["contacts-detach", "1", "12"],
      ["contacts-add-mail-address", "1", "mira@example.org"],
      ["app-restart", "--confirm"],
      ["env-request", "GITLAB_TOKEN"],
      ["env-list"],
      ["env-profiles-list"],
      ["env-profiles-add", "Private"],
      ["env-profiles-update", "Work", "--default"],
      ["env-profiles-remove", "Idle", "--confirm"],
      ["env-copy", "STRIPE_KEY", "--from", "Work", "--confirm"],
      ["env-remove", "GITLAB_TOKEN"],
      ["sbx-accounts-list"],
      ["sbx-sign-in", "work"],
      ["sbx-set-enabled", "off"],
      ["sbx-set-hosts", "example.com"],
      ["sbx-set-mcp", "notion=https://mcp.notion.com/mcp"],
    ];
    for (const args of refused) {
      assertRefused(await tetCtl(args, FROM_SANDBOX), /inside a sandbox/, args[0]);
    }
    const shell = await tetCtl(["tabs-create", "--agent", "shell"], FROM_SANDBOX);
    assert.equal(shell.status, EXIT_CODES.unauthorized, "a shell tab runs on this machine");
    assert.deepEqual(
      [calls.commands, calls.added, calls.removed, calls.started, calls.restarted, calls.written, calls.shutdown, calls.created],
      [[], [], [], [], [], [], [], []],
    );
    assert.equal(settings.general.darkTheme, "dark-modern");
    assert.equal(settings.prompts.texts.commitMessage, "");
    assert.deepEqual(calls.sbxSaved, []);
    assert.deepEqual(calls.sbxSignedIn, []);
  });

  it("signs sbx in with a kept access token only, and says who is signed in", async () => {
    sbxStatus = { ...sbxStatus, signedIn: false };
    assert.deepEqual((await tetCtl(["sbx-accounts-list"])).result, { signedIn: false, accounts: ["skale", "work"] });
    assert.equal((await tetCtl(["sbx-sign-in", "stranger"])).status, EXIT_CODES.usage, "no token kept for that user");
    sbxRefusal = "auth login failed: docker access-token request failed with status 400";
    assert.match((await tetCtl(["sbx-sign-in", "work"])).stderr, /status 400/);
    assert.deepEqual(calls.sbxSignedIn, []);
    sbxRefusal = undefined;
    assert.deepEqual((await tetCtl(["sbx-sign-in", "work"])).result, { signedIn: true, account: "work" });
    assert.deepEqual(calls.sbxSignedIn, ["work"]);
    assert.deepEqual((await tetCtl(["sbx-accounts-list"])).result, { signedIn: true, account: "work", accounts: ["skale", "work"] });
    sbxNotKept = "no keyring";
    assert.deepEqual((await tetCtl(["sbx-sign-in", "skale"])).result, { signedIn: true, account: "skale", notKept: "no keyring" });
  });

  it("passes the account of the project's host on only where it has one, and never for a sandbox", async () => {
    assertRefused(await tetCtl(["sbx-set-account", "on"], FROM_SANDBOX), /inside a sandbox/, "from a sandbox");
    assert.equal(sbxAccountHost, "github.com");
    assert.deepEqual((await tetCtl(["sbx-set-account", "on"])).result, { saved: true, restartRequired: true });
    assert.equal(sbxAccountHost, "gitlab.example.com", "the host of now");
    assert.deepEqual((await tetCtl(["sbx-set-account", "on"])).result, { saved: true, restartRequired: false });
    projectAccountHost = undefined;
    assertUsage(await tetCtl(["sbx-set-account", "on"]), /has no account in TET/);
    assert.equal((await tetCtl(["sbx-set-account", "off"])).status, EXIT_CODES.ok, "off needs none");
    assert.equal(sbxAccountHost, undefined);
  });

  it("changes one SBX setting and saves the rest as it stands, a stored value kept with its name", async () => {
    const hosts = await tetCtl(["sbx-set-hosts", "example.com", "*.example.org:8080"]);
    assert.deepEqual(hosts.result, { saved: true, restartRequired: false }, "a host applies at once");
    const [[projectId, request, local]] = calls.sbxSaved;
    assert.equal(projectId, PROJECT.id);
    assert.deepEqual(request, {
      ...EMPTY_SBX_SETTINGS,
      enabled: true,
      environment: ["API_KEY"],
      hosts: ["example.com", "*.example.org:8080"],
    });
    assert.deepEqual(local, {
      environment: { values: {}, from: { API_KEY: "API_KEY" } },
      skills: EMPTY_SBX_SKILLS,
      accountHost: "github.com",
    });
    const folder = path.resolve("/data/one");
    const paths = await tetCtl(["sbx-set-paths", `${folder}:ro`]);
    assert.deepEqual(paths.result, { saved: true, restartRequired: true }, "a mount is added at a tab's start");
    assert.deepEqual(sbxSettings.paths, [{ path: folder, access: "ro" }]);
    assert.equal((await tetCtl(["sbx-set-ports", "8080:80"])).status, EXIT_CODES.ok);
    assert.deepEqual(sbxSettings.ports, [{ host: "8080", container: "80" }]);
    assert.equal((await tetCtl(["sbx-set-environment", "DB_URL"])).status, EXIT_CODES.ok);
    assert.deepEqual(sbxSettings.environment, ["DB_URL"]);
    assert.deepEqual(calls.sbxSaved.at(-1)?.[2].environment, { values: {}, from: { DB_URL: "DB_URL" } }, "a bare name types no value");
    assert.equal((await tetCtl(["sbx-set-environment", "DB_URL=a=b", "MODE="])).status, EXIT_CODES.ok);
    assert.deepEqual(sbxSettings.environment, ["DB_URL", "MODE"]);
    assert.deepEqual(
      calls.sbxSaved.at(-1)?.[2].environment,
      { values: { DB_URL: "a=b" }, from: { DB_URL: "DB_URL", MODE: "MODE" } },
      "NAME=value types a value, split at the first =, an empty one none",
    );
    assert.equal((await tetCtl(["sbx-set-mcp", "notion=https://mcp.notion.com/mcp?a=b", "linear"])).status, EXIT_CODES.ok);
    assert.deepEqual(
      sbxSettings.mcp,
      [
        { name: "notion", url: "https://mcp.notion.com/mcp?a=b" },
        { name: "linear", url: "" },
      ],
      "NAME=url splits at the first =, a bare NAME has no url",
    );
    assert.equal((await tetCtl(["sbx-set-mcp", "notion=https://a.example/mcp", "notion"])).status, EXIT_CODES.usage, "one server per name");
    mcpRegistered = [
      { name: "notion", url: "", transport: "remote http", status: "needs-auth" },
      { name: "linear", url: "", transport: "remote http", status: "ready" },
      { name: "slack", url: "", transport: "remote http", status: "needs-auth" },
    ];
    mcpRefusal = { notion: "authorization timed out" };
    assert.deepEqual((await tetCtl(["sbx-set-mcp", "notion", "linear"])).result, { saved: true, restartRequired: false });
    assert.deepEqual(calls.mcpSignedIn, [], "no browser without --auth");
    const authed = await tetCtl(["sbx-set-mcp", "notion", "linear", "--auth"]);
    assert.deepEqual(authed.result, {
      saved: true,
      restartRequired: false,
      signedIn: [],
      notSignedIn: { notion: "authorization timed out" },
    });
    assert.deepEqual(calls.mcpSignedIn, ["notion"], "only a kept server that needs a sign-in, and not slack");
    assert.equal((await tetCtl(["sbx-set-mcp"])).status, EXIT_CODES.ok, "none clears them");
    assert.deepEqual(sbxSettings.mcp, []);
    assert.equal((await tetCtl(["sbx-set-skills", "skills", "ro"])).status, EXIT_CODES.ok);
    assert.equal((await tetCtl(["sbx-set-skills-folder", folder])).status, EXIT_CODES.ok);
    assert.deepEqual(sbxSkills, { ...EMPTY_SBX_SKILLS, skills: "ro", skillsFolder: folder });
    assert.equal((await tetCtl(["sbx-set-skills-folder"])).status, EXIT_CODES.ok, "no path: each agent's own");
    assert.deepEqual(sbxSkills, { ...EMPTY_SBX_SKILLS, skills: "ro" });
    assert.equal((await tetCtl(["sbx-set-hosts"])).status, EXIT_CODES.ok, "none clears them");
    assert.deepEqual(sbxSettings.hosts, []);
    assert.deepEqual((await tetCtl(["sbx-get"])).result, {
      status: sbxStatus,
      settings: sbxSettings,
      stored: { environment: ["API_KEY"], skills: sbxSkills, accountHost: "github.com" },
      problems: {},
    });
  });

  it("refuses an SBX setting the dialog would not save", async () => {
    const refused = [
      ["sbx-set-ports", "8080"],
      ["sbx-set-ports", "8080:0"],
      ["sbx-set-paths", "relative:ro"],
      ["sbx-set-paths", `${path.resolve("/data")}:x`],
      ["sbx-set-environment", "PATH"],
      ["sbx-set-environment", "1X"],
      ["sbx-set-environment", "DB_URL", "DB_URL=x"],
      ["sbx-set-skills", "memory", "ro"],
      ["sbx-set-enabled", "maybe"],
    ];
    for (const args of refused) {
      assert.equal((await tetCtl(args)).status, EXIT_CODES.usage, args.join(" "));
    }
    sbxStatus = { installed: true, signedIn: false, policyInitialized: false, blockers: [] };
    assert.match((await tetCtl(["sbx-set-enabled", "on"])).stderr, /not signed in/);
    assert.deepEqual(calls.sbxSaved, []);
  });

  it("saves what can be applied and answers what was left out, as sbx-get does", async () => {
    sbxProblems = { hosts: { "closed.example.com": "Forbidden by governance" } };
    const saved = await tetCtl(["sbx-set-hosts", "open.example.com", "closed.example.com"]);
    assert.deepEqual(saved.result, { saved: true, restartRequired: false, notApplied: sbxProblems });
    assert.deepEqual(sbxSettings.hosts, ["open.example.com"]);
    assert.deepEqual((await tetCtl(["sbx-get"])).result, {
      status: sbxStatus,
      settings: sbxSettings,
      stored: { environment: ["API_KEY"], skills: sbxSkills, accountHost: "github.com" },
      problems: sbxProblems,
    });
  });

  it("changes nothing but the switch while SBX is disabled", async () => {
    sbxSettings = EMPTY_SBX_SETTINGS;
    assert.match((await tetCtl(["sbx-set-hosts", "example.com"])).stderr, /sbx-set-enabled on first/);
    assert.deepEqual((await tetCtl(["sbx-set-enabled", "on"])).result, { saved: true, restartRequired: false });
    assert.equal(sbxSettings.enabled, true);
  });

  it("changes no SBX Settings of a worktree, which takes its project's", async () => {
    for (const args of [
      ["sbx-set-enabled", "on"],
      ["sbx-set-hosts", "example.com"],
    ]) {
      assertUsage(
        await tetCtl(args, { [CONTROL_ENV.worktree]: WORKTREE.worktree }),
        /takes its SBX Settings from its project one/,
        args[0],
      );
    }
    assert.equal(calls.sbxSaved.length, 0);
  });

  it("answers a sandboxed tab for its own project only", async () => {
    // editor-get: its own test below, since a sandbox reads only a file inside the repository.
    assertRefused(await tetCtl(["editor-get", "--project", OTHER.id], FROM_SANDBOX), /own repository or worktree/, "editor-get");
    const issueVerbs = [
      ["issues-get-source"],
      ["issues-set-source", "group/tracker"],
      ["issues-unread"],
      ["issues-mark-seen", "7"],
      ["issues-list"],
      ["issues-latest"],
      ["issues-filter-options"],
      ["issues-read", "7"],
      ["issues-image", "abc"],
      ["issues-field-options", "7", "labels"],
      ["issues-set-field", "7", "weight", "3"],
      ["issues-create", "A title"],
      ["issues-update", "7", "--title", "New"],
      ["issues-delete", "7", "--confirm"],
      ["issues-comment", "7", "A comment"],
      ["issues-edit-comment", "note-1", "Edited"],
      ["issues-delete-comment", "note-1", "--confirm"],
      ["issues-open", "7"],
      ["issues-send-to-agent", "7", "--agent", "claude"],
      ["issues-session", "7"],
    ];
    const tabVerbs = [["tabs-list"], ["tabs-close", "tab-2"], ["tabs-archive", "tab-2"], ["archive-list"], ["archive-reopen", "s-sbx"]];
    tab2Session = "s2";
    const changeRequestVerbs = [["change-requests-create", "A title"]];
    const contactVerbs = [
      ["contacts-list"],
      ["contacts-unread"],
      ["contacts-read", "1"],
      ["contacts-mark-seen", "1"],
      ["contacts-set-done", "1", "11:c", "on"],
      ["contacts-update", "1", "--notes", "x"],
      ["contacts-set-field", "1", "Plan", "Pro"],
      ["contacts-remove-field", "1", "Customer"],
      ["contacts-add-to-project", "1"],
      ["contacts-remove-from-project", "1"],
      ["contacts-open", "1"],
      ["contacts-send-to-agent", "1", "11:c", "--agent", "claude"],
      ["contacts-create-issue", "1", "11:c", "--agent", "claude"],
      ["contacts-session", "1"],
    ];
    for (const args of [
      ...tabVerbs,
      ["sbx-get"],
      ["sbx-set-environment", "MODE=1"],
      ...issueVerbs,
      ...changeRequestVerbs,
      ...contactVerbs,
    ]) {
      const elsewhere = await tetCtl([...args, "--project", OTHER.id], FROM_SANDBOX);
      // A contact is no project's: some of its verbs take none.
      if (CONTROL_VERBS.find((entry) => entry.verb === args[0])?.flags?.includes("project")) {
        assertRefused(elsewhere, /own project/, args[0]);
      } else {
        assertUsage(elsewhere, /takes no --project/, args[0]);
      }
      assert.equal((await tetCtl(args, FROM_SANDBOX)).status, EXIT_CODES.ok, `${args[0]} in its own`);
    }
    for (const args of [["repository-get"], ["explorer-list"]]) {
      assertRefused(await tetCtl([...args, "--project", OTHER.id], FROM_SANDBOX), /own repository or worktree/, args[0]);
      assert.equal((await tetCtl(args, FROM_SANDBOX)).status, EXIT_CODES.ok, `${args[0]} in its own`);
    }
    assert.deepEqual(
      (await tetCtl(["projects-list"], FROM_SANDBOX)).result,
      [{ ...PROJECT, worktrees: PROJECT.worktrees.filter((worktree) => worktree.key !== undefined) }],
      "its project, with the worktrees TET made",
    );
    assert.deepEqual((await tetCtl(["tabs-create", "--agent", "claude"], FROM_SANDBOX)).result, tab("tab-new"));
    assert.deepEqual(calls.created, ["claude (sandbox only)"]);
    assert.equal((await tetCtl(["version"], FROM_SANDBOX)).status, EXIT_CODES.ok);
    assert.equal((await tetCtl(["contacts-status"], FROM_SANDBOX)).status, EXIT_CODES.ok);
    assert.equal((await tetCtl(["notices-list"], FROM_SANDBOX)).status, EXIT_CODES.ok);
    assert.equal((await tetCtl(["hook", "stop"], FROM_SANDBOX)).status, EXIT_CODES.ok);
  });

  it("closes, renames and reads from a sandbox only a tab running there", async () => {
    for (const args of [
      ["tabs-close", OWN_TAB],
      ["tabs-archive", OWN_TAB],
      ["archive-reopen", "s-old"],
      ["tabs-rename", OWN_TAB, "x"],
      ["tabs-output", OWN_TAB],
      ["tabs-hand-over", OWN_TAB, "--agent", "claude"],
      ["issues-link-session", "7", OWN_TAB],
      ["issues-unlink-session", "7", OWN_TAB],
      ["contacts-link-session", "1", OWN_TAB],
      ["contacts-unlink-session", "1", OWN_TAB],
    ]) {
      assertUsage(await tetCtl(args, FROM_SANDBOX), /runs on this machine/, args[0]);
    }
    assert.deepEqual([calls.issueLinks, calls.archived], [[], []], "no host tab's session linked, archived or reopened");
    assert.deepEqual(
      ((await tetCtl(["archive-list"], FROM_SANDBOX)).result as TabDescriptor[]).map(({ tabId }) => tabId),
      ["s-sbx"],
    );
    assert.equal((await tetCtl(["issues-link-session", "7", "tab-2"], FROM_SANDBOX)).status, EXIT_CODES.ok, "tab-2 runs in the sandbox");
    assert.equal((await tetCtl(["tabs-rename", "tab-2", "x"], FROM_SANDBOX)).status, EXIT_CODES.ok, "tab-2 runs in the sandbox");
    assert.deepEqual((await tetCtl(["tabs-output", "tab-2"], FROM_SANDBOX)).result, { output: "bold line\nnext" });
    assert.equal((await tetCtl(["tabs-hand-over", "tab-2", "--agent", "claude"], FROM_SANDBOX)).status, EXIT_CODES.ok);
    assert.deepEqual(calls.handedOff, [["tab-2", "claude", true]], "held to the sandbox");
  });

  it("starts, restarts, presses keys and types in and waits on a sandboxed tab of its project, never a host tab", async () => {
    for (const args of [
      ["tabs-start", OWN_TAB],
      ["tabs-restart", OWN_TAB],
      ["tabs-keys", OWN_TAB, "enter"],
      ["tabs-text", OWN_TAB, "hello"],
      ["tabs-wait", OWN_TAB, "--stopped"],
    ]) {
      assertUsage(await tetCtl(args, FROM_SANDBOX), /runs on this machine/, args[0]);
    }
    assert.deepEqual([calls.started, calls.restarted, calls.written], [[], [], []], "nothing done to a host tab");
    // A worktree's sandboxed tab, from the repository's sandbox.
    const inWorktree = ["--worktree", "four"];
    assert.deepEqual((await tetCtl(["tabs-start", "tab-2", ...inWorktree], FROM_SANDBOX)).result, { started: "tab-2" });
    assert.deepEqual((await tetCtl(["tabs-restart", "tab-2", ...inWorktree], FROM_SANDBOX)).result, { restarted: "tab-2" });
    assert.equal((await tetCtl(["tabs-keys", "tab-2", "enter", ...inWorktree], FROM_SANDBOX)).status, EXIT_CODES.ok);
    assert.equal((await tetCtl(["tabs-text", "tab-2", "hello", ...inWorktree], FROM_SANDBOX)).status, EXIT_CODES.ok);
    assert.equal(calls.written.length, 2);
    const listed = (await tetCtl(["tabs-list", ...inWorktree], FROM_SANDBOX)).result as TabDescriptor[];
    assert.deepEqual(
      listed.map((entry) => entry.tabId),
      ["tab-2"],
      "no host tab listed",
    );
    assertRefused(await tetCtl(["tabs-start", "tab-2", "--project", OTHER.id], FROM_SANDBOX), /own project/, "another project");
  });

  it("creates and deletes a sandboxed tab's worktrees of its own project only", async () => {
    assertRefused(await tetCtl(["worktrees-add", "x", "--project", OTHER.id], FROM_SANDBOX), /own project/, "worktrees-add");
    assertRefused(await tetCtl(["worktrees-delete", "four", "--project", OTHER.id], FROM_SANDBOX), /own project/, "worktrees-delete");
    assert.equal((await tetCtl(["worktrees-add", "x"], FROM_SANDBOX)).status, EXIT_CODES.ok);
    const fromWorktreeSandbox = { ...FROM_SANDBOX, [CONTROL_ENV.worktree]: WORKTREE.worktree };
    assert.equal(
      (await tetCtl(["worktrees-add", "y", "--project", PROJECT.id], fromWorktreeSandbox)).status,
      EXIT_CODES.ok,
      "its project's repository named",
    );
    assert.deepEqual(calls.worktreesAdded, [
      [PROJECT.id, "x"],
      [PROJECT.id, "y"],
    ]);
    assert.deepEqual((await tetCtl(["worktrees-delete", "four", "--force"], FROM_SANDBOX)).result, { deleted: "four" });
  });

  it("answers the latest events, as many as asked for", async () => {
    const run = await tetCtl(["events-tail", "--tail", "2"]);
    assert.deepEqual(
      (run.result as { at: number }[]).map((event) => event.at),
      [2, 3],
    );
  });

  it("answers a sandbox only the events of tabs running there", async () => {
    const run = await tetCtl(["events-tail", "--tail", "4"], FROM_SANDBOX);
    assert.deepEqual(
      (run.result as { at: number }[]).map((event) => event.at),
      [1, 2, 3],
      "no host tab's event",
    );
  });

  it("answers a sandbox the events of its project's worktrees, and of no other project", async () => {
    assert.equal((await tetCtl(["events-tail", "--worktree", "four"], FROM_SANDBOX)).status, EXIT_CODES.ok);
    assertRefused(await tetCtl(["events-tail", "--project", OTHER.id], FROM_SANDBOX), /own project/, "events-tail");
  });

  it("opens a file in the preview tab, or kept, and answers what the active tab shows", async () => {
    assert.deepEqual((await tetCtl(["editor-open", "src/a.ts"])).result, { opened: "src/a.ts", keep: false });
    assert.deepEqual((await tetCtl(["editor-open", "src/b.ts", "--keep"])).result, { opened: "src/b.ts", keep: true });
    assert.deepEqual(calls.editorsOpened, [
      [PROJECT.id, "src/a.ts", false],
      [PROJECT.id, "src/b.ts", true],
    ]);
    assert.deepEqual((await tetCtl(["editor-get"])).result, { ...ACTIVE_EDITOR, content: "edited" });
    assert.equal((await tetCtl(["editor-get", "--project", OTHER.id])).result, null, "no editor tab there");
    assert.deepEqual((await tetCtl(["editor-list"])).result, EDITOR_LISTING);
    assert.deepEqual((await tetCtl(["editor-list", "--project", OTHER.id])).result, []);
  });

  it("shows a sandboxed tab no file reached through a link out of the repository", async (t) => {
    const root = fs.mkdtempSync(path.join(workDir, "repo-"));
    const outside = fs.mkdtempSync(path.join(workDir, "outside-"));
    fs.writeFileSync(path.join(root, "a.txt"), "inside");
    fs.writeFileSync(path.join(outside, "secret.txt"), "host");
    // A junction on win32, where a file symlink needs developer mode; ignored elsewhere.
    fs.symlinkSync(outside, path.join(root, "leak"), "junction");
    const original = { root: PROJECT.path, editor: ACTIVE_EDITOR.path };
    PROJECT.path = root;
    t.after(() => {
      PROJECT.path = original.root;
      ACTIVE_EDITOR.path = original.editor;
    });
    assert.equal((await tetCtl(["editor-get"], FROM_SANDBOX)).status, EXIT_CODES.ok, "a file inside");
    assert.equal((await tetCtl(["editor-open", "a.txt"], FROM_SANDBOX)).status, EXIT_CODES.ok, "opened inside");
    for (const editor of ["leak/secret.txt", "gone.txt"]) {
      ACTIVE_EDITOR.path = editor;
      assertRefused(await tetCtl(["editor-get"], FROM_SANDBOX), /missing or leads outside/, editor);
      assertRefused(await tetCtl(["editor-open", editor], FROM_SANDBOX), /missing or leads outside/, `open ${editor}`);
      assert.equal((await tetCtl(["editor-get"])).status, EXIT_CODES.ok, `${editor} on this machine`);
    }
  });

  it("opens a file under the path the editor tabs match, and refuses one outside the repository", async () => {
    // PROJECT's root is "", resolved like the working directory.
    for (const typed of ["./src/a.ts", "src\\a.ts", "src/../src/a.ts", path.resolve("src", "a.ts")]) {
      assert.deepEqual((await tetCtl(["editor-open", typed])).result, { opened: "src/a.ts", keep: false }, typed);
    }
    for (const typed of ["../a.ts", path.resolve("..", "a.ts"), "."]) {
      assertUsage(await tetCtl(["editor-open", typed]), /not inside the repository/, typed);
    }
    assert.equal(calls.editorsOpened.length, 4);
  });

  it("lists the Explorer's files and the notices shown", async () => {
    assert.deepEqual(((await tetCtl(["explorer-list"])).result as { files: string[] }).files, ["p1.txt"]);
    assert.deepEqual((await tetCtl(["notices-list"])).result, [{ severity: "error", message: "Could not delete", at: 1 }]);
  });

  it("refuses too many arguments", async () => {
    assert.equal((await tetCtl(["tabs-rename", "tab-2", "a", "b"])).status, EXIT_CODES.usage);
  });

  it("takes an argument starting with -- as it is after a bare --", async () => {
    assertUsage(await tetCtl(["tabs-rename", "tab-2", "--wip"]), /unknown option: --wip/);
    assert.deepEqual((await tetCtl(["tabs-rename", "tab-2", "--", "--wip"])).result, { renamed: "tab-2" });
    assert.deepEqual(calls.renamed.at(-1), ["tab-2", "--wip"]);
  });

  // Telling the window is projects.ts's own doing (projects.test.ts), the same for both transports.
  it("adds a project", async () => {
    const run = await tetCtl(["projects-add", workDir]);
    assert.equal((run.result as Project).id, "p3");
    assert.deepEqual(calls.added, [workDir]);
  });

  it("passes on what adding a project had to say", async () => {
    assertUsage(await tetCtl(["projects-add", "/nowhere"]), /not a folder/);
  });

  it("removes another project at once", async () => {
    assert.deepEqual((await tetCtl(["projects-remove", "--project", OTHER.id])).result, { removed: OTHER.id });
    assert.deepEqual(calls.removed, [OTHER.id]);
  });

  it("removes a project with worktrees only once confirmed", async () => {
    editorListing = [];
    assertUsage(
      await tetCtl(["projects-remove", "--project", PROJECT.id], { [CONTROL_ENV.projectId]: OTHER.id }),
      /deletes its 1 worktree with their branches/,
    );
    assert.deepEqual(calls.removed, []);
    assert.deepEqual(
      (await tetCtl(["projects-remove", "--project", PROJECT.id, "--confirm"], { [CONTROL_ENV.projectId]: OTHER.id })).result,
      {
        removed: PROJECT.id,
      },
    );
    assert.deepEqual(calls.removed, [PROJECT.id]);
  });

  it("runs a project in another environment profile only once confirmed, answering its own caller first", async () => {
    const set = ["projects-set-env-profile", "work"];
    assertUsage(await tetCtl(set), /restarts every tab of one.*Ask the user, then pass --confirm/);
    assertUsage(await tetCtl(["projects-set-env-profile", "Private", "--confirm"]), /unknown environment profile: Private/);
    assert.deepEqual((await tetCtl([...set, "--project", OTHER.id, "--confirm"])).result, { applied: "Work" });
    assert.deepEqual(calls.profilesApplied, [[OTHER.id, "work"]]);
    assert.deepEqual((await tetCtl([...set, "--confirm"])).result, { applied: "Work" });
    await eventually("what the answer was followed by", () => calls.profilesApplied.some(([projectId]) => projectId === PROJECT.id));

    refuseProfile = "The profile was deleted meanwhile";
    assertUsage(await tetCtl([...set, "--project", OTHER.id, "--confirm"]), /deleted meanwhile/);
    await tetCtl([...set, "--confirm"]);
    await eventually("the notice", () => calls.notices.some(([severity, message]) => severity === "error" && message === refuseProfile));
    OTHER.sandboxed = true;
    assertUsage(await tetCtl([...set, "--project", OTHER.id, "--confirm"]), /two runs in no environment profile while SBX is enabled/);
  });

  it("creates a worktree of the caller's project, named by its new branch", async () => {
    const run = await tetCtl(["worktrees-add", "feature/x"]);
    assert.deepEqual(run.result, { projectId: PROJECT.id, worktree: "k5", branch: "feature/x", path: "/wt/feature/x" });
    assert.deepEqual(calls.worktreesAdded, [[PROJECT.id, "feature/x"]]);
    assert.equal((await tetCtl(["worktrees-add", "a", "b"])).status, EXIT_CODES.usage, "no start point to name");
  });

  it("passes on what git said when a worktree could not be created", async () => {
    assertUsage(await tetCtl(["worktrees-add", "taken"]), /already exists/);
  });

  it("deletes a worktree named by its branch, forced only when asked", async () => {
    assertUsage(await tetCtl(["worktrees-delete", "four"]), /uncommitted changes/);
    assert.deepEqual((await tetCtl(["worktrees-delete", "four", "--force"])).result, { deleted: "four" });
    assert.deepEqual(calls.worktreesDeleted, [
      [refKeyOf(WORKTREE), false],
      [refKeyOf(WORKTREE), true],
    ]);
  });

  it("deletes only a worktree TET made of the project, and never the caller's own", async () => {
    assert.match((await tetCtl(["worktrees-delete", "main"])).stderr, /has no worktree main/);
    assert.match((await tetCtl(["worktrees-delete", "four", "--project", OTHER.id])).stderr, /has no worktree four/);
    assert.match((await tetCtl(["worktrees-delete", "five"])).stderr, /made elsewhere/);
    const own = await tetCtl(["worktrees-delete", "four"], { [CONTROL_ENV.worktree]: WORKTREE.worktree });
    assert.match(own.stderr, /cannot delete itself/);
    assert.deepEqual(calls.worktreesDeleted, []);
  });

  describe("worktrees-agent-merge", () => {
    beforeEach(() => {
      merging.deleteRefused = undefined;
    });

    it("merges the base into the worktree, fast-forwards the base in the repository, then deletes the worktree", async () => {
      const run = await tetCtl(["worktrees-agent-merge", "four"]);
      assert.equal(run.status, EXIT_CODES.ok, run.stderr);
      assert.deepEqual(run.result, { status: "merged", base: "main", branch: "four" });
      assert.deepEqual(calls.merges, [
        [refKeyOf(WORKTREE), "main", undefined],
        [PROJECT.id, "four", "main"],
      ]);
      assert.deepEqual(calls.worktreesDeleted, [[refKeyOf(WORKTREE), false]]);
      assert.deepEqual(calls.handed, [], "nothing to resolve, nothing handed");
    });

    it("answers a conflict with its files and the worktree as the caller sees it, deleting nothing", async () => {
      merging.merge = "conflict";
      const run = await tetCtl(["worktrees-agent-merge", "four"], FROM_SANDBOX);
      assert.equal(run.status, EXIT_CODES.ok, run.stderr);
      const result = run.result as { status: string; path: string; files: string[]; next: string };
      assert.equal(result.status, "conflicts");
      assert.equal(result.path, "/sbx/wt/four");
      assert.deepEqual(result.files, ["a.ts"]);
      assert.match(result.next, /git commit[^"]*"tet-ctl worktrees-agent-merge four" again/);
      assert.deepEqual(calls.handed, [[SANDBOX_TAB, ["/wt/four"]]]);
      assert.equal(calls.merges.length, 1, "no fast-forward");
      assert.deepEqual(calls.worktreesDeleted, []);
      // Run again while it is still mid-merge.
      const again = await tetCtl(["worktrees-agent-merge", "four"]);
      assert.match(again.stderr, /merge is in progress in \/wt\/four: resolve and commit it/);
    });

    it("refuses a caller inside the worktree it merges, saying where to run it from", async () => {
      assertUsage(
        await tetCtl(["worktrees-agent-merge", "four"], { [CONTROL_ENV.worktree]: WORKTREE.worktree }),
        /cannot run from the worktree it merges[^.]*close this tab\. Run "tet-ctl worktrees-agent-merge four" from another tab of the project/,
      );
      assert.deepEqual(calls.merges, []);
    });

    it("refuses what it cannot merge, each time saying what to do, and changes nothing", async () => {
      assert.match((await tetCtl(["worktrees-agent-merge", "five"])).stderr, /made elsewhere/);
      assert.match((await tetCtl(["worktrees-agent-merge", "nine"])).stderr, /has no worktree nine/);
      merging.checkedOut = "develop";
      assert.match(
        (await tetCtl(["worktrees-agent-merge", "four"])).stderr,
        /has develop checked out, not four's base main: run "git switch main" there/,
      );
      merging.checkedOut = "main";
      merging.changes = [{ path: "b.ts", status: "modified" }];
      assert.match(
        (await tetCtl(["worktrees-agent-merge", "four"])).stderr,
        /uncommitted changes, nothing was merged: have them committed or stashed/,
      );
      merging.changes = [];
      tab2Working = true;
      assert.match(
        (await tetCtl(["worktrees-agent-merge", "four"])).stderr,
        /mid-turn \(tab tab-2\), nothing was merged: wait until it is done/,
      );
      tab2Working = false;
      worktreeEditors = EDITOR_LISTING;
      assert.match(
        (await tetCtl(["worktrees-agent-merge", "four"])).stderr,
        /unsaved changes in a\.txt, nothing was merged: ask the user to save/,
      );
      worktreeEditors = [];
      merging.merge = "error";
      assert.match((await tetCtl(["worktrees-agent-merge", "four"])).stderr, /unrelated histories — four is unchanged/);
      assert.deepEqual(calls.merges, [[refKeyOf(WORKTREE), "main", undefined]], "only the failed merge ran");
      assert.deepEqual(calls.worktreesDeleted, []);
    });

    it("keeps the base as it is while conflict markers are left, or the fast-forward fails", async () => {
      merging.markers = ["a.ts"];
      assert.match(
        (await tetCtl(["worktrees-agent-merge", "four"])).stderr,
        /conflict markers are left in a\.ts of four, main is unchanged: remove them, commit/,
      );
      merging.markers = [];
      merging.forwardError = "fatal: Not possible to fast-forward, aborting.";
      assert.match(
        (await tetCtl(["worktrees-agent-merge", "four"])).stderr,
        /fast-forward, aborting\. — the merge is committed in four, main is unchanged[^]*run this again/,
      );
      assert.deepEqual(calls.worktreesDeleted, []);
    });

    it("says how to finish when the merged worktree could not be deleted", async () => {
      merging.deleteRefused = { ok: false, needsConfirmation: "uncommitted" };
      const run = await tetCtl(["worktrees-agent-merge", "four"]);
      assert.match(
        run.stderr,
        /four is merged into main, but its worktree could not be deleted — it has uncommitted changes since[^]*"tet-ctl worktrees-delete four" \(--force/,
      );
    });

    it("reaches only the worktrees of a sandboxed caller's own project", async () => {
      assertRefused(
        await tetCtl(["worktrees-agent-merge", "four", "--project", OTHER.id], FROM_SANDBOX),
        /own project/,
        "worktrees-agent-merge",
      );
      assert.equal((await tetCtl(["worktrees-agent-merge", "four"], FROM_SANDBOX)).status, EXIT_CODES.ok);
    });
  });

  it("answers before removing the caller's own project", async () => {
    editorListing = [];
    assert.deepEqual((await tetCtl(["projects-remove", "--project", PROJECT.id, "--confirm"])).result, { removed: PROJECT.id });
    await eventually("what the answer was followed by", () => calls.removed.includes(PROJECT.id));
  });

  it("refuses to remove a project while an editor tab of it has unsaved changes", async () => {
    assertUsage(await tetCtl(["projects-remove", "--project", PROJECT.id]), /unsaved changes in a\.txt/);
    assert.deepEqual(calls.removed, []);
  });

  it("relays a notification to the process behind the control channel", async () => {
    assert.deepEqual((await tetCtl(["notify", "Finished in repo", "--title", "Finished [Codex]"])).result, { notified: true });
    assert.deepEqual(calls.desktopNotifications, [
      ["Finished [Codex]", "Finished in repo", { ref: { projectId: PROJECT.id }, tabId: OWN_TAB }],
    ]);
  });

  it("refuses a desktop notification without a --title", async () => {
    assertUsage(await tetCtl(["notify", "Build finished"]), /needs a --title/);
    assert.deepEqual(calls.desktopNotifications, []);
  });

  it("is about no tab when the caller is not one", async () => {
    assert.deepEqual((await tetCtl(["notify", "see the log", "--title", "Build finished"], { [CONTROL_ENV.tabId]: undefined })).result, {
      notified: true,
    });
    assert.deepEqual(
      calls.desktopNotifications,
      [["Build finished", "see the log", undefined]],
      "a click then brings only the window forward",
    );
  });

  it("shows a notice in the window instead with --toast", async () => {
    assert.deepEqual((await tetCtl(["notify", "see the log", "--title", "Build failed", "--toast", "--severity", "error"])).result, {
      notified: true,
    });
    assert.deepEqual((await tetCtl(["notify", "Build finished", "--toast"])).result, { notified: true });
    const own = { ref: { projectId: PROJECT.id }, tabId: OWN_TAB };
    assert.deepEqual(calls.notices, [
      ["error", "see the log", "Build failed", own],
      ["info", "Build finished", undefined, own],
    ]);
    assert.deepEqual(calls.desktopNotifications, [], "no desktop notification beside it");
    assertUsage(await tetCtl(["notify", "x", "--toast", "--severity", "loud"]), /unknown severity/);
  });

  it("refuses to restart without --confirm", async () => {
    assertUsage(await tetCtl(["app-restart"]), /Ask the user/);
    assert.deepEqual(calls.shutdown, []);
  });

  it("answers, then restarts, with --confirm", async () => {
    assert.deepEqual((await tetCtl(["app-restart", "--confirm"])).result, { restarting: true });
    await eventually("what the answer was followed by", () => calls.shutdown.length === 1);
    assert.deepEqual(calls.shutdown, [true]);
  });

  // A prompt-submit hook's stdout is appended to the prompt: TET adds nothing there.
  it("hands a hook's payload over and adds nothing to the prompt", async () => {
    const payload = '{"session_id":"abc","background_tasks":[]}';
    const startedAt = Date.now();
    const run = await tetCtl(["hook", "prompt-submit"], {}, payload);
    assert.equal(run.status, EXIT_CODES.ok);
    assert.equal(run.stdout, "", "TET's system prompt went in once per session");
    assert.deepEqual(calls.hooks, [[OWN_TAB, "prompt-submit", payload]]);
    assert.deepEqual(calls.desktopNotifications, [], "nothing to notify about a prompt");
    // When the hook fired, not when handled: racing reports of one turn are ordered by it, so a
    // finished turn does not go back to working.
    const [at] = calls.hookTimes;
    assert.ok(typeof at === "number" && at >= startedAt && at <= Date.now(), `own time carried through, got ${String(at)}`);
  });

  it("answers a session start with TET's system prompt as added context", async () => {
    const payload = '{"session_id":"abc","source":"startup"}';
    const run = await tetCtl(["hook", "session-start"], {}, payload);
    assert.equal(run.status, EXIT_CODES.ok);
    assert.deepEqual(JSON.parse(run.stdout), {
      hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: systemPrompt(HOST_SIDE) },
    });
    assert.deepEqual(calls.hooks, [[OWN_TAB, "session-start", payload]]);
    assert.deepEqual(calls.desktopNotifications, [], "nothing to notify about a session");
  });

  it("gives a sandboxed session its control prompt without the environment variables", async () => {
    const run = await tetCtl(["hook", "session-start"], FROM_SANDBOX, "{}");
    assert.equal(run.status, EXIT_CODES.ok);
    const context = (JSON.parse(run.stdout) as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput.additionalContext;
    assert.equal(context, systemPrompt(SANDBOX_SIDE));
    assert.doesNotMatch(context, /environment variable/);
    assert.match(systemPrompt(HOST_SIDE), /environment variable/);
  });

  it("lists the variables it keeps without values, with those it overrides on this machine, and removes them", async () => {
    envNames = ["GITLAB_TOKEN", "PATH"];
    assert.deepEqual((await tetCtl(["env-list"])).result, [
      { name: "GITLAB_TOKEN", overridesMachine: false },
      { name: "PATH", overridesMachine: true },
    ]);
    assertUsage(await tetCtl(["env-remove", "GITLAB_TOKEN"]), /deletes its value in Standard for good. Ask the user, then pass --confirm/);
    assert.deepEqual((await tetCtl(["env-remove", "GITLAB_TOKEN", "--confirm"])).result, { removed: "GITLAB_TOKEN" });
    assert.equal((await tetCtl(["env-remove", "GITLAB_TOKEN", "--confirm"])).status, EXIT_CODES.usage, "gone already");
  });

  it("asks for several variables at once with the caller's tab, and answers what the dialog did", async () => {
    dialogAnswer = ["AUTOCONTRACT_USER", "AUTOCONTRACT_PASSWORD"];
    const saved = await tetCtl(["env-request", "AUTOCONTRACT_USER", "AUTOCONTRACT_PASSWORD", "AUTOCONTRACT_USER"]);
    assert.deepEqual(saved.result, {
      saved: ["AUTOCONTRACT_USER", "AUTOCONTRACT_PASSWORD"],
      restartRequired: true,
      appRestartRequired: false,
    });
    assert.deepEqual(calls.envAsks, [
      {
        ref: { projectId: PROJECT.id },
        tabId: OWN_TAB,
        profileId: START_PROFILE,
        names: ["AUTOCONTRACT_USER", "AUTOCONTRACT_PASSWORD"],
      },
    ]);
    dialogAnswer = ["CLAUDE_CONFIG_DIR"];
    assert.deepEqual(
      (await tetCtl(["env-request", "CLAUDE_CONFIG_DIR"])).result,
      { saved: ["CLAUDE_CONFIG_DIR"], restartRequired: true, appRestartRequired: true },
      "an agent's home is read when its project opens",
    );
    dialogAnswer = undefined;
    assert.deepEqual((await tetCtl(["env-request", "GITHUB_TOKEN"])).result, { cancelled: true });
    assert.equal((await tetCtl(["env-request"])).status, EXIT_CODES.usage, "no name");
    assert.equal((await tetCtl(["env-request", "not a name"])).status, EXIT_CODES.usage, "no variable name");
    for (const reserved of ["PATH", "Path", "TET_TAB_ID"]) {
      assertUsage(await tetCtl(["env-request", reserved]), /TET's own to set/, reserved);
    }
    // On win32 one variable, as the machine counts them.
    calls.envAsks.length = 0;
    await tetCtl(["env-request", "GITHUB_TOKEN", "github_token"]);
    assert.deepEqual(calls.envAsks[0].names, PLATFORM.envNamesIgnoreCase ? ["GITHUB_TOKEN"] : ["GITHUB_TOKEN", "github_token"]);
  });

  it("reads and changes the environment profile the caller's project runs in, or the one named", async () => {
    const inWork = { [CONTROL_ENV.projectId]: OTHER.id };
    const own = { name: "GITLAB_TOKEN", overridesMachine: false };
    const works = { name: "STRIPE_KEY", overridesMachine: false };
    assert.deepEqual((await tetCtl(["env-list"])).result, [own]);
    assert.deepEqual((await tetCtl(["env-list"], inWork)).result, [works]);
    assert.deepEqual((await tetCtl(["env-list", "--profile", "work"])).result, [works], "a name in any case");
    const outside = { [CONTROL_ENV.projectId]: undefined, [CONTROL_ENV.tabId]: undefined };
    assert.deepEqual((await tetCtl(["env-list"], outside)).result, [own], "the default without a project");
    assertUsage(await tetCtl(["env-list", "--profile", "Private"]), /unknown environment profile: Private \(one of Standard, Work, Idle\)/);

    assert.deepEqual((await tetCtl(["env-profiles-list"], inWork)).result, [
      { id: START_PROFILE, name: "Standard", variables: ["GITLAB_TOKEN"], projects: ["one"], default: true, applied: false },
      { id: "work", name: "Work", color: "red", variables: ["STRIPE_KEY"], projects: ["two"], default: false, applied: true },
      { id: "idle", name: "Idle", variables: [], projects: [], default: false, applied: false },
    ]);

    await tetCtl(["env-request", "STRIPE_KEY"], inWork);
    await tetCtl(["env-request", "STRIPE_KEY", "--profile", "Work"]);
    await tetCtl(["env-request", "STRIPE_KEY", "--profile", "Standard"], inWork);
    assert.deepEqual(
      calls.envAsks.map((ask) => ask.profileId),
      ["work", "work", START_PROFILE],
    );
    assert.equal((await tetCtl(["env-remove", "GITLAB_TOKEN", "--confirm"], inWork)).status, EXIT_CODES.usage, "not in its profile");
    OTHER.sandboxed = true;
    assertUsage(await tetCtl(["env-list"], inWork), /no environment profile while SBX is enabled/);
    assert.deepEqual((await tetCtl(["env-list", "--profile", "Work"], inWork)).result, [works]);
    assert.deepEqual(
      ((await tetCtl(["env-profiles-list"], inWork)).result as { applied: boolean }[]).map(({ applied }) => applied),
      [false, false, false],
    );
    assert.deepEqual((await tetCtl(["env-remove", "GITLAB_TOKEN", "--profile", "Standard", "--confirm"], inWork)).result, {
      removed: "GITLAB_TOKEN",
    });
  });

  it("adds, changes and removes environment profiles", async () => {
    /** The profiles the last change left, as `name`, `*` for the default, and the color. */
    const left = (): string[] =>
      calls.envChanges.at(-1)!.map(({ name, isDefault, color }) => `${name}${isDefault ? "*" : ""}${color ? ` ${color}` : ""}`);
    assert.deepEqual((await tetCtl(["env-profiles-add", " Private ", "--color", "blue"])).result, { added: "Private" });
    assert.deepEqual(left(), ["Standard*", "Work red", "Idle", "Private blue"]);
    assert.deepEqual((await tetCtl(["env-profiles-update", "work", "--name", "Office"])).result, { updated: "Office" });
    assert.deepEqual(left(), ["Standard*", "Office red", "Idle"]);
    assert.deepEqual((await tetCtl(["env-profiles-update", "Work", "--color", "none", "--default"])).result, { updated: "Work" });
    assert.deepEqual(left(), ["Standard", "Work*", "Idle"]);
    assertUsage(await tetCtl(["env-profiles-remove", "Idle"]), /deletes its variables for good. Ask the user, then pass --confirm/);
    assert.deepEqual((await tetCtl(["env-profiles-remove", "Idle", "--confirm"])).result, { removed: "Idle" });
    assert.deepEqual(left(), ["Standard*", "Work red"]);

    calls.envChanges.length = 0;
    assertUsage(await tetCtl(["env-profiles-remove", "Standard", "--confirm"]), /default profile cannot be removed/);
    assertUsage(await tetCtl(["env-profiles-remove", "Work", "--confirm"]), /two uses it/);
    assertUsage(await tetCtl(["env-profiles-update", "Work"]), /nothing to change: pass --name, --color or --default/);
    assertUsage(await tetCtl(["env-profiles-update", "Work", "--color", "pink"]), /unknown color: pink/);
    assertUsage(await tetCtl(["env-profiles-update", "Private", "--default"]), /unknown environment profile/);
    assertUsage(await tetCtl(["env-profiles-add", "Refused"]), /two profiles named Refused/);
    assert.deepEqual(calls.envChanges, []);
  });

  it("copies a variable from another environment profile only once confirmed, over none that is there", async () => {
    const copy = ["env-copy", "STRIPE_KEY", "--from", "work"];
    assertUsage(await tetCtl(copy), /hands its value to every project in Standard. Ask the user, then pass --confirm/);
    assert.deepEqual((await tetCtl([...copy, "--confirm"])).result, {
      copied: "STRIPE_KEY",
      restartRequired: true,
      appRestartRequired: false,
    });
    await tetCtl([...copy, "--as", "STRIPE_LIVE", "--profile", "Idle", "--confirm"]);
    const variables = calls.envChanges.map((profiles) => profiles.map((profile) => profile.variables));
    const kept = { name: "GITLAB_TOKEN", from: "GITLAB_TOKEN" };
    const works = [{ name: "STRIPE_KEY", from: "STRIPE_KEY" }];
    assert.deepEqual(variables, [
      [[kept, { name: "STRIPE_KEY", from: "STRIPE_KEY", fromProfile: "work" }], works, []],
      [[kept], works, [{ name: "STRIPE_LIVE", from: "STRIPE_KEY", fromProfile: "work" }]],
    ]);

    calls.envChanges.length = 0;
    assertUsage(await tetCtl([...copy, "--as", "GITLAB_TOKEN", "--confirm"]), /GITLAB_TOKEN is in the profile Standard already/);
    assertUsage(await tetCtl([...copy, "--as", "PATH", "--confirm"]), /TET's own to set/);
    assertUsage(await tetCtl(["env-copy", "GITLAB_TOKEN", "--from", "Work", "--confirm"]), /no environment variable named GITLAB_TOKEN/);
    assertUsage(await tetCtl(["env-copy", "STRIPE_KEY", "--confirm"]), /pass --from <profile>/);
    assert.deepEqual(calls.envChanges, []);
  });

  it("comments on a change request, and never for everyone what was asked to be internal", async () => {
    assertUsage(await tetCtl(["change-requests-comment", "7", "Members only", "--internal"]), /no internal comments/);
    assert.deepEqual(calls.issueCalls, []);
    assert.deepEqual((await tetCtl(["change-requests-comment", "7", "A comment"])).result, { commented: 7, internal: false });
    assert.deepEqual(calls.issueCalls, ["change-request-comment:7:A comment"]);
  });

  it("opens a change request as the dialog starts, but for what is named", async () => {
    const options = { draft: false, autoMerge: false, squash: false, approve: false, deleteSourceBranch: false };
    const from = `main-of-${PROJECT.id}`;
    assert.deepEqual((await tetCtl(["change-requests-create", " A title ", "The text"])).result, {
      created: 42,
      url: "https://gitlab.example.com/42",
      from,
      into: "main",
      ...LAST_PICKED,
      ...options,
    });
    assert.deepEqual(calls.changeRequestsCreated, [
      { from, into: "main", title: "A title", description: "The text", ...LAST_PICKED, ...options },
    ]);

    settings.git = { ...settings.git, draftChangeRequest: true, deleteSourceBranchChangeRequest: true, autoMergeChangeRequest: true };
    const named = ["--from", "feature", "--into", "next", "--assignee", "", "--reviewer", "nobody", "--approve", "on"];
    assert.deepEqual((await tetCtl(["change-requests-create", "T", ...named])).result, {
      created: 42,
      url: "https://gitlab.example.com/42",
      from: "feature",
      into: "next",
      reviewer: "nobody",
      ...options,
      draft: true,
      approve: true,
      deleteSourceBranch: true,
      reviewError: "unknown user",
    });

    calls.changeRequestsCreated.length = 0;
    const ready = ["change-requests-create", "T", "--draft", "off"];
    assertUsage(await tetCtl(ready), /not taken back \(--auto-merge off leaves that out\)\. Ask the user, then pass --confirm/);
    assert.deepEqual(calls.changeRequestsCreated, []);
    await tetCtl([...ready, "--squash", "on", "--confirm"]);
    await tetCtl([...ready, "--squash", "on", "--auto-merge", "off"]);
    assert.deepEqual(
      calls.changeRequestsCreated.map(({ autoMerge, squash }) => [autoMerge, squash]),
      [
        [true, true],
        [false, false],
      ],
    );
  });

  it("opens no change request where the branch has none to open, or the host refuses", async () => {
    const create = ["change-requests-create", "T"];
    assertUsage(await tetCtl([...create, "--from", "gone"]), /no local branch gone/);
    assertUsage(await tetCtl([...create, "--draft", "yes"]), /unknown value: yes \(one of on, off\)/);
    assert.equal((await tetCtl(["change-requests-create"])).status, EXIT_CODES.usage, "no title");
    openChangeRequest = 7;
    assertUsage(await tetCtl(create), /Merge request !7 is open already/);
    openChangeRequest = undefined;
    pushRefused = { error: "fatal: Authentication failed", loginUrl: "https://gitlab.example.com/g/r" };
    assertUsage(await tetCtl(create), /Authentication failed; the push of main-of-p1 wants a login/);
    pushRefused = { error: "fatal: rejected" };
    assertUsage(await tetCtl(create), /fatal: rejected$/m);
    pushRefused = undefined;
    changeRequestTarget = {
      kind: { noun: "pull request", prefix: "#", checks: "checks", selfApproval: false, deletesSourceBranch: false },
      into: "main",
      branches: ["main"],
    };
    assertUsage(await tetCtl([...create, "--approve", "on"]), /--approve: the host has none for a pull request/);
    assertUsage(await tetCtl([...create, "--delete-source-branch", "on"]), /--delete-source-branch: the host has none/);
    assert.deepEqual(calls.changeRequestsCreated, []);
  });

  it("takes the environment dialog down once the asking CLI is gone", async () => {
    dialogAnswer = DIALOG_STAYS_OPEN;
    const req = send(JSON.stringify({ token: TOKEN, verb: "env-request", args: { names: ["GITHUB_TOKEN"] }, caller: {} }));
    await eventually("the dialog asked", () => calls.envAsks.length === 1, 5000);
    req.destroy();
    await eventually("the dialog withdrawn", () => calls.envWithdrawn.length === 1, 5000);
  });

  it("answers one JSON value where the event has nothing to say, and shows its notification", async () => {
    const run = await tetCtl(["hook", "stop"], {}, "{}");
    assert.equal(run.status, EXIT_CODES.ok);
    assert.equal(run.stdout, "{}", "Codex reads its Stop hook's stdout as JSON");
    assert.deepEqual(
      calls.desktopNotifications,
      [["Finished [Claude]", "Finished in one", { ref: { projectId: PROJECT.id }, tabId: OWN_TAB }]],
      "about the tab that reported, which a click on it brings to the front",
    );
  });

  it("reports for the caller's own project, whatever --project names", async () => {
    const caller = { projectId: PROJECT.id, tabId: OWN_TAB };
    const token = tabControlToken(TOKEN, { projectId: PROJECT.id }, OWN_TAB, HOST_SIDE);
    const body = await post(JSON.stringify({ token, verb: "hook", args: { event: "stop", payload: "{}", project: OTHER.id }, caller }));
    assert.equal((JSON.parse(body) as { ok: boolean }).ok, true);
    assert.deepEqual(
      calls.desktopNotifications,
      [["Finished [Claude]", "Finished in one", { ref: { projectId: PROJECT.id }, tabId: OWN_TAB }]],
      "a tab speaks for itself, never for a tab of another project",
    );
  });

  // A prompt-submit answer is added to the prompt, so a gone tab adds nothing — not even `{}`.
  it("says nothing at all into a prompt it has nothing for", async () => {
    const run = await tetCtl(["hook", "prompt-submit"], { [CONTROL_ENV.tabId]: "tab-gone" });
    assert.equal(run.status, EXIT_CODES.ok);
    assert.equal(run.stdout, "");
    assert.deepEqual(calls.hooks, [["tab-gone", "prompt-submit", ""]]);
  });

  it("carries a payload far bigger than any answer a person would read", async () => {
    // A Stop payload holds the whole last assistant message, however long.
    const payload = JSON.stringify({ session_id: "abc", last_assistant_message: "ü".repeat(200_000) });
    const run = await tetCtl(["hook", "stop"], {}, payload);
    assert.equal(run.status, EXIT_CODES.ok);
    assert.deepEqual(calls.hooks, [[OWN_TAB, "stop", payload]], "whole and unmangled");
  });

  // A non-zero exit or a stray stdout line would land in the turn the hook reports.
  it("says nothing and fails nothing when the event, the tab or TET itself is not there", async () => {
    for (const [what, run] of [
      ["an unknown event", await tetCtl(["hook", "wat"])],
      ["no tab of its own", await tetCtl(["hook", "stop"], { [CONTROL_ENV.tabId]: undefined })],
      ["no TET at all", await tetCtl(["hook", "stop"], { [CONTROL_ENV.port]: undefined })],
    ] as const) {
      assert.equal(run.status, EXIT_CODES.ok, what);
      assert.equal(run.stdout, "", what);
      assert.equal(run.stderr, "", what);
    }
    assert.deepEqual(calls.hooks, [], "none of them reached a tab");
  });

  // The agent's turn waits on its hook, so a stalled TET must not hold it up for good.
  it("gives up on a TET that accepts a hook and never answers", async () => {
    const stalled = http.createServer(() => undefined);
    await new Promise<void>((resolve) => stalled.listen(0, "127.0.0.1", () => resolve()));
    try {
      const started = Date.now();
      const run = await tetCtl(["hook", "stop"], { [CONTROL_ENV.port]: String((stalled.address() as { port: number }).port) });
      assert.equal(run.status, EXIT_CODES.ok);
      assert.equal(run.stdout, "");
      assert.equal(run.stderr, "");
      assert.ok(Date.now() - started < 20_000, "ended by its own deadline");
    } finally {
      stalled.closeAllConnections();
      await new Promise((resolve) => stalled.close(resolve));
    }
  });
});

describe("the tet-ctl launcher", () => {
  /** Runs `command` with a new launcher's folder first on PATH; answers its exit and stdout. */
  function withLauncher(
    command: string,
    args: string[],
    shell: boolean,
    env: Record<string, string | undefined> = {},
  ): Promise<{ status: number | null; stdout: string }> {
    // Here `process.execPath` is node, which ignores ELECTRON_RUN_AS_NODE; the app writes electron.
    const bin = writeLaunchers(tempDir("tet-launcher-"), CLI);
    return new Promise((resolve) => {
      const child = spawn(command, args, {
        env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`, Path: undefined, ...env },
        shell,
      });
      let stdout = "";
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
      child.on("close", (status) => resolve({ status, stdout }));
    });
  }

  it("is found on PATH and runs the CLI", async () => {
    // cmd.exe resolves a .cmd on PATH and takes the line whole; a POSIX script needs no shell.
    const viaCmd = PLATFORM.cmdLauncher;
    const run = await withLauncher(viaCmd ? "tet-ctl help" : "tet-ctl", viaCmd ? [] : ["help"], viaCmd);
    assert.equal(run.status, 0);
    assert.match(run.stdout, /tet-ctl — control the TET app/);
  });

  it("leaves nothing set in the cmd.exe that ran it", { skip: !PLATFORM.cmdLauncher }, async () => {
    // One cmd.exe session: the launcher, then a look at the variable.
    const run = await withLauncher(`call tet-ctl help >nul & set ELECTRON_RUN_AS_NODE`, [], true, { ELECTRON_RUN_AS_NODE: undefined });
    assert.doesNotMatch(run.stdout, /ELECTRON_RUN_AS_NODE=1/);
  });
});
