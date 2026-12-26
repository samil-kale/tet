import * as path from "node:path";
import { after } from "node:test";
import { GitLoginStore } from "../../src/main/git/git-logins";
import { Repository } from "../../src/main/git/repository";
import { tempDir } from ".";

/** The Repositories to dispose after the file. */
export const opened: Repository[] = [];

/** A started Repository on `dir`, disposed after the file. `worktreeKeyOf` stands in for
 *  project-dirs.ts's: which worktrees TET made. */
export async function openRepository(
  dir: string,
  // The remotes are mostly folders, which take no login.
  logins = new GitLoginStore(tempDir("tet-logins-")),
  worktreeKeyOf: (worktreePath: string) => string | undefined = () => undefined,
): Promise<Repository> {
  const repository = new Repository(
    { ref: { projectId: path.basename(dir) }, path: dir, name: () => path.basename(dir) },
    worktreeKeyOf,
    logins,
    {
      onState: () => undefined,
      onNotice: () => undefined,
      onCommandsChanged: () => undefined,
      onFilesChanged: () => undefined,
      onFileChanged: () => undefined,
      onMissing: () => undefined,
    },
  );
  opened.push(repository);
  await repository.start();
  return repository;
}

after(() => Promise.all(opened.map((repository) => repository.dispose())));
