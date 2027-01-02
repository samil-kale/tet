import * as fs from "node:fs";
import * as path from "node:path";
import writeFileAtomic from "write-file-atomic";
import type { Platform } from "./platform";

/**
 * Shared by src/main/update/auto-update.ts, src/cli/tet-update.ts and the install scripts. One
 * archive per platform and architecture on the tag's GitHub Release (electron-builder.yml).
 * scripts/install.sh and scripts/install.ps1 keep their own copy of these names, as they run
 * before TET is on the machine: a change to a name updates them too.
 */

/** `<url>/latest` redirects to the newest tag; `<url>/download/v<version>/<asset>` is a file. */
export const RELEASES_URL = "https://github.com/samil-kale/tet/releases";

/** The archive name per electron-builder.yml's `artifactName`, or undefined where none is built. */
export function assetName(platform: Platform, arch: string): string | undefined {
  return arch === "x64" || arch === "arm64" ? `${platform.assetPrefix}-${arch}.${platform.assetExtension}` : undefined;
}

/** The folder an update replaces whole: the app bundle, else the executable's folder. */
export function installRoot(executable: string, platform: Platform): string {
  return platform.appBundle ? path.resolve(executable, "..", "..", "..") : path.dirname(executable);
}

/** An update complete beside the install root, prepared while TET runs: the quit only swaps them. */
export function preparedRoot(root: string): string {
  return `${root}.new`;
}

/** The inverse of `installRoot`. */
export function rootExecutable(root: string, platform: Platform): string {
  return path.join(root, ...platform.executableInRoot);
}

/** The install root inside an unpacked archive's entry: the bundle within it, else the entry. */
export function rootIn(entry: string, platform: Platform): string {
  return platform.appBundle ? path.join(entry, "TET.app") : entry;
}

export function resourcesDir(root: string, platform: Platform): string {
  return platform.appBundle ? path.join(root, "Contents", "Resources") : path.join(root, "resources");
}

/**
 * The update's outcome for the next start: written by src/cli/tet-update.ts, read and deleted by
 * auto-update.ts. `output` is what went wrong, for the log.
 */
export interface UpdateResult {
  version: string;
  ok: boolean;
  output: string;
}

/**
 * Holds the pid of the running src/cli/tet-update.ts: written by auto-update.ts as it starts the
 * updater, removed by the updater when done (`endUpdate`). While that process lives, a TET started
 * meanwhile defers its start (`deferStart`), or else leaves the update folder alone — the updater runs
 * from it — and reports its result only once written.
 */
export function updateLockPath(updateDir: string): string {
  return path.join(updateDir, "update.lock");
}

export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: alive, just not ours to signal.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Far past the updater's longest run (tet-update.ts's wait for TET to exit, then its retry
 *  windows). An older lock outlived its updater, killed before its `finally`, and its pid may since
 *  name another process, which would hold every later TET back. */
const UPDATER_MAX_LIFE_MS = 10 * 60_000;

/** The lock's pid while that process lives; a crashed updater's lock counts as none. */
export function runningUpdater(updateDir: string): number | undefined {
  const lockFile = updateLockPath(updateDir);
  let pid: number;
  try {
    if (Date.now() - fs.statSync(lockFile).mtimeMs > UPDATER_MAX_LIFE_MS) {
      return undefined;
    }
    pid = Number(fs.readFileSync(lockFile, "utf8"));
  } catch {
    return undefined;
  }
  return Number.isInteger(pid) && pid > 0 && processAlive(pid) ? pid : undefined;
}

/** The arguments of the start a running updater is to make once done, a JSON array. */
function deferredStartPath(updateDir: string): string {
  return path.join(updateDir, "start.json");
}

/**
 * Leaves starting TET with `args` to the running updater; false when there is none. Looked for a
 * second time once written: `endUpdate` removes the lock before it takes the start, so a lock still
 * there means the start will be taken. The updater is the newer version's: the file and this order
 * stay as they are.
 */
export function deferStart(updateDir: string, args: string[]): boolean {
  if (runningUpdater(updateDir) === undefined) {
    return false;
  }
  writeFileAtomic.sync(deferredStartPath(updateDir), JSON.stringify(args));
  if (runningUpdater(updateDir) !== undefined) {
    return true;
  }
  fs.rmSync(deferredStartPath(updateDir), { force: true });
  return false;
}

/** Removes this updater's lock and takes the start deferred to it: its arguments, undefined when there
 *  is none. */
export function endUpdate(updateDir: string): string[] | undefined {
  if (runningUpdater(updateDir) === process.pid) {
    fs.rmSync(updateLockPath(updateDir), { force: true });
  }
  const file = deferredStartPath(updateDir);
  try {
    const args = JSON.parse(fs.readFileSync(file, "utf8")) as string[];
    fs.rmSync(file, { force: true });
    return args;
  } catch {
    return undefined;
  }
}
