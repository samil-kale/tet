import { NO_COLOR } from "../../shared/ctl";
import { isEnvName, profileStaysBecause, reservedRefusal } from "../../shared/env-rules";
import type { EnvProfile, EnvProfileEdit } from "../../shared/types/environment";
import { LABEL_COLORS } from "../../shared/types/project";
import { homeEnvOf } from "../agents";
import { machineName } from "../store/env-names";
import { PROFILE_DELETED } from "../store/environment";
import {
  callerRef,
  ControlError,
  list,
  oneOf,
  optionalText,
  profileByName,
  refusable,
  requireConfirm,
  text,
  type Caller,
  type ControlDeps,
  type HandlersOf,
} from "./ctl-verb";

/** `profiles` with the one of `profileId` edited; throws where it was deleted meanwhile. */
function edited(profiles: EnvProfileEdit[], profileId: string, edit: (profile: EnvProfileEdit) => EnvProfileEdit): EnvProfileEdit[] {
  if (!profiles.some(({ id }) => id === profileId)) {
    throw new Error(PROFILE_DELETED);
  }
  return profiles.map((profile) => (profile.id === profileId ? edit(profile) : profile));
}

/** The variables' value reaches only tabs started afterwards, the caller's own not; an agent's home waits
 *  for its profile to be applied, or TET's restart. */
function savedVariables(names: string[]): { restartRequired: boolean; appRestartRequired: boolean } {
  return { restartRequired: true, appRestartRequired: names.some((name) => homeEnvOf(name) !== undefined) };
}

/** Why none of the names can be kept in a profile. */
function refuseNames(names: string[]): void {
  const invalid = names.find((name) => !isEnvName(name));
  if (invalid) {
    throw new ControlError("bad_args", `not an environment variable name: ${invalid}`);
  }
  const reserved = names.map(reservedRefusal).find((refusal) => refusal !== undefined);
  if (reserved) {
    throw new ControlError("bad_args", reserved);
  }
}

/** The variable of that name in the profile, as the machine compares names. */
function variableOf(profile: EnvProfile, name: string): EnvProfile["variables"][number] | undefined {
  return profile.variables.find((variable) => machineName(variable.name) === machineName(name));
}

function unknownVariable(profile: EnvProfile, name: string): ControlError {
  return new ControlError("not_found", `TET keeps no environment variable named ${name} in the profile ${profile.name}`);
}

/** The environment verbs: the variables of a profile, never their values, and the profiles themselves. */
export function envVerbs(deps: ControlDeps): HandlersOf<"env-"> {
  /** The environment profile the caller's project runs in, none while it is sandboxed; the default for a
   *  caller without a project. */
  const appliedProfile = (caller: Caller): EnvProfile | undefined => {
    const project = caller.projectId === undefined ? undefined : deps.store.get(caller.projectId);
    return project?.sandboxed ? undefined : deps.environment.profile(project?.envProfile);
  };

  /** The profile `--profile` names, else the caller's (appliedProfile). */
  const profileFrom = (args: Record<string, unknown>, caller: Caller): EnvProfile => {
    const name = optionalText(args, "profile");
    if (name !== undefined) {
      return profileByName(deps, name);
    }
    const applied = appliedProfile(caller);
    if (!applied) {
      throw new ControlError("bad_args", "the project runs in no environment profile while SBX is enabled: pass --profile <name>");
    }
    return applied;
  };

  /** The profile a verb is about. */
  const named = (args: Record<string, unknown>): EnvProfile => profileByName(deps, text(args, "profile", "profile name"));

  return {
    "env-request": async (args, caller, _at, gone) => {
      const names = list(args, "names").filter((name) => name !== "");
      if (names.length === 0) {
        throw new ControlError("bad_args", "missing variable names: env-request NAME [NAME...]");
      }
      refuseNames(names);
      // Once per variable as the machine counts them: on win32 `a` and `A` are one.
      const unique = names.filter((name, index) => names.findIndex((other) => machineName(other) === machineName(name)) === index);
      const { id: profileId } = profileFrom(args, caller);
      const saved = await deps.envRequests.ask({ ref: callerRef(caller), tabId: caller.tabId, profileId, names: unique }, gone);
      return { result: saved === undefined ? { cancelled: true } : { saved, ...savedVariables(saved) } };
    },

    "env-list": (args, caller) => ({ result: profileFrom(args, caller).variables }),

    "env-profiles-list": (_args, caller) => {
      const applied = appliedProfile(caller);
      return {
        result: deps.environment.profiles().map(({ id, name, color, isDefault, variables, projects }) => ({
          id,
          name,
          color,
          variables: variables.map((variable) => variable.name),
          projects,
          default: isDefault,
          applied: id === applied?.id,
        })),
      };
    },

    "env-profiles-add": async (args) => {
      const name = text(args, "name", "profile name").trim();
      const color = args.color === undefined ? undefined : oneOf(args, "color", "color", LABEL_COLORS);
      await refusable(() => deps.environment.change((profiles) => [...profiles, { name, color, isDefault: false, variables: [] }]));
      return { result: { added: name } };
    },

    "env-profiles-update": async (args) => {
      const profile = named(args);
      const name = optionalText(args, "name")?.trim();
      const color = args.color === undefined ? undefined : oneOf(args, "color", "color", [...LABEL_COLORS, NO_COLOR]);
      if (name === undefined && color === undefined && args.default !== true) {
        throw new ControlError("bad_args", "nothing to change: pass --name, --color or --default");
      }
      const update = (edit: EnvProfileEdit): EnvProfileEdit => ({
        ...edit,
        ...(name !== undefined && { name }),
        ...(color !== undefined && { color: color === NO_COLOR ? undefined : color }),
      });
      await refusable(() =>
        deps.environment.change((profiles) => {
          const updated = edited(profiles, profile.id, update);
          return args.default === true ? updated.map((edit) => ({ ...edit, isDefault: edit.id === profile.id })) : updated;
        }),
      );
      return { result: { updated: name ?? profile.name } };
    },

    "env-profiles-remove": async (args) => {
      const profile = named(args);
      const stays = profileStaysBecause(profile);
      if (stays !== undefined) {
        throw new ControlError("bad_args", stays);
      }
      requireConfirm(args, `removing ${profile.name} deletes its variables for good.`);
      await refusable(() => deps.environment.change((profiles) => profiles.filter(({ id }) => id !== profile.id)));
      return { result: { removed: profile.name } };
    },

    "env-copy": async (args, caller) => {
      const name = text(args, "name", "variable name");
      const source = profileByName(deps, text(args, "from", "profile: pass --from <profile> (see env-profiles-list)"));
      const profile = profileFrom(args, caller);
      const stored = variableOf(source, name);
      if (!stored) {
        throw unknownVariable(source, name);
      }
      const as = optionalText(args, "as") ?? stored.name;
      refuseNames([as]);
      if (variableOf(profile, as)) {
        throw new ControlError("bad_args", `${as} is in the profile ${profile.name} already`);
      }
      requireConfirm(args, `copying ${stored.name} hands its value to every project in ${profile.name}.`);
      const copy = { name: as, from: stored.name, fromProfile: source.id };
      await refusable(() =>
        deps.environment.change((profiles) => edited(profiles, profile.id, (edit) => ({ ...edit, variables: [...edit.variables, copy] }))),
      );
      return { result: { copied: as, ...savedVariables([as]) } };
    },

    "env-remove": async (args, caller) => {
      const name = text(args, "name", "variable name");
      const profile = profileFrom(args, caller);
      const stored = variableOf(profile, name);
      if (!stored) {
        throw unknownVariable(profile, name);
      }
      requireConfirm(args, `removing ${stored.name} deletes its value in ${profile.name} for good.`);
      // Gone meanwhile.
      if (!(await deps.environment.remove(profile.id, name))) {
        throw unknownVariable(profile, name);
      }
      return { result: { removed: name } };
    },
  };
}
