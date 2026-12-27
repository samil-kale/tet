import * as fs from "node:fs";
import * as path from "node:path";

/**
 * Where a linked worktree's or a submodule's git data lives, read off its `.git` file — no git
 * process: `gitDir` the file names, and for a worktree the `commonDir` its `commondir` points at
 * (the repository's `.git`). Undefined for a `.git` directory (the usual repository) or none.
 * Synchronous, for `ProjectStore.load` and the watcher setup.
 */
export function readLinkedGitDir(root: string): { gitDir: string; commonDir?: string } | undefined {
  let gitDir: string;
  try {
    const pointer = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(path.join(root, ".git"), "utf8"));
    if (!pointer) {
      return undefined;
    }
    gitDir = path.resolve(root, pointer[1]);
  } catch {
    return undefined;
  }
  try {
    return { gitDir, commonDir: path.resolve(gitDir, fs.readFileSync(path.join(gitDir, "commondir"), "utf8").trim()) };
  } catch {
    // A submodule: no common directory.
    return { gitDir };
  }
}

/** What `HEAD` names where the refs are a reftable, which alone holds the branch. */
export const REFTABLE_HEAD = ".invalid";

/** The branch a `HEAD` file's text names; undefined while detached, and where the refs are a reftable. */
export function headBranch(head: string): string | undefined {
  const branch = /^ref: refs\/heads\/(.+?)\s*$/m.exec(head)?.[1];
  return branch === REFTABLE_HEAD ? undefined : branch;
}

/** The branch a linked worktree has checked out; undefined while detached or unreadable.
 *  Synchronous, for the store's first frame and before a delete. */
export function readHeadBranch(root: string): string | undefined {
  const gitDir = readLinkedGitDir(root)?.gitDir;
  try {
    return headBranch(gitDir === undefined ? "" : fs.readFileSync(path.join(gitDir, "HEAD"), "utf8"));
  } catch {
    return undefined;
  }
}

/**
 * A linked worktree's repository, the folder holding the common `.git`; undefined otherwise. In
 * on-disk spelling, as `git rev-parse --show-toplevel` gives a project's path, so the two compare
 * as strings.
 */
export function readRepositoryPath(root: string): string | undefined {
  const commonDir = readLinkedGitDir(root)?.commonDir;
  if (commonDir === undefined) {
    return undefined;
  }
  try {
    return fs.realpathSync.native(path.dirname(commonDir));
  } catch {
    // The repository is gone, so this is no worktree either.
    return undefined;
  }
}

/**
 * `section.key` (no subsection) of the repository's own config file, as `git config --local --get`
 * reads it, without starting git: a linked worktree reads the repository's, includes are not
 * followed, the last value wins. Undefined where it has none; rejects where the file cannot be read
 * (the folder gone).
 */
export async function readLocalConfig(root: string, section: string, key: string): Promise<string | undefined> {
  const linked = readLinkedGitDir(root);
  const gitDir = linked ? (linked.commonDir ?? linked.gitDir) : path.join(root, ".git");
  return configValue(await fs.promises.readFile(path.join(gitDir, "config"), "utf8"), section, key);
}

/** As git parses the file: names without case, a subsection another section, quotes and backslash
 *  escapes in the value, `#` and `;` comments outside quotes. A key without `=` gives "". */
function configValue(text: string, section: string, key: string): string | undefined {
  let inSection = false;
  let value: string | undefined;
  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine.trim();
    const header = /^\[\s*([^\]\s"]+)\s*(?:"(?:[^"\\]|\\.)*"\s*)?\]/.exec(line);
    if (header) {
      inSection = header[1].toLowerCase() === section.toLowerCase() && !header[0].includes('"');
      line = line.slice(header[0].length).trim();
    }
    if (!inSection || line === "" || line.startsWith("#") || line.startsWith(";")) {
      continue;
    }
    const entry = /^([A-Za-z][A-Za-z0-9-]*)\s*(=(.*))?$/.exec(line);
    if (entry?.[1].toLowerCase() === key.toLowerCase()) {
      value = entry[2] === undefined ? "" : configString(entry[3]);
    }
  }
  return value;
}

/** A value's text: quotes dropped, escapes resolved, a comment outside quotes cut, the ends trimmed. */
function configString(raw: string): string {
  let out = "";
  let quoted = false;
  for (let index = 0; index < raw.length; index++) {
    const char = raw[index];
    if (char === "\\" && index + 1 < raw.length) {
      const next = raw[++index];
      out += next === "n" ? "\n" : next === "t" ? "\t" : next === "b" ? "\b" : next;
    } else if (char === '"') {
      quoted = !quoted;
    } else if (!quoted && (char === "#" || char === ";")) {
      break;
    } else {
      out += char;
    }
  }
  return out.trim();
}
