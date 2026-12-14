import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { AgentId } from "../../shared/types/agents";

/**
 * `~/.tet` on every platform, like the agents' `~/.claude`, `~/.codex`, `~/.pi`: settings,
 * projects and their data (project-dirs.ts), the agents' host setup (agentConfigDir), accounts,
 * logs, the tet-ctl launcher, updates.
 * Electron's `userData` keeps only Chromium's profile. One fixed path lets an sbx organization allow
 * TET's mounted folders with one rule (sbx-status.ts's readSbxBlockers) and keeps logs out of a
 * roaming Windows profile.
 * `--user-data-dir` (the tests' profile, main.ts) puts both in that folder.
 */
export function resolveDataRoot(userDataArg: string | undefined): string {
  return userDataArg ? path.resolve(userDataArg) : path.join(os.homedir(), ".tet");
}

/** Creates the data folder, for this account alone: it holds what is kept in the clear, and closing
 *  it covers a file written before `writeJson` set a mode. Throws when it cannot. */
export function prepareDataRoot(dataRoot: string): void {
  fs.mkdirSync(dataRoot, { recursive: true });
  fs.chmodSync(dataRoot, 0o700);
}

/** One agent's setup for its host tabs (AgentPaths.agentDir), the same for every project, so kept
 *  once. A sandboxed tab gets its own copy under its project (project-dirs.ts's sandboxDir). */
export function agentConfigDir(dataRoot: string, agentId: AgentId): string {
  return path.join(dataRoot, "config", agentId);
}

/** The contacts, their messages and media, and the linked WhatsApp account's keys (contacts/). Global
 *  and kept from every sandbox, as it holds the user's customers. */
export function contactsDir(dataRoot: string): string {
  return path.join(dataRoot, "contacts");
}
