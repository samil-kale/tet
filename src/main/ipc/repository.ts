import type { IpcMainInvokeEvent } from "electron";
import { handle, on } from "./channels";
import { effectivePrompt } from "../../shared/prompts";
import { failure } from "../../shared/errors";
import type { ActionRefused, ActionResult } from "../../shared/types/action";
import type { SuggestionResult } from "../../shared/types/agents";
import type {
  CommitFileContent,
  ExplorerListing,
  FileContent,
  FileSearchQuery,
  FileSearchResult,
  FileWriteResult,
} from "../../shared/types/files";
import { EMPTY_REPOSITORY_STATE } from "../../shared/types/git";
import type {
  CheckoutTarget,
  CommitSearch,
  FileChange,
  GitActionResult,
  GitLogin,
  GraphCommit,
  RepositoryState,
  StashCommand,
} from "../../shared/types/git";
import type { ProjectRef } from "../../shared/types/project";
import type { ChangeRequestInput } from "../../shared/types/providers";
import { addExclude, addFolder, removeFolder } from "../store/tet-json";
import { cancelSuggestion, suggestCommitMessage } from "../agents/suggest";
import {
  changeRequestPeople,
  changeRequestTarget,
  createChangeRequest,
  findChangeRequest,
  suggestChangeRequest,
  type ChangeRequestDeps,
} from "../change-requests/create";
import { git } from "../git/git-client";
import { MISSING_BLOB, type Repository } from "../git/repository";
import { notOpenMessage, PROJECT_NOT_FOUND } from "../store/resolved-ref";
import type { IpcDeps } from "./deps";

/** Everything the git lane and the editor ask of one repository. */
export function registerRepositoryIpc({
  agentEnv,
  settings,
  store,
  repositories,
  accounts,
}: Pick<IpcDeps, "agentEnv" | "settings" | "store" | "repositories" | "accounts">): void {
  const changeRequests: ChangeRequestDeps = { accounts, agentEnv, repositories, settings, store };
  handle("repository:state", (_event, ref: ProjectRef): RepositoryState => {
    return repositories.get(ref)?.getState() ?? { ...EMPTY_REPOSITORY_STATE, error: notOpenMessage(store, ref) };
  });

  handle("repository:refresh", (_event, ref: ProjectRef): void => {
    repositories.get(ref)?.refreshSoon();
  });

  /** A repository command's answer, or an error when the repository or worktree is not open. */
  const inRepository =
    <A extends unknown[], R extends GitActionResult>(run: (repository: Repository, ...args: A) => Promise<R>) =>
    async (_event: IpcMainInvokeEvent, ref: ProjectRef, ...args: A): Promise<R | ActionRefused> => {
      const repository = repositories.get(ref);
      return repository ? run(repository, ...args) : { ok: false, error: notOpenMessage(store, ref) };
    };

  /** A write to the project's tet.json, which only its repository has (tet-json.ts's configRoot),
   *  reached through the store as the commands are; the watcher sees the write and re-lists. */
  const inProjectFile =
    <A extends unknown[]>(write: (root: string, ...args: A) => Promise<void>) =>
    async (_event: IpcMainInvokeEvent, projectId: string, ...args: A): Promise<ActionResult> => {
      const project = store.get(projectId);
      return project ? write(project.path, ...args).then(() => ({ ok: true }), failure) : { ok: false, error: PROJECT_NOT_FOUND };
    };

  handle(
    "repository:checkout",
    inRepository((repository, target: CheckoutTarget) => repository.checkout(target)),
  );
  handle(
    "repository:fetch",
    inRepository((repository, login?: GitLogin) => repository.fetch(login)),
  );
  handle(
    "repository:pull",
    inRepository((repository, login?: GitLogin) => repository.pull(login)),
  );
  handle(
    "repository:push",
    inRepository((repository, login?: GitLogin) => repository.push(login)),
  );
  handle(
    "repository:set-remote-url",
    inRepository((repository, remote: string, url: string) => repository.setRemoteUrl(remote, url)),
  );
  handle(
    "repository:create-branch",
    inRepository((repository, name: string, startPoint: CheckoutTarget) => repository.createBranch(name, startPoint)),
  );
  handle(
    "repository:rename-branch",
    inRepository((repository, from: string, to: string) => repository.renameBranch(from, to)),
  );
  handle(
    "repository:rename-remote-branch",
    inRepository((repository, remote: string, name: string, previous: string, login?: GitLogin) =>
      repository.renameRemoteBranch(remote, name, previous, login),
    ),
  );
  handle(
    "repository:delete-branch",
    inRepository((repository, name: string, onRemote: boolean) => repository.deleteBranch(name, onRemote)),
  );
  handle(
    "repository:delete-remote-branch",
    inRepository((repository, remote: string, name: string, login?: GitLogin) => repository.deleteRemoteBranch(remote, name, login)),
  );
  handle(
    "repository:merge",
    inRepository((repository, target: CheckoutTarget) => repository.merge(target)),
  );
  handle(
    "repository:rebase",
    inRepository((repository, target: CheckoutTarget, confirmed: boolean) => repository.rebase(target, confirmed)),
  );
  handle(
    "repository:abort",
    inRepository((repository) => repository.abort()),
  );
  handle(
    "repository:create-tag",
    inRepository((repository, name: string, target: CheckoutTarget, message: string) => repository.createTag(name, target, message)),
  );
  handle(
    "repository:push-tag",
    inRepository((repository, name: string, login?: GitLogin) => repository.pushTag(name, login)),
  );
  handle(
    "repository:delete-tag",
    inRepository((repository, name: string, onRemote: boolean) => repository.deleteTag(name, onRemote)),
  );
  handle(
    "repository:delete-remote-tag",
    inRepository((repository, name: string, login?: GitLogin) => repository.deleteRemoteTag(name, login)),
  );
  handle(
    "repository:checkout-tag",
    inRepository((repository, name: string) => repository.checkoutTag(name)),
  );
  handle("repository:commit-refusal", async (_event, ref: ProjectRef, paths?: string[]): Promise<string | undefined> => {
    const repository = repositories.get(ref);
    return repository ? repository.commitRefusal(paths) : notOpenMessage(store, ref);
  });
  handle(
    "repository:commit-all",
    inRepository((repository, message: string) => repository.commitAll(message)),
  );
  handle(
    "repository:commit-paths",
    inRepository((repository, message: string, paths: string[]) => repository.commitPaths(message, paths)),
  );
  handle("repository:suggest-commit-message", async (_event, ref: ProjectRef, paths?: string[]): Promise<SuggestionResult> => {
    const repository = repositories.get(ref);
    if (!repository) {
      return {};
    }
    const cwd = repository.at.path;
    const { commitSuggesters, texts } = settings.get().prompts;
    // The commit's own paths, a rename's old one included.
    return suggestCommitMessage(commitSuggesters, cwd, await agentEnv(ref.projectId), effectivePrompt(texts, "commitMessage"), () =>
      git.readCommitContext(cwd, paths && repository.pathspec(paths)),
    );
  });
  on("repository:cancel-suggestion", () => cancelSuggestion());
  handle("repository:change-request-target", (_event, ref: ProjectRef, from?: string) => changeRequestTarget(changeRequests, ref, from));
  handle("repository:find-change-request", (_event, ref: ProjectRef, from: string) => findChangeRequest(changeRequests, ref, from));
  handle("repository:change-request-people", (_event, ref: ProjectRef, from: string) => changeRequestPeople(changeRequests, ref, from));
  handle("repository:suggest-change-request", (_event, ref: ProjectRef, from: string, into: string) =>
    suggestChangeRequest(changeRequests, ref, from, into),
  );
  handle("repository:create-change-request", (_event, ref: ProjectRef, input: ChangeRequestInput, login?: GitLogin) =>
    createChangeRequest(changeRequests, ref, input, login),
  );
  handle(
    "repository:stash-push",
    inRepository((repository, message: string) => repository.stashPush(message)),
  );
  handle(
    "repository:stash",
    inRepository((repository, command: StashCommand, sha: string) => repository.stash(command, sha)),
  );
  handle(
    "repository:discard",
    inRepository(async (repository, paths: string[], permanently: boolean) =>
      paths.length > 0 ? repository.discard(paths, permanently) : { ok: true },
    ),
  );
  handle(
    "repository:ignore",
    inRepository((repository, filePath: string, scope: "file" | "extension") => repository.ignore(filePath, scope)),
  );
  handle(
    "repository:create-file",
    inRepository((repository, filePath: string) => repository.createFile(filePath)),
  );
  handle(
    "repository:create-directory",
    inRepository((repository, dirPath: string) => repository.createDirectory(dirPath)),
  );
  handle(
    "repository:delete-path",
    inRepository((repository, filePath: string) => repository.deletePath(filePath)),
  );
  handle(
    "repository:rename-path",
    inRepository((repository, fromPath: string, toPath: string) => repository.renamePath(fromPath, toPath)),
  );
  handle(
    "repository:add-folder",
    inProjectFile((root, folderPath: string) => addFolder(root, folderPath)),
  );
  handle(
    "repository:remove-folder",
    inProjectFile((root, folderPath: string) => removeFolder(root, folderPath)),
  );
  handle(
    "repository:exclude-path",
    inProjectFile((root, relPath: string) => addExclude(root, relPath)),
  );

  handle("repository:list-explorer", async (_event, ref: ProjectRef): Promise<ExplorerListing> => {
    const { compactFolders, sortOrder } = settings.get().files;
    return (await repositories.get(ref)?.listExplorer(settings.get().files)) ?? { files: [], emptyDirs: [], compactFolders, sortOrder };
  });

  handle("repository:search-files", async (_event, ref: ProjectRef, query: FileSearchQuery): Promise<FileSearchResult> => {
    return (await repositories.get(ref)?.searchFiles(query)) ?? { files: [], truncated: false };
  });

  handle("repository:watch-files", (_event, ref: ProjectRef, paths: string[]): void => {
    repositories.get(ref)?.watchFiles(paths);
  });

  handle("repository:read-file", async (_event, ref: ProjectRef, filePath: string): Promise<FileContent> => {
    const repository = repositories.get(ref);
    if (!repository) {
      return { path: filePath, content: "", mtimeMs: 0, binary: false, tooLarge: false, error: notOpenMessage(store, ref) };
    }
    return repository.readFile(filePath);
  });

  handle("repository:log", async (_event, ref: ProjectRef, limit: number, search?: CommitSearch, skip?: number): Promise<GraphCommit[]> => {
    return (await repositories.get(ref)?.log(limit, search, skip)) ?? [];
  });

  handle("repository:commit-files", async (_event, ref: ProjectRef, sha: string, parent: string | undefined): Promise<FileChange[]> => {
    return (await repositories.get(ref)?.commitFiles(sha, parent)) ?? [];
  });

  handle(
    "repository:read-commit-file",
    async (
      _event,
      ref: ProjectRef,
      sha: string,
      parent: string | undefined,
      filePath: string,
      origPath: string | undefined,
    ): Promise<CommitFileContent> => {
      return (
        (await repositories.get(ref)?.readCommitFile(sha, parent, filePath, origPath)) ?? { original: MISSING_BLOB, modified: MISSING_BLOB }
      );
    },
  );

  handle(
    "repository:write-file",
    async (_event, ref: ProjectRef, filePath: string, content: string, expectedMtimeMs: number): Promise<FileWriteResult> => {
      const repository = repositories.get(ref);
      if (!repository) {
        return { ok: false, error: notOpenMessage(store, ref) };
      }
      return repository.writeFile(filePath, content, expectedMtimeMs);
    },
  );
}
