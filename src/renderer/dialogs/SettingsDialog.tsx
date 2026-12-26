import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { envNameKey } from "../../shared/env-rules";
import { errorMessage } from "../../shared/errors";
import { KEYBINDING_PRESETS } from "../../shared/keybinding-presets";
import { DEFAULT_PROMPTS, effectivePrompt } from "../../shared/prompts";
import { resolveTheme, schemeKind, themeKey, THEMES } from "../../shared/themes";
import { COLOR_SCHEMES, PROMPT_IDS, withSettings } from "../../shared/types/settings";
import type { AppInfo } from "../../shared/types/app";
import type { EnvProfileChange } from "../../shared/types/environment";
import type { ExplorerSortOrder } from "../../shared/types/files";
import type { AppSettings, ColorScheme, GitSettings, NotificationSettings, PromptId, SettingsEdits } from "../../shared/types/settings";
import { ActionLink } from "../ui/ActionLink";
import { confirm } from "../ui/Dialog";
import { DialogFrame, useSubmit } from "../ui/DialogFrame";
import { Dropdown } from "../ui/Dropdown";
import { Checkbox, DialogError, Field, FieldColumn, FieldGroup } from "../ui/Field";
import { RadioGroup } from "../ui/RadioGroup";
import { RestartNote } from "../ui/RestartNote";
import { useAgents } from "../ui/use-agents";
import { useBusy } from "../ui/use-busy";
import { useTextContextMenu } from "../ui/use-text-context-menu";
import { PLATFORM } from "../platform";
import { firstMark } from "../ui/RowSection";
import { SHORTCUTS, shortcutLabel } from "../shortcuts";
import { changedInUse, EnvProfiles, firstProfileMark, profileEdits, profileMarks, profileRows, type ProfileRow } from "./EnvProfiles";
import { ProviderAccounts } from "./ProviderAccounts";
import { SuggesterList } from "./SuggesterList";
import { ChannelSettings } from "./ChannelSettings";

interface SettingsDialogProps {
  /** The tab it opens on, where a view sends the user to one; the first otherwise. */
  tab?: SettingsTab;
  /** The projects whose agents' homes Save changed (`EnvSaveResult`), once the dialog is closed. */
  onHomesSaved: (changes: EnvProfileChange[]) => void;
  onClose: () => void;
}

export type SettingsTab = "general" | "notifications" | "files" | "git" | "accounts" | "prompts" | "environment" | "contacts" | "info";

/** The dialog opens on the first. */
const TABS: { id: SettingsTab; label: string }[] = [
  { id: "general", label: "General" },
  { id: "notifications", label: "Notifications" },
  { id: "files", label: "Files" },
  { id: "git", label: "Git" },
  { id: "accounts", label: "Accounts" },
  { id: "prompts", label: "Prompts" },
  { id: "environment", label: "Environment" },
  { id: "contacts", label: "Contacts" },
  { id: "info", label: "Info" },
];

const COLOR_SCHEME_LABELS: Record<ColorScheme, string> = {
  system: "System",
  light: "Light",
  dark: "Dark",
};

const PROMPT_LABELS: Record<PromptId, string> = {
  commitMessage: "Commit message",
  handover: "Session handover",
  conflicts: "Send conflicts to agent",
  issue: "Send issue to agent",
  changeRequest: "Pull/merge request",
  changeRequestTab: "Send pull/merge request to agent",
  contact: "Send contact to agent",
  contactMessage: "Send contact message to agent",
  contactIssue: "Create issue from contact message",
};

/** The Prompts tab's entry beside the prompts: the agents and models every background prompt is asked with. */
const MODEL_SELECTION = "modelSelection";
const MODEL_SELECTION_LABEL = "Model selection";

/** The notices in the window of the project's pull and merge requests (change-requests/watch.ts). */
const CHANGE_REQUEST_SWITCHES: { key: keyof NotificationSettings; label: string }[] = [
  { key: "changeRequestOpened", label: "New - someone opened one, or marked one ready" },
  { key: "changeRequestFailed", label: "Failed - the checks or pipeline of one of yours failed" },
];

const NOTIFICATION_SWITCHES: { key: keyof NotificationSettings; label: string }[] = [
  { key: "finished", label: "Finished - the turn ended" },
  { key: "waiting", label: "Permission or question - the agent waits for an answer" },
  // Not live: its hook is in the agent's host setup only when on, redone on a change (HostSetups),
  // so it reaches tabs started afterwards (AgentPaths.idleReminder).
  { key: "idleReminder", label: "Idle - no new prompt for a while (Claude Code only)" },
];

/** What is checked to begin with. */
const GIT_SWITCHES: { label: string; switches: { key: keyof GitSettings; label: string }[] }[] = [
  {
    label: "Defaults for commits",
    switches: [
      { key: "checkNewChanges", label: "Check new changes for the next commit" },
      { key: "pushOnCommit", label: "Also push when committing" },
    ],
  },
  {
    label: "Defaults for renaming and deleting",
    switches: [
      { key: "renameBranchOnRemote", label: "Also rename branch on the remote" },
      { key: "deleteBranchOnRemote", label: "Also delete branch on the remote" },
      { key: "deleteTagOnRemote", label: "Also delete tag on the remote" },
      { key: "deleteWorktreeOnRemote", label: "Also delete worktree on the remote" },
    ],
  },
  {
    label: "Defaults for pull and merge requests",
    switches: [
      { key: "autoMergeChangeRequest", label: "Set pull/merge requests to auto-merge" },
      { key: "squashChangeRequest", label: "Squash pull/merge requests on auto-merge" },
      { key: "draftChangeRequest", label: "Open pull/merge requests as draft" },
      { key: "approveChangeRequest", label: "Approve merge requests on creation (GitLab only)" },
      { key: "deleteSourceBranchChangeRequest", label: "Delete source branch on merge (GitLab only)" },
    ],
  },
];

/**
 * `foldersNestsFiles` is left out: without file nesting it sorts like `default`. A hand-written
 * settings.json can still hold it.
 */
const SORT_ORDERS: { value: ExplorerSortOrder; label: string }[] = [
  { value: "default", label: "Default" },
  { value: "mixed", label: "Mixed" },
  { value: "filesFirst", label: "Files first" },
  { value: "type", label: "Type" },
  { value: "modified", label: "Modified" },
];

const INFO_ROWS: { key: keyof AppInfo; label: string }[] = [
  { key: "version", label: "TET" },
  { key: "electron", label: "Electron" },
  { key: "chromium", label: "Chromium" },
  { key: "node", label: "Node" },
  { key: "os", label: "Platform" },
];

/**
 * Everything TET keeps about itself, not a repository. Not in Dialog.tsx: it asks nothing, edits its
 * own copy and writes on Save; Cancel and Escape drop the edits, but for the Accounts tab, which
 * adds and removes an account at once, and the Contacts tab, which signs in and out of email and links
 * and unlinks WhatsApp at once. A setting reaches an agent through `AgentPaths` at `AgentHost.prepare`,
 * once per agent (HostSetups), as does the color theme. Deliberately not in here: the tab marks.
 */
export function SettingsDialog({ tab: openedOn, onHomesSaved, onClose }: SettingsDialogProps) {
  const [tab, setTab] = useState<SettingsTab>(openedOn ?? TABS[0].id);
  /** An account is being added or removed (`ProviderAccounts`). */
  const [addingAccount, setAddingAccount] = useState(false);
  /** A channel is being signed in or out of, linked or unlinked (`ChannelSettings`), and whether
   *  WhatsApp waits for a code or the chats. */
  const [changingChannel, setChangingChannel] = useState(false);
  const [waitingForWhatsApp, setWaitingForWhatsApp] = useState(false);
  /** What the Contacts tab refuses of what was typed (`MailSettings`' days). */
  const [contactsMark, setContactsMark] = useState<string | undefined>(undefined);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [promptId, setPromptId] = useState<PromptId | typeof MODEL_SELECTION>(MODEL_SELECTION);
  /** What Save writes: the keys the dialog touched, and no others. tet-ctl may set another one
   *  while the dialog stands open, and Save must not take it back (settings.ts's patch). */
  const edits = useRef<SettingsEdits>({});
  const [profiles, setProfiles] = useState<ProfileRow[]>([]);
  /** The Environment tab's shown profile, by its row's id. */
  const [shownProfile, setShownProfile] = useState<string | undefined>(undefined);
  /** Save writes the tab only once it was touched. */
  const profilesEdited = useRef(false);
  /** What a Save of the profiles left to apply. */
  const homesToApply = useRef<EnvProfileChange[]>([]);
  /** How many of the Prompts tab's model listings are underway, on the header's bar
   *  (`SuggesterList`'s `hold`): one per agent. */
  const [listingModels, setListingModels] = useState(0);
  const agents = useAgents();
  const holdListing = useCallback((held: boolean): void => setListingModels((count) => count + (held ? 1 : -1)), []);

  /** The settings as opened, on the header's bar; what could not be read stands in their place
   *  (`DialogError`), as the SBX Settings's does. */
  const { busy: loading, run: load } = useBusy(true);
  const [loadFailed, setLoadFailed] = useState<string | undefined>(undefined);
  useEffect(() => {
    void load(() =>
      Promise.all([
        window.tet.settings.get().then(setSettings),
        // Cannot change while the process runs.
        window.tet.app.info().then(setInfo),
        window.tet.env.list().then((list) => setProfiles(profileRows(list))),
      ]),
    ).catch((error: unknown) => setLoadFailed(errorMessage(error)));
  }, [load]);

  /** The Environment tab if touched, then the settings.json write — last, since it applies at once
   *  (the theme among it) and Cancel could not take it back after a later write refused. */
  const {
    busy: saving,
    refused,
    submit: save,
    changing,
  } = useSubmit(
    async () => {
      if (profilesEdited.current && settings) {
        const saved = await window.tet.env.save(profileEdits(profiles), settings.environment.encryptValues);
        if (!saved.ok) {
          return saved.error;
        }
        homesToApply.current = saved.homesToApply;
        profilesEdited.current = false;
      }
      if (Object.keys(edits.current).length > 0) {
        await window.tet.settings.patch(edits.current);
      }
      return undefined;
    },
    () => {
      onClose();
      void askToApply();
    },
  );

  /** Asked after closing: both are saved either way, Cancel only waits for the next start. */
  const askToApply = async (): Promise<void> => {
    if (chosenKind !== shownKind) {
      await confirm({
        title: "Restart TET",
        message: `Restart TET now to switch to the ${chosenKind} theme?`,
        detail: "This ends every tab in every project. Otherwise it applies at the next start.",
        confirmLabel: "Restart",
        // Never settles: the question stays up, its bar running, until the restart ends the window.
        submit: () => {
          window.tet.app.restart();
          return new Promise(() => {});
        },
      });
    }
    if (homesToApply.current.length > 0) {
      onHomesSaved(homesToApply.current);
    }
  };

  /** Edits the shown copy and records the change for Save. */
  const edit = changing((change: SettingsEdits): void => {
    edits.current = withSettings(edits.current, change);
    setSettings((current) => (current ? withSettings(current, change) : current));
  });

  // The kind shown now, and the one Save asks for — "system" resolved by the OS now (Electron's
  // prefers-color-scheme follows nativeTheme, which theme.ts's currentTheme reads).
  const shownKind = resolveTheme(document.documentElement.dataset.theme).kind;
  const scheme = settings?.general.colorScheme ?? "system";
  const chosenKind = schemeKind(scheme, window.matchMedia("(prefers-color-scheme: dark)").matches);

  /** TET's own text is stored as "", as in settings.ts; the reset button reads that. */
  const applyPrompt = (id: PromptId, text: string): void =>
    edit({ prompts: { texts: { [id]: text === DEFAULT_PROMPTS[id] ? "" : text } } });
  const promptTextMenu = useTextContextMenu((text) => {
    if (promptId !== MODEL_SELECTION) {
      applyPrompt(promptId, text);
    }
  });

  const editProfiles = changing((change: (rows: ProfileRow[]) => ProfileRow[]): void => {
    profilesEdited.current = true;
    setProfiles(change);
  });
  /** Saved with the profiles, whose variables it rewrites (`env.save`), never through `edits`. */
  const editEncryption = changing((encryptValues: boolean): void => {
    profilesEdited.current = true;
    setSettings((current) => (current ? { ...current, environment: { encryptValues } } : current));
  });

  const marks = useMemo(() => profileMarks(profiles), [profiles]);
  const envBlocked = firstMark([...marks.values()].map(firstProfileMark));
  const blocked = envBlocked ?? contactsMark;
  const tabs = useMemo(
    () =>
      TABS.map((entry) =>
        entry.id === "environment" ? { ...entry, mark: envBlocked } : entry.id === "contacts" ? { ...entry, mark: contactsMark } : entry,
      ),
    [envBlocked, contactsMark],
  );

  // Nothing of it shown while it could not be read.
  const shown = loadFailed === undefined ? tab : undefined;
  // Live within one kind only: an agent gets light or dark when its tab starts (settings-access.ts's
  // applyTheme).
  const kindSwitched = settings !== null && chosenKind !== shownKind;
  // A running tab takes a variable up once it restarts (pty.ts's buildEnv), all but an agent's home,
  // which is asked about (`askToApply`).
  const nameKey = (name: string): string => envNameKey(name, PLATFORM.envNamesIgnoreCase);
  const homeKeys = agents.flatMap(({ homeEnv }) => (homeEnv === undefined ? [] : [nameKey(homeEnv)]));
  const envRestart = changedInUse(profiles).some((name) => !homeKeys.includes(nameKey(name)));

  return (
    <DialogFrame
      header={{ tabs, active: tab, onSelect: setTab }}
      busy={saving || loading || listingModels > 0 || addingAccount || changingChannel || waitingForWhatsApp}
      // Loading and listing the models only read, and WhatsApp's waits end on their own: Cancel stays
      // open meanwhile.
      locked={saving || addingAccount || changingChannel}
      error={refused}
      message={
        (kindSwitched || envRestart) && (
          <>
            {kindSwitched && <span className="restart-note">Switching between light and dark applies after TET is restarted.</span>}
            {kindSwitched && envRestart && " "}
            {envRestart && <RestartNote />}
          </>
        )
      }
      className="settings-dialog app-settings-dialog tall"
      onCancel={onClose}
      primary={{ label: "Save", blocked, disabled: loading || loadFailed !== undefined, run: () => void save() }}
    >
      {loadFailed !== undefined && <DialogError message={loadFailed} />}
      {/* Once read, as every tab of settings: an edit before would be saved but not shown. */}
      {shown === "general" && settings && (
        <>
          <FieldGroup label="Color scheme">
            <RadioGroup
              value={scheme}
              onChange={(colorScheme) => edit({ general: { colorScheme } })}
              options={COLOR_SCHEMES.map((option) => ({ value: option, label: COLOR_SCHEME_LABELS[option] }))}
            />
          </FieldGroup>
          <Field label={chosenKind === "dark" ? "Dark theme" : "Light theme"}>
            <Dropdown
              value={resolveTheme(settings.general[themeKey(chosenKind)], chosenKind).id}
              onChange={(id) => edit({ general: { [themeKey(chosenKind)]: id } })}
              options={THEMES.filter((theme) => theme.kind === chosenKind).map((theme) => ({
                value: theme.id,
                label: theme.label,
              }))}
            />
          </Field>
          <FieldGroup label="Window">
            <Checkbox
              label="Gradient background"
              checked={settings.general.backgroundGradient}
              onChange={(backgroundGradient) => edit({ general: { backgroundGradient } })}
            />
          </FieldGroup>
          {/* No restart caveat: Save holds or lets go of the computer's sleep at once (settings-access.ts). */}
          <FieldGroup label="Power">
            <Checkbox
              label="Keep the computer awake while an agent works"
              checked={settings.general.keepAwake}
              onChange={(keepAwake) => edit({ general: { keepAwake } })}
            />
          </FieldGroup>
        </>
      )}
      {shown === "notifications" && settings && (
        <>
          <FieldGroup label="Desktop notifications for agent activity">
            {NOTIFICATION_SWITCHES.map(({ key, label }) => (
              <Checkbox
                key={key}
                label={label}
                checked={settings.notifications[key]}
                onChange={(next) => edit({ notifications: { [key]: next } })}
              />
            ))}
          </FieldGroup>
          {/* No restart caveat: hooks report every turn, and the notification reads the settings as they
              stand on arrival (session-manager's `notification`). */}
          <FieldGroup label="Notifications for pull and merge requests">
            {CHANGE_REQUEST_SWITCHES.map(({ key, label }) => (
              <Checkbox
                key={key}
                label={label}
                checked={settings.notifications[key]}
                onChange={(next) => edit({ notifications: { [key]: next } })}
              />
            ))}
          </FieldGroup>
        </>
      )}
      {shown === "files" && settings && (
        <>
          <FieldGroup label="Explorer settings">
            <Checkbox
              label="Hide what git ignores too"
              checked={settings.files.excludeGitIgnore}
              onChange={(next) => edit({ files: { excludeGitIgnore: next } })}
            />
            <Checkbox
              label="Compact single-child folders"
              checked={settings.files.compactFolders}
              onChange={(next) => edit({ files: { compactFolders: next } })}
            />
          </FieldGroup>
          <Field label="Explorer sort order">
            <Dropdown value={settings.files.sortOrder} onChange={(order) => edit({ files: { sortOrder: order } })} options={SORT_ORDERS} />
          </Field>
          <Field label="Editor keybindings">
            <Dropdown
              value={settings.files.editorKeybindingPreset}
              onChange={(id) => edit({ files: { editorKeybindingPreset: id } })}
              options={KEYBINDING_PRESETS.map((preset) => ({ value: preset.id, label: preset.label }))}
            />
          </Field>
        </>
      )}
      {shown === "git" &&
        settings &&
        GIT_SWITCHES.map(({ label: group, switches }) => (
          <FieldGroup key={group} label={group}>
            {switches.map(({ key, label }) => (
              <Checkbox key={key} label={label} checked={settings.git[key]} onChange={(next) => edit({ git: { [key]: next } })} />
            ))}
          </FieldGroup>
        ))}
      {shown === "accounts" && <ProviderAccounts onBusy={setAddingAccount} />}
      {shown === "prompts" && settings && (
        <div className="master-detail">
          <div className="master-list">
            <div
              className={`list-row master-row${promptId === MODEL_SELECTION ? " active" : ""}`}
              title={MODEL_SELECTION_LABEL}
              onClick={() => setPromptId(MODEL_SELECTION)}
            >
              <span className="list-main">
                <span className="list-label">{MODEL_SELECTION_LABEL}</span>
              </span>
            </div>
            {PROMPT_IDS.map((id) => (
              <div
                key={id}
                className={`list-row master-row${id === promptId ? " active" : ""}`}
                title={PROMPT_LABELS[id]}
                onClick={() => setPromptId(id)}
              >
                <span className="list-main">
                  <span className="list-label">{PROMPT_LABELS[id]}</span>
                </span>
              </div>
            ))}
          </div>
          <FieldColumn fill>
            {/* For the prompts TET asks in the background (commit message, pull/merge request); a handover's and an issue's go to the tab they open. */}
            {promptId === MODEL_SELECTION ? (
              <SuggesterList
                value={settings.prompts.commitSuggesters}
                onChange={(suggesters) => edit({ prompts: { commitSuggesters: suggesters } })}
                hold={holdListing}
              />
            ) : (
              <Field
                label="Prompt text"
                action={
                  <ActionLink disabled={settings.prompts.texts[promptId] === ""} onClick={() => applyPrompt(promptId, "")}>
                    Reset to Default
                  </ActionLink>
                }
              >
                {/* Always the text the agent gets, never a placeholder. Read when the suggestion is
                  asked for, so it applies on Save. */}
                <textarea
                  className="settings-prompt"
                  spellCheck={false}
                  value={effectivePrompt(settings.prompts.texts, promptId)}
                  onChange={(event) => applyPrompt(promptId, event.target.value)}
                  onContextMenu={promptTextMenu.onContextMenu}
                />
                {promptTextMenu.menu}
              </Field>
            )}
          </FieldColumn>
        </div>
      )}
      {shown === "environment" && settings && (
        <EnvProfiles
          profiles={profiles}
          marks={marks}
          shownId={shownProfile}
          onShow={setShownProfile}
          onChange={editProfiles}
          encryptValues={settings.environment.encryptValues}
          onEncryptValues={editEncryption}
        />
      )}
      {shown === "contacts" && settings && (
        <ChannelSettings
          newSenderDays={settings.contacts.newSenderDays}
          onNewSenderDays={(newSenderDays) => edit({ contacts: { newSenderDays } })}
          onMark={setContactsMark}
          onBusy={setChangingChannel}
          onWaiting={setWaitingForWhatsApp}
        />
      )}
      {shown === "info" && info && (
        <div className="settings-info-columns">
          <FieldGroup label="Versions">
            {INFO_ROWS.map(({ key, label }) => (
              <div key={key} className="settings-info-row">
                <span>{label}</span>
                <span>{info[key]}</span>
              </div>
            ))}
          </FieldGroup>
          <FieldGroup label="Shortcuts">
            {SHORTCUTS.map(({ id, description }) => (
              <div key={id} className="settings-info-row">
                <span>{shortcutLabel(id)}</span>
                <span>{description}</span>
              </div>
            ))}
          </FieldGroup>
        </div>
      )}
    </DialogFrame>
  );
}
