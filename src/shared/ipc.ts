import type { TETApi, Unsubscribe } from "./api";
import type { ProjectRef } from "./types/project";
import type { TabRef } from "./types/terminals";

/**
 * Every channel between the window and the main process, typed off `TETApi` (`api.ts`): the
 * preload and `src/main/ipc/channels.ts` take channels only from here, so a name, an argument or
 * an answer that differs between the two sides fails to compile.
 */

type Payload<S> = S extends (listener: (payload: infer P) => unknown) => Unsubscribe ? P : never;

/** The channel the window's answer to a question from main comes back on, one per question
 *  (window.ts's askWindow). */
export type WindowReply = `window:reply:${number}`;

/** Renderer to main, answered: `invoke` and `handle`. */
export interface InvokeChannels {
  "startup:check": TETApi["startup"]["check"];
  "startup:any-agent-installed": TETApi["startup"]["anyAgentInstalled"];
  "app:info": TETApi["app"]["info"];
  "sbx:status": TETApi["sbx"]["status"];
  "sbx:sign-in-browser": TETApi["sbx"]["signInInBrowser"];
  "sbx:signed-in-user": TETApi["sbx"]["signedInUser"];
  "sbx:accounts": TETApi["sbx"]["accounts"];
  "sbx:sign-in": TETApi["sbx"]["signIn"];
  "sbx:sign-out": TETApi["sbx"]["signOut"];
  "sbx:save-accounts": TETApi["sbx"]["saveAccounts"];
  "sbx:init-policy": TETApi["sbx"]["initPolicy"];
  "sbx:get-settings": TETApi["sbx"]["getSettings"];
  "sbx:stored": TETApi["sbx"]["stored"];
  "sbx:project-account-host": TETApi["sbx"]["projectAccountHost"];
  "sbx:skills-sources": TETApi["sbx"]["skillsSources"];
  "sbx:mcp-registered": TETApi["sbx"]["mcpRegistered"];
  "sbx:mcp-sign-in": TETApi["sbx"]["mcpSignIn"];
  "sbx:save-settings": TETApi["sbx"]["saveSettings"];
  "sbx:problems": TETApi["sbx"]["problems"];
  "settings:get": TETApi["settings"]["get"];
  "settings:patch": TETApi["settings"]["patch"];
  "projects:list": TETApi["projects"]["list"];
  "projects:pick-directory": TETApi["projects"]["pickDirectory"];
  "projects:pick-file": TETApi["projects"]["pickFile"];
  "projects:directory-to-remember": TETApi["projects"]["directoryToRemember"];
  "projects:open": TETApi["projects"]["open"];
  "projects:clone": TETApi["projects"]["clone"];
  "projects:initialize": TETApi["projects"]["initialize"];
  "projects:remove": TETApi["projects"]["remove"];
  "projects:add-worktree": TETApi["projects"]["addWorktree"];
  "projects:delete-worktree": TETApi["projects"]["deleteWorktree"];
  "projects:reorder": TETApi["projects"]["reorder"];
  "projects:set-env-profile": TETApi["projects"]["setEnvProfile"];
  "projects:agents-moved-by": TETApi["projects"]["agentsMovedBy"];
  "providers:accounts": TETApi["providers"]["accounts"];
  "providers:add-account": TETApi["providers"]["addAccount"];
  "providers:remove-account": TETApi["providers"]["removeAccount"];
  "providers:set-namespace": TETApi["providers"]["setNamespace"];
  "providers:repositories": TETApi["providers"]["repositories"];
  "providers:cached-repositories": TETApi["providers"]["cachedRepositories"];
  "issues:list": TETApi["issues"]["list"];
  "issues:latest": TETApi["issues"]["latest"];
  "issues:filter-options": TETApi["issues"]["filterOptions"];
  "issues:create": TETApi["issues"]["create"];
  "issues:can-delete": TETApi["issues"]["canDelete"];
  "issues:delete": TETApi["issues"]["delete"];
  "issues:upload": TETApi["issues"]["upload"];
  "issues:save-upload": TETApi["issues"]["saveUpload"];
  "issues:set-source": TETApi["issues"]["setSource"];
  "change-requests:list": TETApi["changeRequests"]["list"];
  "change-requests:latest": TETApi["changeRequests"]["latest"];
  "change-requests:filter-options": TETApi["changeRequests"]["filterOptions"];
  "change-requests:delete": TETApi["changeRequests"]["delete"];
  "change-requests:approve": TETApi["changeRequests"]["approve"];
  "change-requests:merge": TETApi["changeRequests"]["merge"];
  "tracked:offered": TETApi["tracked"]["offered"];
  "tracked:read": TETApi["tracked"]["read"];
  "tracked:image": TETApi["tracked"]["image"];
  "tracked:comment": TETApi["tracked"]["comment"];
  "tracked:edit-comment": TETApi["tracked"]["editComment"];
  "tracked:delete-comment": TETApi["tracked"]["deleteComment"];
  "tracked:update": TETApi["tracked"]["update"];
  "tracked:field-options": TETApi["tracked"]["fieldOptions"];
  "tracked:set-field": TETApi["tracked"]["setField"];
  "tracked:mark-seen": TETApi["tracked"]["markSeen"];
  "tracked:mark-all-seen": TETApi["tracked"]["markAllSeen"];
  "tracked:send-to-agent": TETApi["tracked"]["sendToAgent"];
  "tracked:sessions": TETApi["tracked"]["sessions"];
  "env:list": TETApi["env"]["list"];
  "env:save": TETApi["env"]["save"];
  "env:answer": TETApi["env"]["answer"];
  "repository:state": TETApi["repository"]["state"];
  "repository:refresh": TETApi["repository"]["refresh"];
  "repository:checkout": TETApi["repository"]["checkout"];
  "repository:fetch": TETApi["repository"]["fetch"];
  "repository:pull": TETApi["repository"]["pull"];
  "repository:push": TETApi["repository"]["push"];
  "repository:set-remote-url": TETApi["repository"]["setRemoteUrl"];
  "repository:create-branch": TETApi["repository"]["createBranch"];
  "repository:rename-branch": TETApi["repository"]["renameBranch"];
  "repository:rename-remote-branch": TETApi["repository"]["renameRemoteBranch"];
  "repository:delete-branch": TETApi["repository"]["deleteBranch"];
  "repository:delete-remote-branch": TETApi["repository"]["deleteRemoteBranch"];
  "repository:merge": TETApi["repository"]["merge"];
  "repository:rebase": TETApi["repository"]["rebase"];
  "repository:abort": TETApi["repository"]["abort"];
  "repository:create-tag": TETApi["repository"]["createTag"];
  "repository:push-tag": TETApi["repository"]["pushTag"];
  "repository:delete-tag": TETApi["repository"]["deleteTag"];
  "repository:delete-remote-tag": TETApi["repository"]["deleteRemoteTag"];
  "repository:checkout-tag": TETApi["repository"]["checkoutTag"];
  "repository:commit-refusal": TETApi["repository"]["commitRefusal"];
  "repository:commit-all": TETApi["repository"]["commitAll"];
  "repository:commit-paths": TETApi["repository"]["commitPaths"];
  "repository:suggest-commit-message": TETApi["repository"]["suggestCommitMessage"];
  "repository:change-request-target": TETApi["repository"]["changeRequestTarget"];
  "repository:find-change-request": TETApi["repository"]["findChangeRequest"];
  "repository:change-request-people": TETApi["repository"]["changeRequestPeople"];
  "repository:suggest-change-request": TETApi["repository"]["suggestChangeRequest"];
  "repository:create-change-request": TETApi["repository"]["createChangeRequest"];
  "repository:stash-push": TETApi["repository"]["stashPush"];
  "repository:stash": TETApi["repository"]["stash"];
  "repository:discard": TETApi["repository"]["discard"];
  "repository:ignore": TETApi["repository"]["ignore"];
  "repository:create-file": TETApi["repository"]["createFile"];
  "repository:create-folder": TETApi["repository"]["createFolder"];
  "repository:delete-path": TETApi["repository"]["deletePath"];
  "repository:rename-path": TETApi["repository"]["renamePath"];
  "repository:add-folder": TETApi["repository"]["addFolder"];
  "repository:remove-folder": TETApi["repository"]["removeFolder"];
  "repository:exclude-path": TETApi["repository"]["excludePath"];
  "repository:list-explorer": TETApi["repository"]["listExplorer"];
  "repository:search-files": TETApi["repository"]["searchFiles"];
  "repository:read-file": TETApi["repository"]["readFile"];
  "repository:log": TETApi["repository"]["log"];
  "repository:commit-files": TETApi["repository"]["commitFiles"];
  "repository:read-commit-file": TETApi["repository"]["readCommitFile"];
  "repository:write-file": TETApi["repository"]["writeFile"];
  "repository:watch-files": TETApi["repository"]["watchFiles"];
  "commands:list": TETApi["commands"]["list"];
  "commands:save": TETApi["commands"]["save"];
  "commands:run": TETApi["commands"]["run"];
  "tabs:list": TETApi["tabs"]["list"];
  "tabs:create": TETApi["tabs"]["create"];
  "tabs:close": TETApi["tabs"]["close"];
  "tabs:archive": TETApi["tabs"]["archive"];
  "tabs:rename": TETApi["tabs"]["rename"];
  "tabs:link": TETApi["tabs"]["link"];
  "tabs:unlink": TETApi["tabs"]["unlink"];
  "tabs:hand-over": TETApi["tabs"]["handOver"];
  "tabs:resolve-conflicts": TETApi["tabs"]["resolveConflicts"];
  "tabs:restart": TETApi["tabs"]["restart"];
  "tabs:open-in-terminal": TETApi["tabs"]["openInTerminal"];
  "tabs:starting": TETApi["tabs"]["starting"];
  "archive:list": TETApi["archive"]["list"];
  "archive:reopen": TETApi["archive"]["reopen"];
  "archive:rename": TETApi["archive"]["rename"];
  "archive:delete": TETApi["archive"]["delete"];
  "archive:reorder": TETApi["archive"]["reorder"];
  "contacts:list": TETApi["contacts"]["list"];
  "contacts:messages": TETApi["contacts"]["messages"];
  "contacts:update": TETApi["contacts"]["update"];
  "contacts:merge": TETApi["contacts"]["merge"];
  "contacts:detach": TETApi["contacts"]["detach"];
  "contacts:add-mail-address": TETApi["contacts"]["addMailAddress"];
  "contacts:create": TETApi["contacts"]["create"];
  "contacts:save-edit": TETApi["contacts"]["saveEdit"];
  "contacts:media": TETApi["contacts"]["media"];
  "contacts:picture": TETApi["contacts"]["picture"];
  "contacts:set-done": TETApi["contacts"]["setDone"];
  "contacts:send": TETApi["contacts"]["send"];
  "contacts:add-note": TETApi["contacts"]["addNote"];
  "contacts:edit-note": TETApi["contacts"]["editNote"];
  "contacts:delete-note": TETApi["contacts"]["deleteNote"];
  "contacts:react": TETApi["contacts"]["react"];
  "contacts:send-to-agent": TETApi["contacts"]["sendToAgent"];
  "contacts:send-to-session": TETApi["contacts"]["sendToSession"];
  "contacts:open-media": TETApi["contacts"]["openMedia"];
  "contacts:save-media": TETApi["contacts"]["saveMedia"];
  "whatsapp:status": TETApi["whatsapp"]["status"];
  "whatsapp:link": TETApi["whatsapp"]["link"];
  "whatsapp:unlink": TETApi["whatsapp"]["unlink"];
  "mail:status": TETApi["mail"]["status"];
  "mail:sign-in": TETApi["mail"]["signIn"];
  "mail:sign-out": TETApi["mail"]["signOut"];
  "agents:list": TETApi["agents"]["list"];
  "agents:askable": TETApi["agents"]["askable"];
  "agents:ask-models": TETApi["agents"]["askModels"];
  "drops:write-drop": TETApi["drops"]["writeDrop"];
  "drops:clipboard-image": TETApi["drops"]["clipboardImage"];
  "drops:hand-paths": TETApi["drops"]["handPaths"];
  "shell:open-url": TETApi["shell"]["openUrl"];
  "shell:fetch-image": TETApi["shell"]["fetchImage"];
  "shell:open-file": TETApi["shell"]["openFile"];
  "shell:reveal-file": TETApi["shell"]["revealFile"];
  "shell:open-file-externally": TETApi["shell"]["openFileExternally"];
  "shell:open-project": TETApi["shell"]["openProject"];
}

/** Renderer to main, unanswered: `send` and `on`. */
export interface SendChannels {
  "startup:quit": TETApi["startup"]["quit"];
  "app:notice-shown": TETApi["app"]["reportNotice"];
  "app:restart": TETApi["app"]["restart"];
  "app:drawn": TETApi["app"]["drawn"];
  /** The window's `onNotice` listens: main releases the notices it held. */
  "app:notice-listening": () => void;
  "sbx:cancel-setup": TETApi["sbx"]["cancelSetup"];
  "repository:cancel-suggestion": TETApi["repository"]["cancelSuggestion"];
  "editor:report": TETApi["repository"]["reportEditor"];
  "editor:active": TETApi["repository"]["reportActiveEditor"];
  "whatsapp:cancel-link": TETApi["whatsapp"]["cancelLink"];
  "contacts:mark-seen": TETApi["contacts"]["markSeen"];
  "contacts:mark-unread": TETApi["contacts"]["markUnread"];
  "tabs:seen": TETApi["tabs"]["seen"];
  "tabs:restore": TETApi["tabs"]["restore"];
  "tabs:on-screen": TETApi["tabs"]["reportOnScreen"];
  "tabs:input": TETApi["tabs"]["input"];
  "tabs:resize": TETApi["tabs"]["resize"];
  "tabs:output-ack": TETApi["tabs"]["ackOutput"];
  [reply: WindowReply]: (answer: string | undefined) => void;
}

/** Main to renderer: window.ts's `send` and the preload's subscriptions, by payload. */
export interface EventChannels {
  "app:notice": Payload<TETApi["onNotice"]>;
  "app:notice-progress": Payload<TETApi["onNoticeProgress"]>;
  "app:theme": Payload<TETApi["onTheme"]>;
  "app:background-gradient": Payload<TETApi["onBackgroundGradient"]>;
  "settings:keep-awake-changed": Payload<TETApi["settings"]["onKeepAwake"]>;
  "projects:changed": Payload<TETApi["projects"]["onChanged"]>;
  "env:changed": Payload<TETApi["env"]["onChanged"]>;
  "env:request": Payload<TETApi["env"]["onRequest"]>;
  "env:withdrawn": Payload<TETApi["env"]["onWithdrawn"]>;
  "repository:state-changed": Payload<TETApi["repository"]["onState"]>;
  "repository:files-changed": Payload<TETApi["repository"]["onFilesChanged"]>;
  "repository:file-changed": Payload<TETApi["repository"]["onFileChanged"]>;
  /** `onEditorContentRequest`'s question; the answer goes back on `reply`. */
  "editor:content-request": { ref: ProjectRef; reply: WindowReply };
  "editor:open": Payload<TETApi["repository"]["onOpenEditor"]>;
  "commands:changed": Payload<TETApi["commands"]["onChanged"]>;
  "tabs:changed": Payload<TETApi["tabs"]["onTabs"]>;
  "archive:changed": Payload<TETApi["archive"]["onChanged"]>;
  "tracked:sessions-changed": Payload<TETApi["tracked"]["onSessionsChanged"]>;
  "contacts:changed": Payload<TETApi["contacts"]["onChanged"]>;
  "whatsapp:status-changed": Payload<TETApi["whatsapp"]["onStatus"]>;
  "mail:status-changed": Payload<TETApi["mail"]["onStatus"]>;
  "tabs:output": Payload<TETApi["tabs"]["onOutput"]>;
  "tabs:status": Payload<TETApi["tabs"]["onStatus"]>;
  "tabs:startup-progress": Payload<TETApi["tabs"]["onStartupProgress"]>;
  "tabs:show": Payload<TETApi["tabs"]["onShow"]>;
  /** `onTextRequest`'s question; the answer goes back on `reply`. */
  "tabs:text-request": TabRef & { reply: WindowReply };
}
