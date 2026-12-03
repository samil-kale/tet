import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { errorMessage } from "../../shared/errors";
import { profileOf } from "../../shared/types/environment";
import { LABEL_COLORS } from "../../shared/types/project";
import type { LabelColor } from "../../shared/types/project";
import type { EnvAnswer, EnvEdit, EnvProfile, EnvProfileEdit, EnvVarInfo } from "../../shared/types/environment";
import { envEditRefusal, usedBy } from "../../shared/env-rules";
import { machineName, machineSets } from "./env-names";
import { hasStrings, writeJson } from "../util/json-file";
import { PLATFORM } from "../util/host-platform";
import { logError } from "../util/error-log";
import { seal, unseal } from "../util/sealed";

/** The profile there is from the start. */
export const START_PROFILE = "standard";

/** What the file holds: the variable plus its value, in the clear (`text`) or encrypted by the OS and
 *  base64-wrapped (`sealed`). */
type StoredVar = { name: string } & ({ text: string; sealed?: undefined } | { sealed: string; text?: undefined });

/** The variable as the renderer and `env-list` may see it — every field but the value. */
function toInfo(entry: StoredVar): EnvVarInfo {
  return { name: entry.name, overridesMachine: machineSets(entry.name) };
}

function isStoredVar(entry: unknown): entry is StoredVar {
  return hasStrings(entry, "name", "text") || hasStrings(entry, "name", "sealed");
}

/** The row's value; undefined when it was sealed under a keychain this machine no longer has. */
async function valueOf(entry: StoredVar): Promise<string | undefined> {
  if (entry.text !== undefined) {
    return entry.text;
  }
  const value = await unseal(entry.sealed);
  if (value === undefined) {
    logError(`could not decrypt the environment variable ${entry.name}`);
  }
  return value;
}

/** Throws where the OS offers no encryption, saying what the user can do about it. */
async function sealed(entry: StoredVar): Promise<StoredVar> {
  if (entry.text === undefined) {
    return entry;
  }
  try {
    return { name: entry.name, sealed: await seal(entry.text) };
  } catch (error) {
    throw new Error(`${errorMessage(error)}. Untick "Encrypt stored values" in the Settings' Environment tab to keep them in the clear`, {
      cause: error,
    });
  }
}

/** A value that cannot be decrypted stays sealed, to be replaced: never lost for the switch. */
async function inTheClear(entry: StoredVar): Promise<StoredVar> {
  const text = await valueOf(entry);
  return text === undefined || entry.text !== undefined ? entry : { name: entry.name, text };
}

/** Every row as `encryptValues` keeps it; a row already so is the same object. */
function stored(variables: StoredVar[], encryptValues: boolean): Promise<StoredVar[]> {
  return Promise.all(variables.map(encryptValues ? sealed : inTheClear));
}

/** A profile as read: its rows understood, and the rest kept verbatim for the next write. */
interface StoredProfile {
  id: string;
  name: string;
  color?: LabelColor;
  isDefault: boolean;
  variables: StoredVar[];
  others: unknown[];
}

/** The file as read: its profiles, exactly one the default, and the rest kept verbatim. */
interface Contents {
  profiles: StoredProfile[];
  others: unknown[];
}

function newProfile(id: string, name: string): StoredProfile {
  return { id, name, isDefault: false, variables: [], others: [] };
}

function isStoredProfile(entry: unknown): entry is { id: string; name: string; color?: unknown; default?: unknown; variables: unknown[] } {
  return hasStrings(entry, "id", "name") && Array.isArray(entry.variables);
}

/** `profile` with the variables `added`, which replace those of their names: never two rows. By the
 *  machine's rule: on win32 `gitlab_token` would be a second GITLAB_TOKEN in every tab. */
function withVariables(profile: StoredProfile, added: StoredVar[]): StoredProfile {
  const names = new Set(added.map((variable) => machineName(variable.name)));
  const kept = profile.variables.filter((variable) => !names.has(machineName(variable.name)));
  return { ...profile, variables: [...kept, ...added] };
}

/** The file's list as its profiles. There is always one, and the first is the default where none is
 *  marked. */
function contentsOf(parsed: unknown[]): Contents {
  const profiles = parsed.filter(isStoredProfile).map((entry): StoredProfile => ({
    id: entry.id,
    name: entry.name,
    color: LABEL_COLORS.find((candidate) => candidate === entry.color),
    isDefault: entry.default === true,
    variables: entry.variables.filter(isStoredVar),
    others: entry.variables.filter((variable) => !isStoredVar(variable)),
  }));
  // A file from before the profiles is a list of variables, taken for the start profile's and kept
  // there by the next write. Goes on 2027-06-01.
  const rows = parsed.filter(isStoredVar);
  if ((rows.length > 0 || profiles.length === 0) && !profiles.some((profile) => profile.id === START_PROFILE)) {
    profiles.unshift(newProfile(START_PROFILE, "Standard"));
  }
  const standing = profiles.find((profile) => profile.isDefault) ?? profiles[0];
  return {
    profiles: profiles.map((profile) => ({
      ...(profile.id === START_PROFILE ? withVariables(profile, rows) : profile),
      isDefault: profile === standing,
    })),
    others: parsed.filter((entry) => !isStoredProfile(entry) && !isStoredVar(entry)),
  };
}

/** A change of a profile that is gone. */
export const PROFILE_DELETED = "The profile was deleted meanwhile";

/** The profile a change is about; throws where it was deleted since, so it never lands in another. */
function storedProfile({ profiles }: Contents, profileId: string): StoredProfile {
  const profile = profiles.find((candidate) => candidate.id === profileId);
  if (!profile) {
    throw new Error(PROFILE_DELETED);
  }
  return profile;
}

function withProfile(contents: Contents, changed: StoredProfile): Contents {
  return { ...contents, profiles: contents.profiles.map((profile) => (profile.id === changed.id ? changed : profile)) };
}

/** The profile as the Settings' tab saves one nothing was edited of. */
function uneditedProfile({ id, name, color, isDefault, variables }: StoredProfile): EnvProfileEdit {
  return { id, name, color, isDefault, variables: variables.map((variable) => ({ name: variable.name, from: variable.name })) };
}

/** A row of the Settings' tab as the profile then holds it. */
function editedRow(row: EnvEdit, profile: StoredProfile, contents: Contents): StoredVar {
  if (row.value !== undefined) {
    return { name: row.name, text: row.value };
  }
  const { variables } = row.fromProfile === undefined ? profile : storedProfile(contents, row.fromProfile);
  const kept = variables.find((variable) => variable.name === row.from);
  if (!kept) {
    throw new Error(`${row.name} has no value: it was deleted meanwhile`);
  }
  return { ...kept, name: row.name };
}

/**
 * The environment variables TET sets in the tabs it starts (pty.ts's `TerminalEnv.stored`), in
 * profiles (`EnvProfile`), a project's tabs taking its own (projects.ts's projectVariables): encrypted or in the clear
 * as the Environment tab says (`encryptValues`), and set over what the machine sets itself, said in a
 * notice. A value leaves this class only into a tab's environment and the agents TET asks itself, an
 * agent's home (homes.ts) also to what reads its sessions; the renderer and `tet-ctl` never see one. A
 * running tab takes them up only when restarted, the asking one too (`restartRequired`), and a home
 * only where its project's profile is applied (`setProjectEnvProfile`) or TET restarted
 * (`appRestartRequired`). None in a sandbox, whose side neither admits the verbs nor mentions them
 * (`ControlSide.admits`).
 *
 * Read from the file on every call, never held: the file is small, and what changed it from outside
 * is neither hidden nor overwritten. A file that cannot be read is written over by nothing — every
 * change refuses, naming it — and a row not understood (a newer shape) is kept as it is. Changes run
 * one at a time (`serial`): encrypting lies between a change's read and its write.
 */
export class EnvStore {
  private readonly file: string;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    dataRoot: string,
    /** The Environment tab's checkbox (EnvironmentSettings), read at each change. */
    private readonly encryptValues: () => boolean,
    /** The names of the projects running in the profile, read at each use. */
    private readonly projectsOf: (profileId: string) => string[],
    /** Told after every write. */
    private readonly changed: () => void,
  ) {
    this.file = path.join(dataRoot, "environment.json");
  }

  /** The start profile alone when the file cannot be read; every change says why. */
  profiles(): EnvProfile[] {
    return this.readable().profiles.map(({ id, name, color, isDefault, variables }) => ({
      id,
      name,
      ...(color && { color }),
      isDefault,
      variables: variables.map(toInfo),
      projects: this.projectsOf(id),
    }));
  }

  /** There always is one (`profileOf`). */
  profile(profileId?: string): EnvProfile {
    return profileOf(this.profiles(), profileId)!;
  }

  /** Every value of the profile (`profile`), for a tab's start; one that cannot be decrypted is left out. */
  async values(profileId?: string): Promise<Record<string, string>> {
    const { variables } = profileOf(this.readable().profiles, profileId)!;
    const entries = await Promise.all(
      variables.map(async (entry): Promise<[string, string | undefined]> => [entry.name, await valueOf(entry)]),
    );
    return Object.fromEntries(entries.filter((entry): entry is [string, string] => entry[1] !== undefined));
  }

  /** Adds the variables to the profile, or replaces what is stored under their names there. */
  set(profileId: string, variables: EnvAnswer[]): Promise<void> {
    return this.serial(async () => {
      const contents = this.read();
      const added = variables.map((variable): StoredVar => ({ name: variable.name, text: variable.value }));
      const profile = withVariables(storedProfile(contents, profileId), added);
      this.write(withProfile(contents, { ...profile, variables: await stored(profile.variables, this.encryptValues()) }));
    });
  }

  /**
   * The Settings' Environment tab on Save: every profile there is, as edited, and every variable of
   * each — a row without a new value keeps its stored one, even renamed, or takes a copy of another
   * profile's (`fromProfile`); one left out is deleted, as a profile is — all kept as `encryptValues`
   * says. Throws before changing anything, naming the first row it cannot take (envEditRefusal), a
   * profile deleted under its projects, or where the OS offers no encryption.
   */
  edit(edits: EnvProfileEdit[], encryptValues: boolean): Promise<void> {
    return this.serial(() => this.replace(this.read(), edits, encryptValues));
  }

  /** One change of the profiles as they stand, refused as `edit` refuses it: `change` gets them as the
   *  Settings' tab would save them unedited. */
  change(change: (profiles: EnvProfileEdit[]) => EnvProfileEdit[]): Promise<void> {
    return this.serial(() => {
      const contents = this.read();
      return this.replace(contents, change(contents.profiles.map(uneditedProfile)), this.encryptValues());
    });
  }

  /** False when there was nothing under the name in the profile. */
  remove(profileId: string, name: string): Promise<boolean> {
    return this.serial(() => {
      const contents = this.read();
      const profile = storedProfile(contents, profileId);
      const variables = profile.variables.filter((variable) => machineName(variable.name) !== machineName(name));
      if (variables.length === profile.variables.length) {
        return false;
      }
      this.write(withProfile(contents, { ...profile, variables }));
      return true;
    });
  }

  /** At TET's start, what the file holds brought to the checkbox, written only if that changes a row.
   *  Where it cannot be, the values stay as they are and still reach the tabs. */
  applyEncryption(): Promise<void> {
    return this.serial(async () => {
      const contents = this.read();
      const profiles = await Promise.all(
        contents.profiles.map(async (profile) => ({ ...profile, variables: await stored(profile.variables, this.encryptValues()) })),
      );
      const changed = profiles.some((profile, index) =>
        profile.variables.some((variable, at) => variable !== contents.profiles[index].variables[at]),
      );
      if (changed) {
        this.write({ ...contents, profiles });
      }
    }).catch((error: unknown) => logError("could not apply the environment variables' encryption", error));
  }

  /** The profiles of `contents` as edited, kept as `encryptValues` says (`edit`). */
  private async replace(contents: Contents, edits: EnvProfileEdit[], encryptValues: boolean): Promise<void> {
    const refusal = envEditRefusal(edits, PLATFORM.envNamesIgnoreCase);
    if (refusal) {
      throw new Error(refusal);
    }
    if (edits.filter((edit) => edit.isDefault).length !== 1) {
      throw new Error("Exactly one profile is the default");
    }
    const profiles = await Promise.all(
      edits.map(async (edit): Promise<StoredProfile> => {
        const profile = edit.id === undefined ? newProfile(randomUUID(), "") : storedProfile(contents, edit.id);
        const variables = edit.variables.map((row) => editedRow(row, profile, contents));
        return {
          ...profile,
          name: edit.name.trim(),
          color: edit.color,
          isDefault: edit.isDefault,
          variables: await stored(variables, encryptValues),
        };
      }),
    );
    // Right before the write: a project may have been given one of them meanwhile.
    for (const { id, name } of contents.profiles.filter((profile) => !profiles.some((kept) => kept.id === profile.id))) {
      const projects = this.projectsOf(id);
      if (projects.length > 0) {
        throw new Error(`${name} cannot be deleted: ${usedBy(projects)}`);
      }
    }
    this.write({ ...contents, profiles });
  }

  private serial<T>(change: () => T | Promise<T>): Promise<T> {
    const turn = this.queue.then(change);
    this.queue = turn.catch(() => undefined);
    return turn;
  }

  /** No file yet is no variables; one that is not a JSON list throws, so nothing writes over it. */
  private read(): Contents {
    let text: string;
    try {
      text = fs.readFileSync(this.file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return contentsOf([]);
      }
      throw new Error(`${this.file} cannot be read: ${errorMessage(error)}`, { cause: error });
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = undefined;
    }
    if (!Array.isArray(parsed)) {
      throw new Error(`${this.file} is not a list of environment variables; fix or delete it`);
    }
    return contentsOf(parsed);
  }

  private readable(): Contents {
    try {
      return this.read();
    } catch (error) {
      logError("could not read the environment variables", error);
      return contentsOf([]);
    }
  }

  private write({ profiles, others }: Contents): void {
    const rows = profiles.map(({ id, name, color, isDefault, variables, others: kept }) => ({
      id,
      name,
      color,
      ...(isDefault && { default: true }),
      variables: [...kept, ...variables],
    }));
    // Renamed into place: never half a file for `read` to refuse.
    writeJson(this.file, [...others, ...rows]);
    this.changed();
  }
}
