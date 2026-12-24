import type { ControlSettingKey } from "../../shared/ctl";
import { KEYBINDING_PRESETS } from "../../shared/keybinding-presets";
import { ownValue } from "../../shared/own-value";
import { THEMES, themeKey } from "../../shared/themes";
import type { SuggesterEntry } from "../../shared/types/agents";
import { EXPLORER_SORT_ORDERS } from "../../shared/types/files";
import {
  COLOR_SCHEMES,
  GIT_SETTING_IDS,
  isNewSenderDays,
  NEW_SENDER_DAYS,
  NOTIFICATION_IDS,
  PROMPT_IDS,
  type SettingsEdits,
} from "../../shared/types/settings";
import {
  agentById,
  ControlError,
  list,
  onOff,
  oneOf,
  repositoryOf,
  text,
  type Caller,
  type ControlDeps,
  type HandlersOf,
  type RefFrom,
} from "./ctl-verb";

/** Saves what `settings-set` was given for one key; answers whether that waits for a restart. `args`
 *  holds the one value given as `value`, `values` all of them. */
type Setter = (args: Record<string, unknown>, values: string[], caller: Caller) => boolean | Promise<boolean>;

/** A setter for each of `ids`, under their path in `settings-get`'s answer. */
function each<Prefix extends string, Id extends string>(
  prefix: Prefix,
  ids: readonly Id[],
  setter: (id: Id) => Setter,
): Record<`${Prefix}.${Id}`, Setter> {
  return Object.fromEntries(ids.map((id) => [`${prefix}.${id}`, setter(id)])) as Record<`${Prefix}.${Id}`, Setter>;
}

/**
 * The settings verbs that read and write them: `settings-get`, and `settings-set` with a setter per key
 * (`CONTROL_SETTINGS`). `refFrom` is the server's lookup of the repository or worktree a verb acts on
 * (resolveCallerRef).
 */
export function settingsVerbs(deps: ControlDeps, refFrom: RefFrom): HandlersOf<"settings-"> {
  const { settings } = deps;

  /** Saved, and shown or read at once (settings-access.ts): `patch`'s own answer is a theme's alone. */
  const save = (edits: SettingsEdits): false => {
    settings.patch(edits);
    return false;
  };

  const theme =
    (kind: "dark" | "light"): Setter =>
    (args) => {
      const id = text(args, "value", "theme id");
      // The store keeps any string and silently falls back (settings.ts); refuse it here instead.
      const found = THEMES.find((candidate) => candidate.id === id);
      if (!found) {
        throw new ControlError("bad_args", `unknown theme: ${id} (see themes-list)`);
      }
      if (found.kind !== kind) {
        throw new ControlError("bad_args", `${id} is a ${found.kind} theme: set general.${themeKey(found.kind)}`);
      }
      // Shown at once if the window is in that kind. The answer is for the agent to relay; restarting
      // is the user's call.
      return settings.patch({ general: { [themeKey(kind)]: id } });
    };

  const setCommitSuggesters: Setter = async (args, picked, caller) => {
    if (picked.length === 0) {
      throw new ControlError("bad_args", "missing suggesters");
    }
    const { ref } = refFrom(args, caller);
    const cwd = repositoryOf(deps, ref).at.path;
    const entries: SuggesterEntry[] = [];
    for (const pick of picked) {
      // An agent id has no "=": the first one parts it from the model, which may hold any.
      const at = pick.indexOf("=");
      const agent = agentById(deps, at < 0 ? pick : pick.slice(0, at));
      const model = at < 0 ? "" : pick.slice(at + 1);
      if (!agent.ask) {
        throw new ControlError("bad_args", `${agent.id} cannot suggest a commit message`);
      }
      if (entries.some((entry) => entry.agentId === agent.id)) {
        throw new ControlError("bad_args", `agent named twice: ${agent.id}`);
      }
      // Listed where the caller's commit prompt would list them, which also says a missing agent.
      const { models, error } = await deps.askModels(agent, cwd, ref.projectId);
      if (error !== undefined) {
        throw new ControlError("bad_args", error);
      }
      // Refused rather than stored: the settings' dialog would put the default in its place.
      if (model !== "" && !models.some((candidate) => candidate.id === model)) {
        const known = models.map((candidate) => candidate.id).join(", ");
        throw new ControlError("bad_args", `unknown ${agent.displayName} model: ${model} (known: ${known})`);
      }
      entries.push({ agentId: agent.id, model, enabled: true });
    }
    // The agents left out stay after them, switched off, with the model they had.
    const saved = settings.get().prompts.commitSuggesters;
    const others = deps.agents
      .filter((agent) => agent.ask && agent.install && !entries.some((entry) => entry.agentId === agent.id))
      .map((agent) => ({ agentId: agent.id, model: saved.find((entry) => entry.agentId === agent.id)?.model ?? "", enabled: false }));
    return save({ prompts: { commitSuggesters: [...entries, ...others] } });
  };

  const setters: Record<ControlSettingKey, Setter> = {
    // A kind the window is not drawn in waits for a restart (settings-access.ts's applyTheme).
    "general.colorScheme": (args) => settings.patch({ general: { colorScheme: oneOf(args, "value", "color scheme", COLOR_SCHEMES) } }),
    "general.darkTheme": theme("dark"),
    "general.lightTheme": theme("light"),
    "general.backgroundGradient": (args) => save({ general: { backgroundGradient: onOff(args, "value") } }),
    "general.keepAwake": (args) => save({ general: { keepAwake: onOff(args, "value") } }),
    ...each("notifications", NOTIFICATION_IDS, (id) => (args) => {
      save({ notifications: { [id]: onOff(args, "value") } });
      // Only the idle reminder is set up with a tab (AgentPaths); the others act on the next report.
      return id === "idleReminder";
    }),
    ...each("files", ["excludeGitIgnore", "compactFolders"], (id) => (args) => save({ files: { [id]: onOff(args, "value") } })),
    "files.sortOrder": (args) => save({ files: { sortOrder: oneOf(args, "value", "sort order", EXPLORER_SORT_ORDERS) } }),
    "files.editorKeybindingPreset": (args) => {
      const id = text(args, "value", "keybinding preset id");
      // The store keeps any string and the editor falls back (settings.ts); refuse it here instead.
      if (!KEYBINDING_PRESETS.some((preset) => preset.id === id)) {
        throw new ControlError("bad_args", `unknown keybinding preset: ${id} (see keybinding-presets-list)`);
      }
      save({ files: { editorKeybindingPreset: id } });
      // An editor reads its keybindings once, when it is made (editor-views.ts's editorSetup).
      return true;
    },
    ...each("git", GIT_SETTING_IDS, (id) => (args) => save({ git: { [id]: onOff(args, "value") } })),
    // No text resets: "" means TET's own prompt, read by ipc/repository.ts when asking.
    ...each("prompts.texts", PROMPT_IDS, (id) => (_args, values) => save({ prompts: { texts: { [id]: values[0] ?? "" } } })),
    "prompts.commitSuggesters": setCommitSuggesters,
    "contacts.newSenderDays": (args) => {
      const typed = text(args, "value", "days");
      const days = Number(typed);
      if (!isNewSenderDays(days)) {
        throw new ControlError(
          "bad_args",
          `newSenderDays takes whole days from ${NEW_SENDER_DAYS.min} to ${NEW_SENDER_DAYS.max}: ${typed}`,
        );
      }
      return save({ contacts: { newSenderDays: days } });
    },
  };

  return {
    "settings-get": () => ({ result: settings.get() }),

    "settings-set": async (args, caller) => {
      const key = text(args, "key", "setting");
      const setter = ownValue<Setter>(setters, key);
      if (!setter) {
        throw new ControlError("bad_args", `no setting to set: ${key} (see tet-ctl help settings-set)`);
      }
      const values = list(args, "value");
      if (values.length > 1 && key !== "prompts.commitSuggesters") {
        throw new ControlError("bad_args", `${key} takes one value`);
      }
      return { result: { saved: true, restartRequired: await setter({ ...args, value: values[0] }, values, caller) } };
    },
  };
}
