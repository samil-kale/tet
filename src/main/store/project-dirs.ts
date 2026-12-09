import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import type { AgentId } from "../../shared/types/agents";
import { projectRef, type Project, type ProjectRef } from "../../shared/types/project";
import type { TrackedKind } from "../../shared/types/providers";
import type { LinkKind } from "../../shared/types/terminals";
import { onDisk, relativeInside } from "../util/path-inside";

/**
 * Everything TET keeps of a project, in one folder of its data folder (data-root.ts), ordered by
 * what it holds:
 *
 * ```
 * projects/<id>/                   id: `tet.id` in the repository's git config
 *   archive.json                   the sessions kept archived, per repository and worktree (archive.ts)
 *   issues-seen.json               what the issue tabs showed, and since when others count unread (tracked-seen.ts)
 *   issue-sessions.json            the session linked to each issue, in the repository or a worktree (session-links.ts)
 *   change-requests-seen.json      the same of the change request tabs, and whose checks they showed failed
 *   change-request-sessions.json   the session linked to each change request (session-links.ts)
 *   chat-sessions.json             the session linked to each WhatsApp contact, by TET's id of it
 *   drops/                         pasted or dropped content without a path, for host tabs
 *   sandboxes/                     what the sandboxes mount, and nothing else of ~/.tet
 *     repository/<agent>/          the repository's sandbox of the agent
 *       sessions/                  the host side of the agent's session mounts
 *       handovers/                 another agent's session a tab takes over, copied (handOver)
 *       drops/                     pasted or dropped content without a path, for its tabs
 *     <key>/<agent>/               a worktree's
 *   worktrees/<key>/               a git worktree TET made; the key never changes
 * ```
 *
 * A host tab's setup is the same for every project and lies once in `config/<agent>/`
 * (data-root.ts's agentConfigDir); only a sandbox, which sees nothing but its own folder, needs its
 * copy here.
 *
 * Never anything a sandbox must not see (settings, tokens, SBX settings): an organization governing
 * sbx allows the whole folder with one rule (sbx-status.ts's readSbxBlockers). `archive.json` and the
 * seen and session files of issues and change requests are its files, session ids and issue and
 * change request numbers with timestamps alone.
 */
export function projectsDir(dataRoot: string): string {
  return path.join(dataRoot, "projects");
}

export function projectDir(dataRoot: string, projectId: string): string {
  return path.join(projectsDir(dataRoot), projectId);
}

/** The project's archived session ids (archive.ts). */
export function archiveFile(dataRoot: string, projectId: string): string {
  return path.join(projectDir(dataRoot, projectId), "archive.json");
}

/** What the tabs of each kind showed is kept in. */
const SEEN_FILE_NAMES: Record<TrackedKind, string> = {
  issue: "issues-seen.json",
  "change-request": "change-requests-seen.json",
};

/** The sessions linked to those of each kind are kept in. */
const SESSION_FILE_NAMES: Record<LinkKind, string> = {
  issue: "issue-sessions.json",
  "change-request": "change-request-sessions.json",
  chat: "chat-sessions.json",
};

/** The project's issues or change requests as their tabs last showed them (tracked-seen.ts). */
export function seenFile(dataRoot: string, projectId: string, kind: TrackedKind): string {
  return path.join(projectDir(dataRoot, projectId), SEEN_FILE_NAMES[kind]);
}

/** The session linked to each of the project's issues, change requests or contacts (session-links.ts). */
export function sessionLinksFile(dataRoot: string, projectId: string, kind: LinkKind): string {
  return path.join(projectDir(dataRoot, projectId), SESSION_FILE_NAMES[kind]);
}

/** Where the project's host tabs keep pasted or dropped content without a path; its sandboxed tabs
 *  keep theirs in their agent's folder (sandboxDropsDir). */
export function dropsDir(dataRoot: string, projectId: string): string {
  return path.join(projectDir(dataRoot, projectId), "drops");
}

/** What the project's files call the repository or a worktree: "repository", or a worktree's key
 *  (8 hex digits, never that). Its sandbox folder, and its entries in archive.json and the
 *  session files. */
export function entryKeyOf(ref: ProjectRef): string {
  return ref.worktree ?? "repository";
}

/** The repository or worktree `entryKeyOf` names. */
export function refOfEntryKey(projectId: string, key: string): ProjectRef {
  return projectRef(projectId, key === "repository" ? undefined : key);
}

/** The repository's or a worktree's sandbox folders, one per agent: `sandboxes/repository/` or
 *  `sandboxes/<key>/`. */
function sandboxesDir(dataRoot: string, ref: ProjectRef): string {
  return path.join(projectDir(dataRoot, ref.projectId), "sandboxes", entryKeyOf(ref));
}

/** The git worktree TET made under `key`, in on-disk spelling like the paths git reports. */
export function worktreeDir(dataRoot: string, projectId: string, key: string): string {
  return path.join(projectsDirOnDisk(dataRoot), projectId, "worktrees", key);
}

/** Everything TET keeps of a worktree: its files and its sandbox folders. */
export function worktreeFolders(dataRoot: string, projectId: string, key: string): string[] {
  return [worktreeDir(dataRoot, projectId, key), sandboxesDir(dataRoot, { projectId, worktree: key })];
}

/** The folder the repository's or a worktree's terminals and git commands run in. */
export function projectRefPath(dataRoot: string, project: Project, ref: ProjectRef): string {
  return ref.worktree === undefined ? project.path : worktreeDir(dataRoot, project.id, ref.worktree);
}

/** One agent's folder for its sandboxed tabs in the repository or a worktree, the one TET folder
 *  its sandbox mounts. */
export function sandboxDir(dataRoot: string, ref: ProjectRef, agentId: AgentId): string {
  return path.join(sandboxesDir(dataRoot, ref), agentId);
}

/** The host side of an agent's session mounts (AgentSandbox.sessions): inside its sandbox folder
 *  (sandboxDir), which sbx-mounts.ts mounts whole. */
export function sandboxSessionDir(agentDir: string): string {
  return path.join(agentDir, "sessions");
}

/** Where a sandboxed tab finds another agent's session it takes over, copied into the same
 *  mounted folder: that agent's own store is out of the sandbox's sight. */
export function sandboxHandoverDir(agentDir: string, from: string, sessionId: string): string {
  return path.join(agentDir, "handovers", `${from}-${sessionId}`);
}

/** Where a sandboxed tab's pasted or dropped content without a path is written, in the same mounted
 *  folder; a host tab's goes to dropsDir. */
export function sandboxDropsDir(agentDir: string): string {
  return path.join(agentDir, "drops");
}

/** Every agent folder (sandboxDir) the project's sandboxes have, the repository's and its
 *  worktrees'. */
export function sandboxDirsOf(dataRoot: string, projectId: string): string[] {
  const folders = (dir: string): string[] => {
    try {
      return fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => path.join(dir, entry.name));
    } catch {
      return [];
    }
  };
  return folders(path.join(projectDir(dataRoot, projectId), "sandboxes")).flatMap(folders);
}

/** A key no worktree of the project has: 8 hex digits, short enough for a path and a sandbox name. */
export function newWorktreeKey(dataRoot: string, projectId: string): string {
  for (;;) {
    const key = crypto.randomBytes(4).toString("hex");
    if (!worktreeFolders(dataRoot, projectId, key).some((folder) => fs.existsSync(folder))) {
      return key;
    }
  }
}

/** The keys of the worktrees TET made for the project that are still there. */
export function ownedWorktreeKeys(dataRoot: string, projectId: string): string[] {
  const worktrees = path.join(projectDir(dataRoot, projectId), "worktrees");
  let keys: string[];
  try {
    keys = fs.readdirSync(worktrees);
  } catch {
    return [];
  }
  return keys.filter((key) => fs.existsSync(path.join(worktrees, key, ".git")));
}

/**
 * The key of a worktree TET made for the project, from its path as git reports it; undefined for any
 * other. A path comparison alone: `Repository.emit` asks it on every refresh.
 */
export function worktreeKeyOf(dataRoot: string, projectId: string, worktreePath: string): string | undefined {
  const inside = relativeInside(path.join(projectsDirOnDisk(dataRoot), projectId, "worktrees"), worktreePath);
  return inside && !inside.includes(path.sep) ? inside : undefined;
}

/** `projectsDir` in on-disk spelling per data folder: created and resolved once, as worktreeKeyOf
 *  runs on every refresh. */
const projectsOnDisk = new Map<string, string>();

function projectsDirOnDisk(dataRoot: string): string {
  let folder = projectsOnDisk.get(dataRoot);
  if (folder === undefined) {
    fs.mkdirSync(projectsDir(dataRoot), { recursive: true });
    folder = onDisk(projectsDir(dataRoot));
    projectsOnDisk.set(dataRoot, folder);
  }
  return folder;
}
