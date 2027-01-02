import * as path from "node:path";
import { app, BrowserWindow, Menu } from "electron";
import { AGENTS, homesOf, listAskModels, listInstalledAgents, withAgentHomes } from "./agents";
import { agentEnv, agentHomes } from "./agents/homes";
import { AccountStore } from "./providers/accounts";
import { Contacts } from "./contacts/contacts";
import { MailAccountStore } from "./contacts/mail-accounts";
import { RepositoryCache } from "./providers/repository-cache";
import { GitLoginStore } from "./git/git-logins";
import { CONTROL_ENV } from "../shared/ctl";
import { RELEASES_URL } from "../shared/release";
import { overridesMachineNote } from "../shared/types/environment";
import type { ProjectRef } from "../shared/types/project";
import { contactFileName } from "../shared/types/contacts";
import { trackedFileName } from "../shared/types/providers";
import type { TabDescriptor, TabRef, TerminalStatus } from "../shared/types/terminals";
import { deferStartToUpdater, installPendingUpdate, startAutoUpdate } from "./update/auto-update";
import { readCommands } from "./store/tet-json";
import { issueOps, type TrackedDeps } from "./issues";
import { linkedSessions, sendTrackedToAgent, trackedOps } from "./tracked";
import { contactOps, sendContactToAgent, type ContactDeps } from "./contact-sessions";
import { prepareControl } from "./ctl/ctl-channel";
import { ControlRecords } from "./ctl/ctl-records";
import { startControlServer } from "./ctl/ctl-server";
import { EnvRequests } from "./ctl/env-requests";
import { EnvStore } from "./store/environment";
import { startGitProcess, stopGitProcess } from "./git/git-client";
import { stopExplorerProcess } from "./git/explorer-client";
import { registerIpc } from "./ipc";
import { sweepDropFiles } from "./store/drops";
import { resolveProjectRef } from "./store/runtime-ref";
import { projectRefPath } from "./store/project-dirs";
import {
  addProject,
  addWorktree,
  deleteWorktree,
  openStoredProjects,
  projectFileChanged,
  projectVariables,
  removeMissingProject,
  removeProject,
  resolveStoredIds,
  setProjectEnvProfile,
  syncWorktrees,
  type ProjectDeps,
} from "./projects";
import { ProjectStore } from "./store/project-store";
import { sbxOperations } from "./sbx/sbx-operations";
import { SbxAccountStore } from "./sbx/sbx-accounts";
import type { SandboxChannel } from "./sbx/sbx-status";
import { SbxLocalStore } from "./sbx/sbx-local";
import { anyAgentInstalled, checkRequirements } from "./requirements";
import { contactsDir, prepareDataRoot, resolveDataRoot } from "./store/data-root";
import { augmentAgentPath } from "./agents/agent-path";
import type { TerminalEnv } from "./terminals/pty";
import { accountEnv, sandboxAccountEnv } from "./terminals/account-env";
import { ensureAskpass } from "./git/askpass";
import { hostAccount, trackerAccount, type TabAccount } from "./providers/tracker";
import {
  changeRequestPeople,
  changeRequestTarget,
  createChangeRequest,
  findChangeRequest,
  type ChangeRequestDeps,
} from "./change-requests/create";
import { ChangeRequestWatch } from "./change-requests/watch";
import { changeRequestOps } from "./change-requests/tracker";
import { dropOuterKept } from "./store/env-names";
import { installUncaughtHandler } from "./uncaught";
import { AppWindow } from "./window";
import type { ControlChannel } from "./util/control-channel";
import { logError } from "./util/error-log";
import { settledWithin, yieldToLoop } from "./util/async";
import { KeepAwake } from "./util/keep-awake";
import { awaitedNotificationTab, showDesktopNotification, startNotifications } from "./util/notifications";
import { RepositoryManager } from "./git/repository";
import { SessionManagerRegistry } from "./terminals/session-registry";
import { settingsAccessOf } from "./settings-access";
import { SettingsStore } from "./store/settings";
import { currentTheme } from "./store/theme";
import { PLATFORM } from "./util/host-platform";

dropOuterKept();

/**
 * A separate profile for tests driving the real app via tet-ctl (test/helpers/): own projects,
 * settings and control port, and, the lock being per profile, a second TET beside the working one.
 * Both Chromium's profile and TET's data folder (data-root.ts), set before either is asked for.
 * Only then is the control token taken from the environment.
 */
const USER_DATA_ARG = "--user-data-dir=";
const userDataArg = process.argv.find((arg) => arg.startsWith(USER_DATA_ARG))?.slice(USER_DATA_ARG.length);
if (userDataArg) {
  app.setPath("userData", path.resolve(userDataArg));
}
/** For tests run locally (test/helpers/): the window is drawn but never shown. */
const HIDE_WINDOW = process.argv.includes("--hide-window");
/** TET's own data; `userData` is left to Chromium's profile. */
const dataRoot = resolveDataRoot(userDataArg);
try {
  prepareDataRoot(dataRoot);
} catch (error) {
  logError("could not create the data folder", error);
}

/**
 * Who Windows says a notification is from: name and icon come from the Start menu entry carrying
 * this id, never from the notification. Electron writes that entry on the first notification, named
 * after the executable's ProductName, with the id and the activator CLSID. Installed, the executable
 * is `TET.exe` (electron-builder.yml), so the entry is install.ps1's `TET.lnk` rewritten in place; a
 * development run's electron.exe reads "Electron".
 *
 * Windows remembers what it decided about an id, so `npm start` gets its own, else one dev
 * notification leaves the installed TET reading "Electron". The CLSID is fixed, not Electron's
 * per-run random one, so a notification clicked after TET quit starts the COM server the entry
 * names. Both are set before the workspace: a hook can report a turn once the first terminal is up.
 * The id is electron-builder.yml's `appId`, which Windows' existing decisions about it are keyed on.
 */
const APP_USER_MODEL_ID = "com.samilkale.tet";
const TOAST_ACTIVATOR_CLSID = "{8DA9BB54-C0A5-4BEC-AF76-BE3568344852}";
const installed = app.isPackaged;
if (PLATFORM.windowsNotifications) {
  app.setAppUserModelId(installed ? APP_USER_MODEL_ID : `${APP_USER_MODEL_ID}.dev`);
  if (installed) {
    app.setToastActivatorCLSID(TOAST_ACTIVATOR_CLSID);
  }
}

// Every visible terminal plus the warm hidden ones (webgl-pool.ts) holds a WebGL context. Past its
// default cap per renderer Blink silently evicts the oldest to the DOM renderer; this leaves room,
// while a leak still shows.
app.commandLine.appendSwitch("max-active-webgl-contexts", "128");

/**
 * GitHub's releases; the install test (test/e2e/install.test.ts) serves its own, read from the
 * environment only with a profile of its own, like the control token.
 */
const releasesUrl = (userDataArg && process.env.TET_RELEASES_URL) || RELEASES_URL;

const appWindow: AppWindow = new AppWindow({
  hidden: HIDE_WINDOW,
  hasTab: (ref, tabId): boolean => tabManagers.get(ref)?.hasTab(tabId) === true,
  setOutputPaused: (ref, tabId, paused): void => tabManagers.get(ref)?.setOutputPaused(tabId, paused),
  // The environment dialog went with the page.
  onPageLoad: (): void => envRequests.drop(),
});
const { send, notice } = appWindow;

// Before anything that could throw asynchronously, so an uncaught exception becomes a notice rather
// than Electron's modal dialog freezing every terminal (uncaught.ts).
installUncaughtHandler(path.join(dataRoot, "errors.log"), notice);

const store = new ProjectStore(dataRoot);
const settings = new SettingsStore(dataRoot);
const accounts = new AccountStore(dataRoot);
const repositoryCache = new RepositoryCache(dataRoot);
const logins = new GitLoginStore(dataRoot);
const environment: EnvStore = new EnvStore(
  dataRoot,
  () => settings.get().environment.encryptValues,
  (profileId) => store.inEnvProfile(profileId),
  () => send("env:changed", environment.profiles()),
);
const sbxLocal = new SbxLocalStore(dataRoot);
const sbxAccounts = new SbxAccountStore(dataRoot);
const contacts = new Contacts(contactsDir(dataRoot), new MailAccountStore(dataRoot), () => settings.get().contacts.newSenderDays, {
  changed: (change) => send("contacts:changed", change),
  whatsappStatus: (status) => send("whatsapp:status-changed", status),
  mailStatus: (status) => send("mail:status-changed", status),
  notice,
});
// Held until the window listens (send).
const overriding = new Set(
  environment
    .profiles()
    .flatMap((profile) => profile.variables)
    .filter((variable) => variable.overridesMachine)
    .map((variable) => variable.name),
);
if (overriding.size > 0) {
  notice("info", overridesMachineNote([...overriding]));
}
// Asked only once App listens (AppWindow.listening), which is also when the dialog can show.
const envRequests = new EnvRequests(
  environment,
  (request) => {
    if (!appWindow.listening()) {
      return false;
    }
    send("env:request", request);
    // Out of sight, told as a question is: the agent's shell gives up waiting at some point, and the
    // dialog with it.
    if (appWindow.inBackground() && settings.get().notifications.waiting) {
      const tab = request.ref && request.tabId ? findTab(request.ref, request.tabId) : undefined;
      const agent = AGENTS.find((entry) => entry.id === tab?.agentId)?.displayName ?? "An agent";
      showDesktopNotification(
        `${agent}: Environment variables needed`,
        `Asks for ${request.variables.map((variable) => variable.name).join(", ")} — answer it in TET`,
        tab && request.ref && { ref: request.ref, tabId: tab.tabId },
      );
    }
    return true;
  },
  (id) => send("env:withdrawn", id),
);
const records = new ControlRecords();
const repositories = new RepositoryManager(dataRoot, logins, {
  onState: (ref, state) => {
    send("repository:state-changed", { ref, state });
    // Every repository's and worktree's state lists the project's worktrees; a worktree's own is
    // the first to see a branch switched in it, as the repository's watcher skips a worktree's
    // events.
    syncWorktrees(projectDeps, ref.projectId, state);
  },
  onNotice: notice,
  onCommandsChanged: (projectId) => void projectFileChanged(projectDeps, projectId),
  onFilesChanged: (ref) => send("repository:files-changed", { ref }),
  onFileChanged: (ref, filePath) => send("repository:file-changed", { ref, path: filePath }),
  onMissing: (projectId) => {
    void removeMissingProject(projectDeps, projectId).catch((error: unknown) => logError("could not remove a missing project", error));
  },
});
const terminalEnv: TerminalEnv = {
  control: () => controlChannel,
  stored: keptVariables,
  account: async (projectId) => {
    const account = await projectAccount(projectId);
    return account ? accountEnv(account, await ensureAskpass(logins.askpassDir), await variablesOf(projectId)) : {};
  },
  sandboxAccount: async (host) => {
    const account = await readAccount(() => hostAccount(accounts, host));
    return account ? sandboxAccountEnv(account) : {};
  },
};

/** projectVariables on this run's stores. */
const variablesOf = (projectId?: string): Promise<Record<string, string>> => projectVariables({ store, environment }, projectId);

/** The variables kept in TET as the project's tabs take them (TerminalEnv.stored). */
async function keptVariables(projectId?: string): Promise<Record<string, string>> {
  const values = await variablesOf(projectId);
  return withAgentHomes(projectId === undefined ? homesOf(values) : agentHomes(projectId), values);
}

/** IpcDeps.agentEnv. */
const projectAgentEnv = async (projectId?: string): Promise<NodeJS.ProcessEnv> => agentEnv(await keptVariables(projectId));

/** An account a tab acts as; a tab starts without one it cannot read. */
async function readAccount(read: () => Promise<TabAccount | undefined>): Promise<TabAccount | undefined> {
  try {
    return await read();
  } catch (error) {
    logError("could not read a tab's account", error);
    return undefined;
  }
}

/** The account a host tab of the project acts as (trackerAccount). */
const projectAccount = (projectId: string): Promise<TabAccount | undefined> =>
  readAccount(async () => {
    const repository = repositories.get({ projectId });
    return repository && trackerAccount(accounts, repository);
  });

/** IpcDeps.projectAccountHost. */
const projectAccountHost = async (projectId: string): Promise<string | undefined> => (await projectAccount(projectId))?.host;
const keepAwake = new KeepAwake(() => settings.get().general.keepAwake);
const tabManagers = new SessionManagerRegistry(dataRoot, settings, sbxLocal, terminalEnv, {
  onTabs: (ref, tabs) => {
    send("tabs:changed", { ref, tabs });
    awaitedNotificationTab(ref);
  },
  onArchived: (ref, tabs) => send("archive:changed", { ref, tabs }),
  onOutput: (ref, tabId, data) => {
    appWindow.queueOutput(ref, tabId, data);
  },
  onStatus: (ref, tabId, status: TerminalStatus) => {
    // Output batched before the change goes first, so a status never overtakes it: the mouse reset
    // in use-ref-feeds.ts would otherwise run before the dying process's last bytes arrive.
    appWindow.flushOutput();
    send("tabs:status", { ref, tabId, status });
  },
  onStartupProgress: (ref, show) => send("tabs:startup-progress", { ref, show }),
  onLinkedSessions: (projectId) => send("tracked:sessions-changed", projectId),
  onWorking: (working) => keepAwake.setWorking(working),
  onNotification: (ref, tabId, { title, message, mark, agentId }) => showDesktopNotification(title, message, { ref, tabId }, mark, agentId),
  onNotice: notice,
});

/** How long the others wait for the one opened first, and every tab listing for the window: past it
 *  that one hangs (a network drive), or the page never drew, and must not hold them. */
const HEAD_START_MS = 3000;

/** ProjectDeps.openProjectRef. The sessions are listed once the window shows: their reading blocks this
 *  process, which the page waits on for its first lists. */
function openProjectRef(ref: ProjectRef, first?: ProjectRef): void {
  const resolved = resolveProjectRef(dataRoot, store, ref);
  const headStart = (reading: Promise<void> | undefined): Promise<unknown> | undefined => reading && settledWithin(reading, HEAD_START_MS);
  repositories.open(resolved, headStart(first && repositories.get(first)?.started()));
  tabManagers.open(resolved, headStart((first && tabManagers.get(first)?.listed()) ?? appWindow.drawn));
}

/** Shared by the window (ipc/) and the control channel. */
const projectDeps: ProjectDeps = {
  store,
  repositories,
  tabManagers,
  records,
  sbxLocal,
  contacts,
  environment,
  openProjectRef,
  dataRoot,
  projectsChanged: (change) => send("projects:changed", { projects: store.list(), ...change }),
  commandsChanged: (projectId, commands) => send("commands:changed", { projectId, commands }),
  notice,
};

const settingsAccess = settingsAccessOf({ settings, window: appWindow, tabManagers, repositories, keepAwake, mail: contacts.mail });

const trackedDeps: TrackedDeps = { accounts, dataRoot, repositories, settings: settingsAccess, store, tabManagers };
const contactDeps: ContactDeps = { settings: settingsAccess, store, tabManagers, contacts };
const changeRequestDeps: ChangeRequestDeps = { accounts, agentEnv: projectAgentEnv, repositories, settings: settingsAccess, store };
/** One of each for both transports (ipc/ and the control channel). */
const issues = issueOps(trackedDeps);
const changeRequests = changeRequestOps(trackedDeps);
const tracked = trackedOps(trackedDeps);
const changeRequestWatch = new ChangeRequestWatch(trackedDeps, (found) => send("app:notice", found), appWindow);

let workspaceOpened: Promise<void> | undefined;

/**
 * Opens the stored projects once the requirements check passes (openStoredProjects). Idempotent:
 * the check reruns. First each project's id as its repository says (resolveStoredIds).
 */
function openWorkspace(activeRefKey: string | null): Promise<void> {
  workspaceOpened ??= (async () => {
    await controlPrepared;
    await resolveStoredIds(projectDeps);
    await openStoredProjects(projectDeps, activeRefKey);
    void startControl();
  })().catch((error: unknown) => {
    // Not kept: the check's next pass runs it again.
    workspaceOpened = undefined;
    throw error;
  });
  return workspaceOpened;
}

const sandboxChannel = (): SandboxChannel => ({ control: controlChannel, dataRoot });

/** Set before any terminal can spawn (`controlPrepared`). */
let controlChannel: ControlChannel | undefined;
/** Settles once `controlChannel` is set, or could not be; the projects open after it. */
let controlPrepared: Promise<void> | undefined;
let controlServer: { close: () => Promise<void> } | undefined;

function findTab(ref: ProjectRef, tabId: string): TabDescriptor | undefined {
  return tabManagers
    .get(ref)
    ?.snapshot()
    .find((tab) => tab.tabId === tabId);
}

/**
 * Brings a notification's tab to the front, found by tab id or by session id, the tab id of a restored
 * tab (TabDescriptor). Returns whether it was found.
 */
function showNotificationTarget(target: TabRef & { sessionId?: string }): boolean {
  const tab = findTab(target.ref, target.tabId) ?? (target.sessionId !== undefined ? findTab(target.ref, target.sessionId) : undefined);
  if (tab) {
    send("tabs:show", { ref: target.ref, tabId: tab.tabId });
  }
  return tab !== undefined;
}

startNotifications({
  installed,
  revealWindow: appWindow.reveal,
  attractAttention: appWindow.attractAttention,
  showTab: showNotificationTarget,
  sessionIdOf: (target) => findTab(target.ref, target.tabId)?.sessionId,
  recordNotice: (notice) => send("app:notice", notice),
});

/**
 * Started with the workspace, so an answering port means every project is open. tet-ctl waits a
 * moment for the port.
 */
async function startControl(): Promise<void> {
  if (!controlChannel) {
    return;
  }
  try {
    controlServer = await startControlServer(
      {
        version: app.getVersion(),
        pid: process.pid,
        store,
        settings: settingsAccess,
        tabManagers,
        repositories,
        listAgents: listInstalledAgents,
        agents: AGENTS,
        askModels: async (agent, cwd, projectId) => listAskModels(agent, cwd, await projectAgentEnv(projectId)),
        addProject: (directory) => addProject(projectDeps, directory),
        removeProject: (projectId) => removeProject(projectDeps, projectId),
        setProjectEnvProfile: (projectId, profileId) => setProjectEnvProfile(projectDeps, projectId, profileId),
        addWorktree: (projectId, branch) => addWorktree(projectDeps, projectId, branch),
        deleteWorktree: (worktree, force) => deleteWorktree(projectDeps, worktree, { force, onRemote: false }),
        readCommands,
        issues,
        changeRequests,
        changeRequestTarget: (ref, from) => changeRequestTarget(changeRequestDeps, ref, from),
        findChangeRequest: (ref, from) => findChangeRequest(changeRequestDeps, ref, from),
        changeRequestPeople: (ref, from) => changeRequestPeople(changeRequestDeps, ref, from),
        createChangeRequest: (ref, input) => createChangeRequest(changeRequestDeps, ref, input),
        tracked,
        openTracked: (ref, opened, keep, background) =>
          send("editor:open", { ref, path: trackedFileName(opened), keep, background, tracked: opened }),
        sendTrackedToAgent: (ref, opened, agentId, sandboxOnly) =>
          sendTrackedToAgent(trackedDeps, tracked, ref, opened, agentId, sandboxOnly),
        linkedSession: (projectId, { kind, number }) => linkedSessions(trackedDeps, projectId, kind)[number],
        contacts: contactOps(contactDeps),
        openContact: (ref, contactId, keep, background) =>
          send("editor:open", { ref, path: contactFileName(contactId), keep, background, contact: contactId }),
        sendContactToAgent: (ref, contactId, messageId, agentId, sandboxOnly) =>
          sendContactToAgent(contactDeps, ref, contactId, messageId, agentId, sandboxOnly),
        shutdown,
        records,
        projectRefPath: (ref) => {
          const project = store.get(ref.projectId);
          return project && projectRefPath(dataRoot, project, ref);
        },
        openEditor: (ref, filePath, keep, background) => send("editor:open", { ref, path: filePath, keep, background }),
        editorContent: appWindow.editorContent,
        terminalText: appWindow.terminalText,
        showTab: (ref, tabId) => send("tabs:show", { ref, tabId }),
        showDesktopNotification,
        notice,
        environment,
        envRequests,
        sbx: sbxOperations({ sbxLocal, sbxAccounts, notice, anyAgentInstalled, channel: sandboxChannel, projectAccountHost }),
      },
      controlChannel.token,
      controlChannel.port,
    );
  } catch (error) {
    // tet-ctl then reports nothing to reach.
    logError("control channel not started", error);
  }
}

function createWindow(): void {
  appWindow.create(currentTheme(settings), settings.get().general.backgroundGradient);
}

/**
 * One instance: projects and accounts are rewritten whole from memory (a second instance would
 * drop the first's additions), agent sessions share directories, and `Repository.runAction`
 * serializes git only within a process. Asked before anything opens, but after a running updater: a
 * TET still quitting for it holds the lock, and would refuse a start the updater can make.
 */
if (deferStartToUpdater(installed, dataRoot)) {
  logError(`start: ${app.getVersion()}, pid ${process.pid}, an update is being installed, quitting`);
  app.quit();
} else if (!app.requestSingleInstanceLock()) {
  // Logged: even a refused start runs from its install folder until it quits.
  logError(`start: ${app.getVersion()}, pid ${process.pid} from ${process.execPath}, another instance runs, quitting`);
  app.quit();
} else {
  app.on("second-instance", appWindow.reveal);

  // The GPU or a utility process dying leaves no other trace; the renderer's death is the window's
  // (window.ts).
  app.on("child-process-gone", (_event, details) => {
    if (details.reason !== "clean-exit") {
      const named = details.name ? ` ${details.name}` : "";
      const launch = details.systemErrorCode === undefined ? "" : `, system error ${details.systemErrorCode}`;
      logError(`${details.type} process${named} gone (${details.reason}, exit code ${details.exitCode}${launch})`);
    }
  });

  void app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    // Before anything reads PATH, add the agents' install dirs to the OS's bare GUI PATH. Awaited
    // only after the window: on macOS/Linux it asks the login shell.
    const pathReady = augmentAgentPath();
    // The checks overlap all that follows, and with them the git process's start; projects still wait
    // for startup:check.
    const initialRequirements = pathReady.then(checkRequirements);
    // The renderer receives the failure through startup:check.
    void initialRequirements.catch(() => undefined);
    registerIpc({
      store,
      settings: settingsAccess,
      accounts,
      repositoryCache,
      logins,
      sbxLocal,
      sbxAccounts,
      sandboxChannel,
      projectAccountHost,
      environment,
      agentEnv: projectAgentEnv,
      envRequests,
      repositories,
      tabManagers,
      records,
      projectDeps,
      trackedDeps,
      changeRequestDeps,
      issues,
      changeRequests,
      tracked,
      notice,
      noticeProgress: appWindow.noticeProgress,
      contacts,
      initialRequirements,
      openWorkspace,
      shutdown,
    });
    // The checks go ahead where PATH is ready at once, as the window blocks this process while it is made.
    await yieldToLoop();
    // Before the rest: its page loads in a process of its own meanwhile.
    createWindow();
    sweepDropFiles(dataRoot);
    store.storeEnvProfiles();
    void environment.applyEncryption();
    controlPrepared = prepareControl(dataRoot, __dirname, installed, (userDataArg && process.env[CONTROL_ENV.token]) || undefined).then(
      (channel) => {
        controlChannel = channel;
      },
      // The projects still open: tet-ctl then reports nothing to reach (startControl).
      (error: unknown) => logError("control channel not prepared", error),
    );
    // The git process inherits its environment at the fork, so it waits for PATH; started up front
    // while the renderer loads.
    await pathReady;
    startGitProcess();
    startAutoUpdate(installed, releasesUrl, dataRoot, notice, appWindow.noticeProgress);
    changeRequestWatch.start();
    contacts.start();

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      }
    });
  });
}

app.on("window-all-closed", () => {
  if (PLATFORM.quitsWithLastWindow) {
    app.quit();
  }
});

/**
 * Ending tabs is async (TerminalSession.stop) but electron exits once before-quit returns, so the
 * quit is held back and re-asked; `quitting` lets the re-ask through. Bounded so a pty that never
 * reports its exit cannot block the quit.
 */
const QUIT_TEARDOWN_TIMEOUT_MS = 5000;
/**
 * After `app.quit()` the exit is electron's: windows close, then `will-quit`, which on macOS can
 * stall. Everything of ours is written by then, so the process leaves on its own after this, and
 * logs it, since a forced exit is not the normal way out.
 */
const QUIT_EXIT_TIMEOUT_MS = 5000;

let quitting = false;

/**
 * The one way out, for quit and the control channel's restart: tabs first, then the rest.
 * `relaunch` starts the new instance after this one exits, so the single-instance lock is free; with
 * an update pending the updater does, once it is installed.
 */
function shutdown(relaunch: boolean): void {
  if (quitting) {
    return;
  }
  quitting = true;
  void Promise.race([tabManagers.disposeAll(), new Promise((resolve) => setTimeout(resolve, QUIT_TEARDOWN_TIMEOUT_MS))])
    .catch((error: unknown) => logError("quit: ending tabs failed", error))
    .finally(async () => {
      // Before the git process stops, so a command still running (a commit, a push) can end; one
      // taking longer dies with the process.
      await Promise.race([repositories.disposeAll(), new Promise((resolve) => setTimeout(resolve, QUIT_TEARDOWN_TIMEOUT_MS))]);
      // What the contacts process has yet to write goes first, bounded the same way.
      await Promise.race([contacts.stop(), new Promise((resolve) => setTimeout(resolve, QUIT_TEARDOWN_TIMEOUT_MS))]);
      stopGitProcess();
      stopExplorerProcess();
      await controlServer?.close();
      installPendingUpdate();
      if (relaunch && !deferStartToUpdater(installed, dataRoot)) {
        app.relaunch();
      }
      app.quit();
      setTimeout(() => {
        logError(`quit: still here after ${QUIT_EXIT_TIMEOUT_MS / 1000}s, exiting`);
        app.exit(0);
      }, QUIT_EXIT_TIMEOUT_MS).unref();
    });
}

app.on("before-quit", (event) => {
  if (quitting) {
    return;
  }
  event.preventDefault();
  shutdown(false);
});

/**
 * Keeps electron's own handling of these signals, a quit through before-quit. write-file-atomic
 * listens on them during each write, and libuv resets a signal to its default when its last
 * listener goes, after which SIGTERM would kill TET outright: no tabs ended, no update installed.
 * A listener of our own, added before electron installs its handler, prevents that; the quit here
 * is only its fallback.
 */
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
  process.on(signal, () => app.quit());
}
