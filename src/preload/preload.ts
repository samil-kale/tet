import { contextBridge, ipcRenderer, webUtils } from "electron";
import { WINDOW_ARGS, type TETApi, type Unsubscribe } from "../shared/api";
import type { EventChannels, InvokeChannels, SendChannels } from "../shared/ipc";
import { DEFAULT_THEME_IDS } from "../shared/themes";

// The window's side of `src/shared/ipc.ts`; main's is `src/main/ipc/channels.ts`.
function invoke<C extends keyof InvokeChannels>(channel: C, ...args: Parameters<InvokeChannels[C]>): ReturnType<InvokeChannels[C]> {
  return ipcRenderer.invoke(channel, ...args) as ReturnType<InvokeChannels[C]>;
}

function send<C extends keyof SendChannels>(channel: C, ...args: Parameters<SendChannels[C]>): void {
  ipcRenderer.send(channel, ...args);
}

function subscribe<C extends keyof EventChannels>(channel: C, listener: (payload: EventChannels[C]) => void): Unsubscribe {
  const handler = (_event: Electron.IpcRendererEvent, payload: EventChannels[C]): void => listener(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.off(channel, handler);
}

const initialTheme =
  process.argv.find((arg) => arg.startsWith(WINDOW_ARGS.theme))?.slice(WINDOW_ARGS.theme.length) || DEFAULT_THEME_IDS.dark;
const waylandSession = process.argv.includes(WINDOW_ARGS.wayland);
const initialBackgroundGradient = process.argv.includes(WINDOW_ARGS.backgroundGradient);

const api: TETApi = {
  startup: {
    check: (activeRefKey) => invoke("startup:check", activeRefKey),
    anyAgentInstalled: () => invoke("startup:any-agent-installed"),
    quit: () => send("startup:quit"),
  },
  app: {
    info: () => invoke("app:info"),
    reportNotice: (report) => send("app:notice-shown", report),
    restart: () => send("app:restart"),
    drawn: () => send("app:drawn"),
  },
  sbx: {
    status: (projectId: string) => invoke("sbx:status", projectId),
    signInInBrowser: () => invoke("sbx:sign-in-browser"),
    signedInUser: () => invoke("sbx:signed-in-user"),
    accounts: () => invoke("sbx:accounts"),
    signIn: (user, token, accountId) => invoke("sbx:sign-in", user, token, accountId),
    signOut: () => invoke("sbx:sign-out"),
    saveAccounts: (edits) => invoke("sbx:save-accounts", edits),
    initPolicy: () => invoke("sbx:init-policy"),
    cancelSetup: () => send("sbx:cancel-setup"),
    getSettings: (projectId) => invoke("sbx:get-settings", projectId),
    stored: (projectId) => invoke("sbx:stored", projectId),
    projectAccountHost: (projectId) => invoke("sbx:project-account-host", projectId),
    skillsSources: () => invoke("sbx:skills-sources"),
    mcpRegistered: () => invoke("sbx:mcp-registered"),
    mcpSignIn: (name) => invoke("sbx:mcp-sign-in", name),
    saveSettings: (projectId, request, local) => invoke("sbx:save-settings", projectId, request, local),
    problems: (projectId, settings, skills, values, status) => invoke("sbx:problems", projectId, settings, skills, values, status),
  },
  settings: {
    get: () => invoke("settings:get"),
    patch: (edits) => invoke("settings:patch", edits),
  },
  projects: {
    list: () => invoke("projects:list"),
    pickDirectory: (title, startPaths) => invoke("projects:pick-directory", title, startPaths),
    pickFile: (title, startPaths) => invoke("projects:pick-file", title, startPaths),
    directoryToRemember: (directory) => invoke("projects:directory-to-remember", directory),
    open: (directory) => invoke("projects:open", directory),
    clone: (url, directory, name, accountId, login) => invoke("projects:clone", url, directory, name, accountId, login),
    initialize: (directory) => invoke("projects:initialize", directory),
    remove: (projectId) => invoke("projects:remove", projectId),
    addWorktree: (projectId, branch) => invoke("projects:add-worktree", projectId, branch),
    deleteWorktree: (worktree, options) => invoke("projects:delete-worktree", worktree, options),
    reorder: (projectIds) => invoke("projects:reorder", projectIds),
    setEnvProfile: (projectId, profileId) => invoke("projects:set-env-profile", projectId, profileId),
    agentsMovedBy: (projectId, profileId) => invoke("projects:agents-moved-by", projectId, profileId),
    onChanged: (listener) => subscribe("projects:changed", listener),
  },
  providers: {
    accounts: () => invoke("providers:accounts"),
    addAccount: (provider, host, token) => invoke("providers:add-account", provider, host, token),
    removeAccount: (accountId) => invoke("providers:remove-account", accountId),
    setNamespace: (accountId, namespace) => invoke("providers:set-namespace", accountId, namespace),
    repositories: (accountId) => invoke("providers:repositories", accountId),
    cachedRepositories: (accountId) => invoke("providers:cached-repositories", accountId),
  },
  issues: {
    list: (projectId, filter, limit, after) => invoke("issues:list", projectId, filter, limit, after),
    latest: (projectId, filter) => invoke("issues:latest", projectId, filter),
    filterOptions: (projectId) => invoke("issues:filter-options", projectId),
    create: (projectId, title, body, confidential) => invoke("issues:create", projectId, title, body, confidential),
    delete: (projectId, number) => invoke("issues:delete", projectId, number),
    upload: (projectId, name, dataBase64) => invoke("issues:upload", projectId, name, dataBase64),
    saveUpload: (projectId, source) => invoke("issues:save-upload", projectId, source),
    setSource: (projectId, source) => invoke("issues:set-source", projectId, source),
  },
  changeRequests: {
    list: (projectId, filter, limit, after) => invoke("change-requests:list", projectId, filter, limit, after),
    latest: (projectId, filter) => invoke("change-requests:latest", projectId, filter),
    filterOptions: (projectId) => invoke("change-requests:filter-options", projectId),
    approve: (projectId, number) => invoke("change-requests:approve", projectId, number),
    merge: (projectId, number, whenChecksPass) => invoke("change-requests:merge", projectId, number, whenChecksPass),
  },
  tracked: {
    offered: (projectId) => invoke("tracked:offered", projectId),
    read: (projectId, tracked) => invoke("tracked:read", projectId, tracked),
    image: (projectId, kind, source) => invoke("tracked:image", projectId, kind, source),
    comment: (projectId, tracked, body, internal) => invoke("tracked:comment", projectId, tracked, body, internal),
    editComment: (projectId, kind, id, body) => invoke("tracked:edit-comment", projectId, kind, id, body),
    deleteComment: (projectId, kind, id) => invoke("tracked:delete-comment", projectId, kind, id),
    update: (projectId, tracked, change) => invoke("tracked:update", projectId, tracked, change),
    fieldOptions: (projectId, tracked, fieldId) => invoke("tracked:field-options", projectId, tracked, fieldId),
    setField: (projectId, tracked, fieldId, value) => invoke("tracked:set-field", projectId, tracked, fieldId, value),
    markSeen: (projectId, tracked, updatedAt, failed) => invoke("tracked:mark-seen", projectId, tracked, updatedAt, failed),
    markAllSeen: (projectId, kind) => invoke("tracked:mark-all-seen", projectId, kind),
    sendToAgent: (ref, tracked, agentId) => invoke("tracked:send-to-agent", ref, tracked, agentId),
    sessions: (projectId, kind) => invoke("tracked:sessions", projectId, kind),
    onSessionsChanged: (listener) => subscribe("tracked:sessions-changed", listener),
  },
  env: {
    list: () => invoke("env:list"),
    save: (profiles, encryptValues) => invoke("env:save", profiles, encryptValues),
    onChanged: (listener) => subscribe("env:changed", listener),
    answer: (id, answer) => invoke("env:answer", id, answer),
    onRequest: (listener) => subscribe("env:request", listener),
    onWithdrawn: (listener) => subscribe("env:withdrawn", listener),
  },
  repository: {
    state: (ref) => invoke("repository:state", ref),
    refresh: (ref) => invoke("repository:refresh", ref),
    checkout: (ref, target) => invoke("repository:checkout", ref, target),
    fetch: (ref, login) => invoke("repository:fetch", ref, login),
    pull: (ref, login) => invoke("repository:pull", ref, login),
    push: (ref, login) => invoke("repository:push", ref, login),
    setRemoteUrl: (ref, remote, url) => invoke("repository:set-remote-url", ref, remote, url),
    createBranch: (ref, name, startPoint) => invoke("repository:create-branch", ref, name, startPoint),
    renameBranch: (ref, from, to) => invoke("repository:rename-branch", ref, from, to),
    renameRemoteBranch: (ref, remote, name, previous, login) =>
      invoke("repository:rename-remote-branch", ref, remote, name, previous, login),
    deleteBranch: (ref, name, onRemote) => invoke("repository:delete-branch", ref, name, onRemote),
    deleteRemoteBranch: (ref, remote, name, login) => invoke("repository:delete-remote-branch", ref, remote, name, login),
    merge: (ref, target) => invoke("repository:merge", ref, target),
    rebase: (ref, target, confirmed) => invoke("repository:rebase", ref, target, confirmed),
    abort: (ref) => invoke("repository:abort", ref),
    createTag: (ref, name, target, message) => invoke("repository:create-tag", ref, name, target, message),
    pushTag: (ref, name, login) => invoke("repository:push-tag", ref, name, login),
    deleteTag: (ref, name, onRemote) => invoke("repository:delete-tag", ref, name, onRemote),
    deleteRemoteTag: (ref, name, login) => invoke("repository:delete-remote-tag", ref, name, login),
    checkoutTag: (ref, name) => invoke("repository:checkout-tag", ref, name),
    commitRefusal: (ref, paths) => invoke("repository:commit-refusal", ref, paths),
    commitAll: (ref, message) => invoke("repository:commit-all", ref, message),
    commitPaths: (ref, message, paths) => invoke("repository:commit-paths", ref, message, paths),
    suggestCommitMessage: (ref, paths) => invoke("repository:suggest-commit-message", ref, paths),
    cancelSuggestion: () => send("repository:cancel-suggestion"),
    changeRequestTarget: (ref, from) => invoke("repository:change-request-target", ref, from),
    findChangeRequest: (ref, from) => invoke("repository:find-change-request", ref, from),
    changeRequestPeople: (ref, from) => invoke("repository:change-request-people", ref, from),
    suggestChangeRequest: (ref, from, into) => invoke("repository:suggest-change-request", ref, from, into),
    createChangeRequest: (ref, input, login) => invoke("repository:create-change-request", ref, input, login),
    stashPush: (ref, message) => invoke("repository:stash-push", ref, message),
    stash: (ref, command, sha) => invoke("repository:stash", ref, command, sha),
    discard: (ref, paths, permanently) => invoke("repository:discard", ref, paths, permanently),
    ignore: (ref, filePath, scope) => invoke("repository:ignore", ref, filePath, scope),
    createFile: (ref, filePath) => invoke("repository:create-file", ref, filePath),
    createFolder: (ref, dirPath) => invoke("repository:create-folder", ref, dirPath),
    deletePath: (ref, filePath) => invoke("repository:delete-path", ref, filePath),
    renamePath: (ref, fromPath, toPath) => invoke("repository:rename-path", ref, fromPath, toPath),
    addFolder: (projectId, folderPath) => invoke("repository:add-folder", projectId, folderPath),
    removeFolder: (projectId, folderPath) => invoke("repository:remove-folder", projectId, folderPath),
    excludePath: (projectId, relativePath) => invoke("repository:exclude-path", projectId, relativePath),
    listExplorer: (ref) => invoke("repository:list-explorer", ref),
    searchFiles: (ref, query) => invoke("repository:search-files", ref, query),
    readFile: (ref, filePath) => invoke("repository:read-file", ref, filePath),
    log: (ref, limit, search, skip) => invoke("repository:log", ref, limit, search, skip),
    commitFiles: (ref, sha, parent) => invoke("repository:commit-files", ref, sha, parent),
    readCommitFile: (ref, sha, parent, filePath, origPath) => invoke("repository:read-commit-file", ref, sha, parent, filePath, origPath),
    writeFile: (ref, filePath, content, expectedMtimeMs) => invoke("repository:write-file", ref, filePath, content, expectedMtimeMs),
    onState: (listener) => subscribe("repository:state-changed", listener),
    onFilesChanged: (listener) => subscribe("repository:files-changed", listener),
    watchFiles: (ref, paths) => invoke("repository:watch-files", ref, paths),
    onFileChanged: (listener) => subscribe("repository:file-changed", listener),
    reportEditor: (ref, tabId, report) => send("editor:report", ref, tabId, report),
    reportActiveEditor: (ref, tabId) => send("editor:active", ref, tabId),
    onEditorContentRequest: (listener) => subscribe("editor:content-request", ({ ref, reply }) => send(reply, listener(ref))),
    onOpenEditor: (listener) => subscribe("editor:open", listener),
  },
  commands: {
    list: (projectId) => invoke("commands:list", projectId),
    save: (projectId, commands) => invoke("commands:save", projectId, commands),
    run: (ref, command) => invoke("commands:run", ref, command),
    onChanged: (listener) => subscribe("commands:changed", listener),
  },
  tabs: {
    list: (ref) => invoke("tabs:list", ref),
    create: (ref, agentId) => invoke("tabs:create", ref, agentId),
    restore: (ref, shellIds) => send("tabs:restore", ref, shellIds),
    close: (ref, tabIds) => invoke("tabs:close", ref, tabIds),
    archive: (ref, tabIds) => invoke("tabs:archive", ref, tabIds),
    rename: (ref, tabId, title) => invoke("tabs:rename", ref, tabId, title),
    link: (ref, tabId, tracked) => invoke("tabs:link", ref, tabId, tracked),
    unlink: (ref, tabId, tracked) => invoke("tabs:unlink", ref, tabId, tracked),
    handOver: (ref, tabId, agentId) => invoke("tabs:hand-over", ref, tabId, agentId),
    resolveConflicts: (ref, agentId) => invoke("tabs:resolve-conflicts", ref, agentId),
    restart: (ref, tabId) => invoke("tabs:restart", ref, tabId),
    openInTerminal: (ref, tabId) => invoke("tabs:open-in-terminal", ref, tabId),
    seen: (ref, tabId) => send("tabs:seen", ref, tabId),
    reportOnScreen: (ref, tabIds) => send("tabs:on-screen", ref, tabIds),
    input: (ref, tabId, data) => send("tabs:input", ref, tabId, data),
    resize: (ref, tabId, cols, rows) => send("tabs:resize", ref, tabId, cols, rows),
    ackOutput: (ref, tabId, length) => send("tabs:output-ack", ref, tabId, length),
    onTabs: (listener) => subscribe("tabs:changed", listener),
    onOutput: (listener) => subscribe("tabs:output", listener),
    onStatus: (listener) => subscribe("tabs:status", listener),
    onStartupProgress: (listener) => subscribe("tabs:startup-progress", listener),
    onShow: (listener) => subscribe("tabs:show", listener),
    onTextRequest: (listener) =>
      subscribe("tabs:text-request", ({ ref, tabId, reply }) => {
        void listener(ref, tabId).then((text) => send(reply, text));
      }),
    starting: (ref) => invoke("tabs:starting", ref),
  },
  archive: {
    list: (ref) => invoke("archive:list", ref),
    reopen: (ref, tabId) => invoke("archive:reopen", ref, tabId),
    rename: (ref, tabId, title) => invoke("archive:rename", ref, tabId, title),
    delete: (ref, tabId) => invoke("archive:delete", ref, tabId),
    reorder: (ref, tabIds) => invoke("archive:reorder", ref, tabIds),
    onChanged: (listener) => subscribe("archive:changed", listener),
  },
  agents: {
    list: () => invoke("agents:list"),
    askable: () => invoke("agents:askable"),
    askModels: (agentId) => invoke("agents:ask-models", agentId),
  },
  contacts: {
    list: () => invoke("contacts:list"),
    onChanged: (listener) => subscribe("contacts:changed", listener),
    messages: (contactId, before, limit) => invoke("contacts:messages", contactId, before, limit),
    update: (contactId, change) => invoke("contacts:update", contactId, change),
    merge: (fromId, intoId) => invoke("contacts:merge", fromId, intoId),
    detach: (contactId, addressId) => invoke("contacts:detach", contactId, addressId),
    addMailAddress: (contactId, email) => invoke("contacts:add-mail-address", contactId, email),
    create: (contact) => invoke("contacts:create", contact),
    saveEdit: (contactId, edit) => invoke("contacts:save-edit", contactId, edit),
    markSeen: (contactId, at) => send("contacts:mark-seen", contactId, at),
    setDone: (contactId, messageId, done) => invoke("contacts:set-done", contactId, messageId, done),
    send: (contactId, message) => invoke("contacts:send", contactId, message),
    addNote: (contactId, note) => invoke("contacts:add-note", contactId, note),
    editNote: (contactId, noteId, text) => invoke("contacts:edit-note", contactId, noteId, text),
    deleteNote: (contactId, noteId) => invoke("contacts:delete-note", contactId, noteId),
    react: (contactId, messageId, emoji) => invoke("contacts:react", contactId, messageId, emoji),
    sendToAgent: (ref, contactId, messageId, agentId) => invoke("contacts:send-to-agent", ref, contactId, messageId, agentId),
    sendToSession: (projectId, contactId, messageId) => invoke("contacts:send-to-session", projectId, contactId, messageId),
    media: (contactId, messageId) => invoke("contacts:media", contactId, messageId),
    picture: (addressId, size) => invoke("contacts:picture", addressId, size),
    openMedia: (contactId, messageId, part) => invoke("contacts:open-media", contactId, messageId, part),
    saveMedia: (contactId, messageId, part) => invoke("contacts:save-media", contactId, messageId, part),
  },
  whatsapp: {
    status: () => invoke("whatsapp:status"),
    onStatus: (listener) => subscribe("whatsapp:status-changed", listener),
    link: () => invoke("whatsapp:link"),
    cancelLink: () => send("whatsapp:cancel-link"),
    unlink: () => invoke("whatsapp:unlink"),
  },
  mail: {
    status: () => invoke("mail:status"),
    onStatus: (listener) => subscribe("mail:status-changed", listener),
    signIn: (signIn) => invoke("mail:sign-in", signIn),
    signOut: () => invoke("mail:sign-out"),
  },
  drops: {
    // The file's path, which the renderer cannot read; preload-only under contextIsolation.
    pathOf: (file) => webUtils.getPathForFile(file),
    writeDrop: (ref, tabId, name, dataBase64) => invoke("drops:write-drop", ref, tabId, name, dataBase64),
    clipboardImage: (ref, tabId) => invoke("drops:clipboard-image", ref, tabId),
    handPaths: (ref, tabId, paths) => invoke("drops:hand-paths", ref, tabId, paths),
  },
  shell: {
    openUrl: (url) => invoke("shell:open-url", url),
    fetchImage: (url) => invoke("shell:fetch-image", url),
    openFile: (ref, filePath) => invoke("shell:open-file", ref, filePath),
    revealFile: (ref, filePath) => invoke("shell:reveal-file", ref, filePath),
    openFileExternally: (ref, filePath) => invoke("shell:open-file-externally", ref, filePath),
    openProject: (ref) => invoke("shell:open-project", ref),
  },
  // Lets main release the notices it held back (`send` in window.ts).
  onNotice: (listener) => {
    const unsubscribe = subscribe("app:notice", listener);
    send("app:notice-listening");
    return unsubscribe;
  },
  onNoticeProgress: (listener) => subscribe("app:notice-progress", listener),
  initialTheme,
  onTheme: (listener) => subscribe("app:theme", listener),
  waylandSession,
  initialBackgroundGradient,
  onBackgroundGradient: (listener) => subscribe("app:background-gradient", listener),
};

contextBridge.exposeInMainWorld("tet", api);
