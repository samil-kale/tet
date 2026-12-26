import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { dialog } from "electron";
import { handle } from "./channels";
import { errorMessage, failure } from "../../shared/errors";
import type { ActionResult } from "../../shared/types/action";
import type { AgentId } from "../../shared/types/agents";
import type { GitActionResult, GitCommandResult, GitLogin } from "../../shared/types/git";
import type { AddRepositoryResult, Project, ProjectRef } from "../../shared/types/project";
import type { AddAccountResult, ListRepositoriesResult, ProviderAccount, ProviderId, RemoteRepository } from "../../shared/types/providers";
import { urlOrigin } from "../../shared/git-url";
import { git } from "../git/git-client";
import { logFailure } from "../util/json-file";
import { onDisk } from "../util/path-inside";
import { addProject, addWorktree, agentsMovedBy, deleteWorktree, removeProject, setProjectEnvProfile } from "../projects";
import { PROVIDERS } from "../providers";
import type { IpcDeps } from "./deps";

/** The nearest folder on disk at or above `candidate`; a relative path names none. */
async function existingFolder(candidate: string): Promise<string | undefined> {
  if (!path.isAbsolute(candidate)) {
    return undefined;
  }
  for (let current = candidate; ; current = path.dirname(current)) {
    if (
      await fs.promises.stat(current).then(
        (stat) => stat.isDirectory(),
        () => false,
      )
    ) {
      return current;
    }
    if (path.dirname(current) === current) {
      return undefined;
    }
  }
}

/** Opening, cloning and creating repositories, their worktrees, and the provider accounts a
 *  clone authenticates with. */
export function registerProjectsIpc({
  store,
  accounts,
  repositoryCache,
  logins,
  projectDeps,
}: Pick<IpcDeps, "store" | "accounts" | "repositoryCache" | "logins" | "projectDeps">): void {
  handle("projects:list", (): Project[] => store.list());

  /** Where a picker opens: the first of `startPaths` on disk, or its nearest folder. A path the
   *  picker cannot open would stand in its name field instead. */
  const openingAt = async (startPaths: string[]): Promise<string | undefined> => {
    for (const start of startPaths) {
      const folder = await existingFolder(start);
      if (folder !== undefined) {
        return folder;
      }
    }
    return undefined;
  };

  handle("projects:pick-directory", async (_event, title: string, startPaths: string[] = []): Promise<string | null> => {
    const result = await dialog.showOpenDialog({
      title,
      defaultPath: await openingAt(startPaths),
      // macOS offers a new folder only when asked; the add tab initializes one picked that way.
      properties: ["openDirectory", "createDirectory"],
    });
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });

  // Separate handler: ["openFile", "openDirectory"] together works only on macOS; Windows and Linux
  // silently show the directory selector. Hence two buttons in the SBX Settings.
  handle("projects:pick-file", async (_event, title: string, startPaths: string[] = []): Promise<string | null> => {
    const result = await dialog.showOpenDialog({ title, defaultPath: await openingAt(startPaths), properties: ["openFile"] });
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });

  handle("projects:directory-to-remember", async (_event, directory: string): Promise<string> => {
    // A picked repository root remembers its parent, or the next picker opens inside it.
    const root = await git.resolveRoot(directory).catch(() => undefined);
    if (root !== undefined && onDisk(root) === onDisk(directory)) {
      const parent = path.dirname(directory);
      if (parent !== directory) {
        return parent;
      }
    }
    return directory;
  });

  handle("projects:open", (_event, directory: string): Promise<AddRepositoryResult> => addProject(projectDeps, directory));

  /** Clone and initialize both end with the new folder added as a project, as `projects:open`
   *  does. */
  const addRepository = async (action: Promise<GitCommandResult>, directory: string, label: string): Promise<AddRepositoryResult> => {
    try {
      const result = await action;
      if (!result.ok) {
        // Kept apart from the message: the dialog asks for a login on it.
        return { ok: false, error: result.error || `${label} failed`, loginUrl: result.loginUrl };
      }
    } catch (error) {
      // The git process died mid-command.
      return { ok: false, error: errorMessage(error) };
    }
    return addProject(projectDeps, directory);
  };

  handle("projects:clone", async (_event, url: string, directory: string, name: string, accountId?: string, login?: GitLogin) => {
    const target = path.join(directory, name);
    // With an account, its token authenticates the clone, independent of any credential helper;
    // refused (revoked, expired), it asks for a login too, typed in the token's stead. Else as
    // any command reaching a remote — from the home folder, there being no repository yet to
    // read a credential helper from.
    const account = accountId !== undefined ? accounts.get(accountId) : undefined;
    const token = accountId !== undefined ? await accounts.token(accountId) : undefined;
    const action =
      account && token !== undefined
        ? git
            .cloneWithToken(url, target, account.user, token, logins.askpassDir)
            .then((result) => (!result.ok && result.authRequired && urlOrigin(url) ? { ...result, loginUrl: url } : result))
        : logins.run(os.homedir(), url, login, (networkLogin) => git.clone(url, target, networkLogin));
    return addRepository(action, target, "Clone");
  });

  handle("projects:initialize", (_event, directory: string) => addRepository(git.init(directory), directory, "Initialize"));

  handle("providers:accounts", (): ProviderAccount[] => accounts.list());

  handle("providers:add-account", async (_event, provider: ProviderId, host: string, token: string): Promise<AddAccountResult> => {
    // A pasted "https://gitlab.company.com/" means its host.
    const bare = host
      .trim()
      .replace(/^[a-z]+:\/\//i, "")
      .replace(/\/.*$/, "");
    try {
      const user = await PROVIDERS[provider].account.validate(bare, token);
      return { ok: true, account: await accounts.add(provider, bare, user, token) };
    } catch (error) {
      return failure(error);
    }
  });

  // Why it could not be removed, for the dialog to tell.
  handle("providers:remove-account", (_event, accountId: string): ActionResult => {
    try {
      accounts.remove(accountId);
      repositoryCache.remove(accountId);
      return { ok: true };
    } catch (error) {
      return failure(error);
    }
  });

  // A convenience remembered for the next opening: not kept, the tab only opens unfiltered.
  handle("providers:set-namespace", (_event, accountId: string, namespace: string): void =>
    logFailure("remember the namespace", () => accounts.setNamespace(accountId, namespace)),
  );

  handle("providers:repositories", async (_event, accountId: string): Promise<ListRepositoriesResult> => {
    const account = accounts.get(accountId);
    const token = await accounts.token(accountId);
    if (!account || token === undefined) {
      return { error: "The account's token could not be read — add the account again" };
    }
    try {
      const repositories = await PROVIDERS[account.provider].account.listRepositories(account.host, token);
      repositoryCache.set(accountId, repositories);
      return { repositories };
    } catch (error) {
      return { error: errorMessage(error) };
    }
  });

  handle("providers:cached-repositories", (_event, accountId: string): RemoteRepository[] | undefined => repositoryCache.get(accountId));

  // The project list's order, kept for the next start: not kept, only the order is lost.
  handle("projects:reorder", (_event, projectIds: string[]): void =>
    logFailure("keep the projects' order", () => store.reorder(projectIds)),
  );

  handle("projects:set-env-profile", (_event, projectId: string, profileId: string): Promise<ActionResult> =>
    setProjectEnvProfile(projectDeps, projectId, profileId),
  );

  handle("projects:agents-moved-by", (_event, projectId: string, profileId: string): Promise<AgentId[]> =>
    agentsMovedBy(projectDeps, projectId, profileId),
  );

  handle("projects:remove", (_event, projectId: string): Promise<GitCommandResult> => removeProject(projectDeps, projectId));

  // Each announces its outcome as `projects:changed`, as the control channel's verbs do.
  handle("projects:add-worktree", (_event, projectId: string, branch: string): Promise<AddRepositoryResult> =>
    addWorktree(projectDeps, projectId, branch),
  );
  handle(
    "projects:delete-worktree",
    (_event, worktree: ProjectRef, options: { force: boolean; onRemote: boolean }): Promise<GitActionResult> =>
      deleteWorktree(projectDeps, worktree, options),
  );
}
