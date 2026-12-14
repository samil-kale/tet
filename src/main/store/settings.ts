import * as path from "node:path";
import { DEFAULT_THEME_IDS, type ThemeKind } from "../../shared/themes";
import { DEFAULT_PROMPTS } from "../../shared/prompts";
import { EXPLORER_SORT_ORDERS } from "../../shared/types/files";
import { COLOR_SCHEMES, NEW_SENDER_DAYS, PROMPT_IDS, withSettings } from "../../shared/types/settings";
import type { SuggesterEntry } from "../../shared/types/agents";
import type {
  AppSettings,
  ContactsSettings,
  FilesSettings,
  GeneralSettings,
  PromptSettings,
  PromptTexts,
  SettingsEdits,
} from "../../shared/types/settings";
import { isRecord, readJson, recordOf, writeJson } from "../util/json-file";

const DEFAULTS: AppSettings = {
  general: {
    colorScheme: "system",
    darkTheme: DEFAULT_THEME_IDS.dark,
    lightTheme: DEFAULT_THEME_IDS.light,
    backgroundGradient: true,
    keepAwake: true,
  },
  notifications: {
    finished: true,
    waiting: true,
    idleReminder: false,
    changeRequestOpened: true,
    changeRequestFailed: true,
  },
  files: {
    editorKeybindingPreset: "vscode",
    excludeGitIgnore: false,
    compactFolders: true,
    sortOrder: "default",
  },
  git: {
    checkNewChanges: false,
    pushOnCommit: false,
    renameBranchOnRemote: false,
    deleteBranchOnRemote: false,
    deleteTagOnRemote: false,
    deleteWorktreeOnRemote: false,
    approveChangeRequest: false,
    autoMergeChangeRequest: false,
    squashChangeRequest: false,
    draftChangeRequest: false,
    deleteSourceBranchChangeRequest: false,
  },
  prompts: {
    texts: Object.fromEntries(PROMPT_IDS.map((id) => [id, ""])) as PromptTexts,
    commitSuggesters: [],
  },
  environment: {
    encryptValues: true,
  },
  contacts: {
    newSenderDays: 30,
  },
};

/** Reading and editing the settings, all either transport does with them: both take this rather
 *  than the store, so a change from `settings-set-*` reaches everything a change from the window's
 *  `settings:patch` does (settings-access.ts). `patch` returns whether a restart is still needed. */
export interface SettingsAccess {
  get(): AppSettings;
  patch(edits: SettingsEdits): boolean;
}

/**
 * The settings dialog's values in TET's data folder (data-root.ts). Written whole, read back
 * defensively: a key of the wrong type falls back to its default rather than reaching an agent as
 * `undefined`.
 */
export class SettingsStore {
  private readonly file: string;
  private settings: AppSettings = DEFAULTS;

  constructor(dataRoot: string) {
    this.file = path.join(dataRoot, "settings.json");
    this.load();
  }

  get(): AppSettings {
    return this.settings;
  }

  /**
   * Writes the settings `edits` names and leaves the rest as stored. The single place the merge
   * happens: a caller that read, changed and wrote the whole thing would take back whatever was
   * set between its read and its write. Throws when the file cannot be written, nothing changed.
   */
  patch(edits: SettingsEdits): void {
    this.save(withSettings(this.settings, edits));
  }

  private save(settings: AppSettings): void {
    const next = normalize(settings);
    // Renamed into place: `load` reads a half-written file as the defaults.
    writeJson(this.file, next);
    this.settings = next;
  }

  private load(): void {
    const parsed = readJson(this.file);
    if (isRecord(parsed)) {
      this.settings = normalize(parsed);
    }
  }
}

/** Every key as the store holds it, from the dialog or the file; a tab's object that isn't one
 *  takes its defaults whole. */
function normalize(stored: unknown): AppSettings {
  const value = recordOf(stored);
  return {
    // The Appearance tab's object, as kept before the tab became General. Read until 2027-03-04.
    general: general(recordOf(value.general ?? value.appearance)),
    notifications: switches(recordOf(value.notifications), DEFAULTS.notifications),
    files: files(recordOf(value.files)),
    git: switches(recordOf(value.git), DEFAULTS.git),
    prompts: prompts(recordOf(value.prompts)),
    environment: switches(recordOf(value.environment), DEFAULTS.environment),
    contacts: contacts(recordOf(value.contacts)),
  };
}

/** A count of days that is no whole number in range takes its default. */
function contacts(value: Record<string, unknown>): ContactsSettings {
  const days = value.newSenderDays;
  const valid = typeof days === "number" && Number.isInteger(days) && days >= NEW_SENDER_DAYS.min && days <= NEW_SENDER_DAYS.max;
  return { newSenderDays: valid ? days : DEFAULTS.contacts.newSenderDays };
}

function general(value: Record<string, unknown>): GeneralSettings {
  return {
    colorScheme: COLOR_SCHEMES.find((scheme) => scheme === value.colorScheme) ?? DEFAULTS.general.colorScheme,
    darkTheme: themeId(value.darkTheme, "dark"),
    lightTheme: themeId(value.lightTheme, "light"),
    backgroundGradient: typeof value.backgroundGradient === "boolean" ? value.backgroundGradient : DEFAULTS.general.backgroundGradient,
    keepAwake: typeof value.keepAwake === "boolean" ? value.keepAwake : DEFAULTS.general.keepAwake,
  };
}

/** A switch that isn't a boolean in the file takes its default. */
function switches<T extends object>(value: Record<string, unknown>, defaults: T): T {
  return Object.fromEntries(
    Object.entries(defaults).map(([id, fallback]) => [id, typeof value[id] === "boolean" ? value[id] : fallback]),
  ) as T;
}

function files(value: Record<string, unknown>): FilesSettings {
  const { excludeGitIgnore, compactFolders } = switches(value, {
    excludeGitIgnore: DEFAULTS.files.excludeGitIgnore,
    compactFolders: DEFAULTS.files.compactFolders,
  });
  return {
    editorKeybindingPreset: presetId(value.editorKeybindingPreset),
    excludeGitIgnore,
    compactFolders,
    sortOrder: EXPLORER_SORT_ORDERS.find((order) => order === value.sortOrder) ?? DEFAULTS.files.sortOrder,
  };
}

/** A non-string is the default; an unknown id is kept — the renderer falls back to VS Code's
 *  bindings for it. */
function presetId(value: unknown): string {
  return typeof value === "string" && value ? value : DEFAULTS.files.editorKeybindingPreset;
}

/** Likewise for a kind's theme: an unknown id is kept, and `currentTheme` falls back. */
function themeId(value: unknown, kind: ThemeKind): string {
  return typeof value === "string" && value ? value : DEFAULT_THEME_IDS[kind];
}

function prompts(value: Record<string, unknown>): PromptSettings {
  return { texts: promptTexts(recordOf(value.texts)), commitSuggesters: suggesters(value.commitSuggesters) };
}

/** An entry without an agent and a model, or naming an agent twice, is none; an agent or model no
 *  longer offered is left out or replaced where it is used (`suggestersFor`, `SuggesterList`). */
function suggesters(value: unknown): SuggesterEntry[] {
  const entries: SuggesterEntry[] = [];
  for (const entry of Array.isArray(value) ? value : []) {
    if (
      isRecord(entry) &&
      typeof entry.agentId === "string" &&
      entry.agentId !== "" &&
      typeof entry.model === "string" &&
      !entries.some((kept) => kept.agentId === entry.agentId)
    ) {
      entries.push({ agentId: entry.agentId, model: entry.model, enabled: entry.enabled !== false });
    }
  }
  return entries;
}

/**
 * A non-string, or TET's own default text verbatim, is stored as "", so a later improved default
 * still reaches the user (`effectivePrompt` fills it in).
 */
function promptTexts(texts: Record<string, unknown>): PromptTexts {
  return Object.fromEntries(
    PROMPT_IDS.map((id) => {
      const text = texts[id];
      return [id, typeof text === "string" && text !== DEFAULT_PROMPTS[id] ? text : ""];
    }),
  ) as PromptTexts;
}
