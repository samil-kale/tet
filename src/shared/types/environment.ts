import type { ActionDone, ActionRefused } from "./action";
import type { LabelColor, ProjectRef } from "./project";

/**
 * A set of environment variables kept in TET. Every project runs in one (`Project.envProfile`), but
 * one with SBX enabled in none, and none takes anything from another. The default is what a newly
 * added project gets.
 */
export interface EnvProfile {
  id: string;
  name: string;
  /** What the names of its projects are drawn in; absent is the list's own foreground. */
  color?: LabelColor;
  isDefault: boolean;
  variables: EnvVarInfo[];
  /** The names of the projects running in it: it is not deleted under them. */
  projects: string[];
}

/** The profile of that id; the default where there is none. */
export function profileOf<P extends Pick<EnvProfile, "id" | "isDefault">>(profiles: P[], profileId: string | undefined): P | undefined {
  return profiles.find((profile) => profile.id === profileId) ?? profiles.find((profile) => profile.isDefault);
}

/** A variable TET sets in every tab it starts in a project of its profile, over the machine's own.
 *  Its value is kept main-side (environment.ts). */
export interface EnvVarInfo {
  name: string;
  /** TET's own environment has it too — set on this machine (setx, a shell profile); TET's value
   *  replaces it in its tabs. */
  overridesMachine: boolean;
}

/** What TET tells the user of variables it keeps that the machine sets too: at start, in the dialog
 *  that saved them, over their row in the Settings. */
export function overridesMachineNote(names: string[]): string {
  return `${names.join(", ")} ${names.length === 1 ? "is" : "are"} set on this machine too; TET's value replaces it in the tabs it starts.`;
}

/** What `env-request` puts in front of the user: one row per variable. */
export interface EnvRequest {
  id: number;
  /** The asking tab, for the notification to name and open. */
  ref?: ProjectRef;
  tabId?: string;
  /** The profile the answer is kept in. */
  profile: string;
  /** `stored`: the dialog replaces its value. */
  variables: (EnvVarInfo & { stored: boolean })[];
}

/** What the dialog answers per row, as typed; null for Cancel. */
export interface EnvAnswer {
  name: string;
  value: string;
}

/** A row of the Settings' Environment tab on Save: `from` names the stored variable it shows (so a
 *  renamed one keeps its value), one of the profile `fromProfile` where the row was added from
 *  another; an absent `value` keeps the stored one. */
export interface EnvEdit {
  name: string;
  from?: string;
  fromProfile?: string;
  value?: string;
}

/** A project and the profile it is to run in: another one, or its own, whose homes changed
 *  (`homesToApply`). */
export interface EnvProfileChange {
  projectId: string;
  project: string;
  profileId: string;
}

/** What is left to apply, or why it could not save. */
export type EnvSaveResult = (ActionDone & { homesToApply: EnvProfileChange[] }) | ActionRefused;

/** One just added has no `id` yet. */
export interface EnvProfileEdit {
  id?: string;
  name: string;
  color?: LabelColor;
  isDefault: boolean;
  variables: EnvEdit[];
}
