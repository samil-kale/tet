/**
 * What a name kept in TET's environment (src/main/store/environment.ts) may be, and why a row of the
 * Settings' Environment tab cannot be saved — one rule for the tab's marks and the store's refusal.
 * `ignoreCase` is the machine's: win32 takes `a` and `A` for one variable.
 */

import type { EnvEdit, EnvProfile, EnvProfileEdit } from "./types/environment";

/** A name a shell can export: letters, digits, underscores, not starting with a digit. */
export function isEnvName(name: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name);
}

/** A name as a machine compares it: the same key for `a` and `A` where it ignores case. */
export function envNameKey(name: string, ignoreCase: boolean): string {
  return ignoreCase ? name.toUpperCase() : name;
}

/** Names TET sets in a tab itself (`PATH` with its launcher dir, `TET_*` for the control channel):
 *  one kept in TET would replace the machine's whole PATH, or be overwritten. */
export function isReservedName(name: string): boolean {
  const upper = name.toUpperCase();
  return upper === "PATH" || upper.startsWith("TET_");
}

/** Why a name cannot be set — the Settings' Environment rows and a saved command's alike. */
export function reservedRefusal(name: string): string | undefined {
  return isReservedName(name) ? `${name} is TET's own to set in a tab (PATH, TET_*)` : undefined;
}

/** Why the row cannot be saved beside those before it, or undefined. */
export function envRowRefusal(row: EnvEdit, before: EnvEdit[], ignoreCase: boolean): string | undefined {
  const same = (name: string): string => envNameKey(name, ignoreCase);
  if (!isEnvName(row.name)) {
    return `${row.name || "A variable"} is not an environment variable name: letters, digits and _, not starting with a digit`;
  }
  const reserved = reservedRefusal(row.name);
  if (reserved) {
    return reserved;
  }
  if (before.some((other) => same(other.name) === same(row.name))) {
    return `${row.name} is there twice`;
  }
  if (row.from === undefined && !row.value) {
    return `${row.name} needs a value`;
  }
  return undefined;
}

/** A profile's name as two are compared: told apart by more than case, as `tet-ctl` takes it typed. */
export function profileNameKey(name: string): string {
  return name.trim().toLowerCase();
}

/** Why a profile cannot have the name beside those before it, or undefined. */
export function profileNameRefusal(name: string, before: string[]): string | undefined {
  if (profileNameKey(name) === "") {
    return "A profile needs a name";
  }
  return before.some((other) => profileNameKey(other) === profileNameKey(name)) ? `There are two profiles named ${name.trim()}` : undefined;
}

/** Why a profile stays, as its remove button and the store say it. */
export function usedBy(projects: string[]): string {
  return `${projects.join(", ")} ${projects.length === 1 ? "uses" : "use"} it`;
}

/** Why a profile cannot be removed, for its button and `tet-ctl` to say; undefined where it can. */
export function profileStaysBecause({ isDefault, projects }: Pick<EnvProfile, "isDefault" | "projects">): string | undefined {
  if (isDefault) {
    return "The default profile cannot be removed";
  }
  return projects.length > 0 ? `Cannot be removed: ${usedBy(projects)}` : undefined;
}

/** The first refusal among the profiles' names and their rows, or undefined when all can be saved. */
export function envEditRefusal(profiles: EnvProfileEdit[], ignoreCase: boolean): string | undefined {
  for (const [index, { name, variables }] of profiles.entries()) {
    const before = profiles.slice(0, index).map((other) => other.name);
    const refusal =
      profileNameRefusal(name, before) ??
      variables.map((row, at) => envRowRefusal(row, variables.slice(0, at), ignoreCase)).find((found) => found !== undefined);
    if (refusal) {
      return refusal;
    }
  }
  return undefined;
}
