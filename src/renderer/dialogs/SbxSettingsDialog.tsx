import { useEffect, useMemo, useRef, useState, type SetStateAction } from "react";
import { errorMessage } from "../../shared/errors";
import { EMPTY_SBX_SETTINGS, EMPTY_SBX_SKILLS, SBX_MCP_NEEDS_AUTH } from "../../shared/types/sbx";
import type { Project } from "../../shared/types/project";
import type { SbxBlocker, SbxOption, SbxSkillsSource, SbxProjectSettings, SbxRegisteredMcp, SbxStoredLocal } from "../../shared/types/sbx";
import {
  SbxSettingsFields,
  fromSettings,
  needsRestart,
  saveBlocked,
  tabMarks,
  toSettings,
  toLocalSave,
  useSbxProblems,
  type FieldsState,
} from "./SbxSettingsFields";
import { SbxAccounts, accountMarks, fromAccounts, toAccountEdits, type AccountRow } from "./SbxAccounts";
import { DialogFrame, useSubmit } from "../ui/dialog/DialogFrame";
import { confirmed, refusal } from "../ui/dialog/Dialog";
import { RestartNote } from "../ui/dialog/RestartNote";
import { Checkbox, DialogError, FieldColumn, FieldGroup } from "../ui/dialog/Field";
import { useBusy } from "../ui/use-busy";
import { LandmarkIcon } from "../ui/icons";
import { firstMark, patched } from "../ui/dialog/RowSection";

interface SbxSettingsDialogProps {
  project: Project;
  onClose: () => void;
}

type Phase =
  | { kind: "checking" }
  | { kind: "not-installed" }
  | { kind: "signed-out" }
  | { kind: "initializing-policy" }
  | { kind: "ready"; organization?: string }
  | { kind: "blocked"; organization?: string; blockers: SbxBlocker[] }
  | { kind: "failed"; message: string };

type SbxSettingsTab = "general" | SbxOption;

/** Nothing kept on this machine; also the dialog's initial state. */
const EMPTY_STORED: SbxStoredLocal = { environment: [], skills: EMPTY_SBX_SKILLS, accountHost: undefined };

/** Split along the sections stored in tet.json, and the skills kept on this machine; the account, kept
 *  there too, is on Environment. */
const TABS: { id: SbxSettingsTab; label: string }[] = [
  { id: "general", label: "General" },
  { id: "skills", label: "Skills" },
  { id: "ports", label: "Ports" },
  { id: "paths", label: "Paths" },
  { id: "hosts", label: "Hosts" },
  { id: "mcp", label: "MCP" },
  { id: "environment", label: "Environment" },
  { id: "setup", label: "Setup" },
];

/**
 * Why a tab cannot be chosen, or `undefined`: only General applies while signed out, and only the
 * switch while SBX is disabled. Disabled rather than dropped, so the dialog keeps its shape and
 * says what is missing.
 */
function tabBlocked(id: SbxSettingsTab, signedIn: boolean, enabled: boolean): string | undefined {
  if (id === "general") {
    return undefined;
  }
  if (!signedIn) {
    return "Sign in to Docker first";
  }
  return enabled ? undefined : "Enable SBX sandboxing for this project first";
}

/**
 * The one dialog for sbx setup and configuration. On mount it checks: installed, then loads the
 * saved settings and the access tokens, then signed in (if not, General waits for a sign-in, with a
 * token or the browser, the other tabs disabled), then the machine-wide network policy, set to
 * "balanced" if needed (sbx-cli.ts's initSbxPolicy); each step shows in the `busy` bar. Installs
 * nothing: no command works on all three platforms. A policy not allowing what a sandboxed tab needs
 * (sbx-status.ts's readSbxBlockers) gets a wall instead of the fields, as under governance only the
 * organization can change that, with the account under it, as another account may be allowed.
 * The fields' state lives here, since Save builds `sbx:save-settings` from it.
 */
export function SbxSettingsDialog({ project, onClose }: SbxSettingsDialogProps) {
  const [enabled, setEnabled] = useState(false);
  /** No agent on this machine, so SBX cannot be disabled. Derived on every open. */
  const [locked, setLocked] = useState(false);
  const [state, setState] = useState<FieldsState>(() => fromSettings(EMPTY_SBX_SETTINGS, EMPTY_STORED));
  /** As opened, for whether the edits wait for a restart (needsRestart). */
  const [loaded, setLoaded] = useState<SbxProjectSettings>(EMPTY_SBX_SETTINGS);
  const [stored, setStored] = useState<SbxStoredLocal>(EMPTY_STORED);
  const [projectAccountHost, setProjectAccountHost] = useState<string | undefined>(undefined);
  const [sources, setSources] = useState<SbxSkillsSource[]>([]);
  const [accounts, setAccounts] = useState<AccountRow[]>([]);
  /** Who sbx says is signed in, however it happened. */
  const [signedInUser, setSignedInUser] = useState<string | undefined>(undefined);
  /** A sign-in, sign-out or "Check Again" running, and the check after it (`recheck`). */
  const { busy: rechecking, run: runRecheck } = useBusy();
  /** A token's sign-in running: `sbx login` switches the machine's account and the token is kept
   *  after it, whatever a kill cut short, so Cancel waits for it (`holding`). */
  const { busy: signingIn, run: runSignIn } = useBusy();
  /** `sbx logout` running: it is not killed, so Cancel waits for it (`holding`). */
  const { busy: signingOut, run: runSignOut } = useBusy();
  /** An MCP server's browser sign-in running: it waits on the user and kills cleanly, so Cancel
   *  stops it (`abort`). */
  const { busy: signingInMcp, run: runMcpSignIn } = useBusy();
  /** Why the browser's sign-in or the sign-out failed: no row to mark, so the button row says it. */
  const [accountError, setAccountError] = useState<string | undefined>(undefined);
  const [phase, setPhase] = useState<Phase>({ kind: "checking" });
  const [tab, setTab] = useState<SbxSettingsTab>(TABS[0].id);
  /** A Save registered a server that wants a sign-in: the dialog stays, on the MCP tab, for its link
   *  (`useSubmit`'s `onDone`). */
  const staysOpen = useRef(false);
  /** As `SbxMcpSection`'s `registered`: `null` until asked, `undefined` when sbx could not say. */
  const [mcpRegistered, setMcpRegistered] = useState<SbxRegisteredMcp[] | undefined | null>(null);
  const askMcp = (): void => void window.tet.sbx.mcpRegistered().then(setMcpRegistered);
  /** The saved settings and tokens are read once: a check after signing in keeps the edits. */
  const loadedOnce = useRef(false);

  /** Installed → saved settings → signed in → policy, on mount and "Check Again"; again after a
   *  sign-in or sign-out, as the policy and its blockers are the account's. One status call answers
   *  the first three; setting the policy asks again. */
  const setup = async (): Promise<void> => {
    if (!loadedOnce.current) {
      setPhase({ kind: "checking" });
    }
    try {
      // In parallel with the status: both re-read PATH, and joining a running call is free
      // (augmentAgentPath). This run reads the local value; the state lands next render.
      const [initialStatus, anyAgent] = await Promise.all([window.tet.sbx.status(project.id), window.tet.startup.anyAgentInstalled()]);
      const isLocked = !anyAgent;
      setLocked(isLocked);
      let status = initialStatus;
      if (!status.installed) {
        setPhase({ kind: "not-installed" });
        return;
      }
      if (status.failure) {
        setPhase({ kind: "failed", message: `SBX failed: ${status.failure}` });
        return;
      }
      if (!loadedOnce.current) {
        // Read after the check, so Save writes over what is on disk, not the mount-time defaults.
        const [settings, local, host, skillsSources, kept] = await Promise.all([
          window.tet.sbx.getSettings(project.id),
          window.tet.sbx.stored(project.id),
          window.tet.sbx.projectAccountHost(project.id),
          window.tet.sbx.skillsSources(),
          window.tet.sbx.accounts(),
        ]);
        setEnabled(isLocked || settings.enabled);
        setState(fromSettings(settings, local));
        setLoaded(settings);
        setStored(local);
        setProjectAccountHost(host);
        setSources(skillsSources);
        setAccounts(fromAccounts(kept));
        loadedOnce.current = true;
      }
      if (!status.signedIn) {
        setSignedInUser(undefined);
        setPhase({ kind: "signed-out" });
        setTab("general");
        return;
      }
      setSignedInUser(await window.tet.sbx.signedInUser());
      if (!status.policyInitialized) {
        setPhase({ kind: "initializing-policy" });
        if (!(await window.tet.sbx.initPolicy())) {
          setPhase({ kind: "failed", message: "Could not set up SBX's network policy." });
          return;
        }
        status = await window.tet.sbx.status(project.id);
      }
      if (status.blockers.length > 0) {
        setPhase({ kind: "blocked", organization: status.organization, blockers: status.blockers });
        return;
      }
      setPhase({ kind: "ready", organization: status.organization });
    } catch (error) {
      // The phase is the busy bar: a call that threw must not leave it running.
      setPhase({ kind: "failed", message: `SBX failed: ${errorMessage(error)}` });
      throw error;
    }
  };

  useEffect(() => {
    void setup();
    // Once; "Check Again" reruns it. `setup` is remade every render, so naming it would loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Stores the access tokens, then typed values, saves and applies the rows without a problem,
   *  the marked ones left out (sbx-settings.ts's saveProjectSbx); may remove the sandbox. What sbx
   *  refuses only then goes in the button row: the rows it is about may be on another tab, and
   *  their own marks say which (`tabMarks`). Not signed in, or blocked, only the tokens are saved. */
  const {
    busy: saving,
    refused,
    submit: save,
    changing,
  } = useSubmit(
    async () => {
      const tokensRefused = refusal(await window.tet.sbx.saveAccounts(toAccountEdits(accounts)));
      if (tokensRefused !== undefined) {
        return tokensRefused;
      }
      if (phase.kind !== "ready") {
        return undefined;
      }
      const request = toSettings(state);
      const names = request.mcp.map((server) => server.name);
      // What sbx had registered before, to tell a server this Save brought in from one already known.
      const before = enabled && names.length > 0 ? await window.tet.sbx.mcpRegistered() : undefined;
      const result = await window.tet.sbx.saveSettings(project.id, { enabled, ...request }, toLocalSave(state));
      const refused = refusal(result);
      staysOpen.current = false;
      if (refused !== undefined && result.problems !== undefined) {
        // Saved but for what sbx refused: the next Save finds each value under the name it has now.
        const { environment } = await window.tet.sbx.stored(project.id);
        setStored({ ...stored, environment });
        setState((current) => ({
          ...current,
          environment: current.environment.map((row) => (environment.includes(row.env.trim()) ? { ...row, from: row.env.trim() } : row)),
        }));
      }
      if (refused !== undefined || !enabled || names.length === 0) {
        return refused;
      }
      const registered = await window.tet.sbx.mcpRegistered();
      setMcpRegistered(registered);
      const fresh = (registered ?? []).filter(
        (server) =>
          names.includes(server.name) &&
          server.status === SBX_MCP_NEEDS_AUTH &&
          !(before ?? []).some((known) => known.name === server.name),
      );
      if (fresh.length > 0) {
        // Shows what was applied, as the rows now stand in tet.json.
        const [settings, local] = await Promise.all([window.tet.sbx.getSettings(project.id), window.tet.sbx.stored(project.id)]);
        setState(fromSettings(settings, local));
        // `loaded`, and the skills and the account in `stored`, stay as opened: what needs a restart
        // still does.
        setStored({ ...stored, environment: local.environment });
        setTab("mcp");
        staysOpen.current = true;
      }
      return undefined;
    },
    () => {
      if (!staysOpen.current) {
        onClose();
      }
    },
  );
  // Cancel aborts the setup (the browser's sign-in, `policy init`, an MCP server's sign-in;
  // `cancelSetup`, a no-op when none runs); a Save, a token's sign-in or a sign-out finishes first.
  const holding = saving || signingIn || signingOut;
  const editState = changing(setState);
  const editEnabled = changing(setEnabled);
  const editAccounts = changing((update: SetStateAction<AccountRow[]>) => {
    setAccounts(update);
    setAccountError(undefined);
  });

  /** "Check Again", or after a sign-in or sign-out (`run`), whatever its outcome: the policy and
   *  its blockers are the account's, and a sign-in whose token could not be kept went through. */
  const recheck = (run?: () => Promise<void>): Promise<void> =>
    runRecheck(async () => {
      setAccountError(undefined);
      await run?.();
      await setup();
    });
  /** At once, not on Save: sbx has taken the token, so the row is kept (sbx:sign-in). A refusal
   *  marks the row. */
  const signIn = (row: AccountRow): void =>
    void recheck(async () => {
      const result = await runSignIn(() => window.tet.sbx.signIn(row.user, row.token, row.account));
      const kept = result.ok ? result.account : undefined;
      setAccounts((rows) =>
        kept
          ? // A row of the same user already kept is this one now (SbxAccountStore.add).
            patched(
              rows.filter((other) => other.id === row.id || other.account !== kept.id),
              row.id,
              { account: kept.id, user: kept.user, token: "", mark: undefined },
            )
          : patched(rows, row.id, { mark: result.ok ? result.notKept : result.error }),
      );
    });
  const browserSignIn = (): void =>
    void recheck(async () => {
      if (!(await window.tet.sbx.signInInBrowser())) {
        setAccountError("SBX sign-in failed.");
      }
    });
  const signOut = async (): Promise<void> => {
    const answer = await confirmed({
      title: "Sign Out of Docker",
      message: "Sign out of Docker?",
      detail: "Every running sandbox stops, in every project.",
      confirmLabel: "Sign Out",
    });
    if (!answer) {
      return;
    }
    await recheck(async () => {
      const failed = refusal(await runSignOut(() => window.tet.sbx.signOut()));
      if (failed !== undefined) {
        setAccountError(`Could not sign out of Docker: ${failed}`);
      }
    });
  };

  const signedIn = phase.kind === "ready" || phase.kind === "blocked";
  const showsAccount = signedIn || phase.kind === "signed-out";
  /** The tabs are up: the fields, or General waiting for a sign-in. */
  const tabbed = phase.kind === "ready" || phase.kind === "signed-out";
  const busy = phase.kind === "checking" || phase.kind === "initializing-policy" || saving || rechecking || signingInMcp;
  // The access token rows count in every phase showing Save, signed out too.
  const accountRowMarks = useMemo(() => accountMarks(accounts), [accounts]);
  const blocked = firstMark(accountRowMarks.values()) ?? (phase.kind === "ready" ? saveBlocked(state) : undefined);
  const organization = phase.kind === "ready" ? phase.organization : undefined;
  // Asked once the rows are loaded, not when their tab is opened; not while SBX is disabled, which
  // applies none of them.
  const problems = useSbxProblems(project.id, state, stored, phase.kind === "ready" && enabled, organization);
  // Asked once ready, not when the MCP tab is opened: its mark is on the tab. Only for a project
  // with servers, as each registered one is an sbx process; the picker asks on opening.
  const asksMcp = phase.kind === "ready" && enabled && loaded.mcp.length > 0;
  useEffect(() => {
    if (asksMcp) {
      askMcp();
    }
  }, [asksMcp]);
  const marks = useMemo(() => tabMarks(state, problems, mcpRegistered), [state, problems, mcpRegistered]);
  const tabs = useMemo(
    () =>
      TABS.map((entry) => {
        const disabled = tabBlocked(entry.id, signedIn, enabled);
        // A disabled tab says why, not what is inside.
        const mark = disabled || entry.id === "general" ? undefined : marks[entry.id];
        return { ...entry, disabled, mark };
      }),
    [signedIn, enabled, marks],
  );

  const accountSection = (
    <SbxAccounts
      rows={accounts}
      setRows={editAccounts}
      marks={accountRowMarks}
      signedIn={signedIn}
      signedInUser={signedInUser}
      busy={busy}
      onSignIn={signIn}
      onBrowserSignIn={browserSignIn}
      onSignOut={() => void signOut()}
    />
  );

  return (
    <DialogFrame
      header={tabbed ? { tabs, active: tab, onSelect: setTab } : { title: `SBX Settings - ${project.name}` }}
      className={showsAccount ? "settings-dialog sbx-settings-dialog tall ready" : "settings-dialog sbx-settings-dialog tall"}
      busy={busy}
      locked={holding}
      error={refused ?? accountError}
      message={signingInMcp ? "Waiting for the browser…" : phase.kind === "ready" && needsRestart(loaded, stored, state) && <RestartNote />}
      onCancel={onClose}
      abort={window.tet.sbx.cancelSetup}
      actions={
        phase.kind === "not-installed" || phase.kind === "blocked" || phase.kind === "failed"
          ? [{ label: "Check Again", disabled: busy, run: () => void recheck() }]
          : []
      }
      primary={showsAccount ? { label: "Save", blocked, disabled: busy, run: () => void save() } : undefined}
    >
      {phase.kind === "checking" && <p className="dialog-detail">Checking SBX…</p>}
      {phase.kind === "not-installed" && (
        <p className="dialog-detail">Docker Sandboxes (SBX) is not installed or too old. Install or update it, then check again.</p>
      )}
      {phase.kind === "initializing-policy" && <p className="dialog-detail">Setting up SBX's network policy…</p>}
      {/* In place of the settings that could not be loaded (DialogError). */}
      {phase.kind === "failed" && <DialogError message={phase.message} />}
      {phase.kind === "blocked" && (
        <>
          <p className="dialog-message">
            {phase.organization !== undefined ? "Your organization's SBX policy" : "SBX's policy"} has to allow these before TET can sandbox{" "}
            {project.name}:
          </p>
          <div className="requirement-list">
            {phase.blockers.map((blocker) => (
              <div key={blocker.what} className="requirement-row">
                <span className="requirement-name">{blocker.what}</span>
                <span className="requirement-command">{blocker.allow}</span>
              </div>
            ))}
          </div>
          {phase.organization && <p className="dialog-detail">Only your organization can add these rules. Check again once it has.</p>}
          {accountSection}
        </>
      )}
      {tabbed && tab === "general" && (
        <>
          <FieldGroup label="Sandboxing">
            <Checkbox
              checked={enabled}
              disabled={locked || !signedIn}
              onChange={editEnabled}
              label="Enable SBX sandboxing for this project"
            />
            <div className={`sbx-governance${organization ? "" : " hidden"}`}>
              <span className="sbx-governance-icon">
                <LandmarkIcon />
              </span>
              <span className="sbx-governance-text">
                Organization governance is active - <span className="dialog-emphasis">{organization}</span>
              </span>
            </div>
          </FieldGroup>
          {accountSection}
        </>
      )}
      {phase.kind === "ready" && tab !== "general" && (
        <FieldColumn fill>
          <SbxSettingsFields
            section={tab}
            state={state}
            setState={editState}
            stored={stored}
            projectAccountHost={projectAccountHost}
            sources={sources}
            problems={problems}
            projectPath={project.path}
            signInMcp={async (name) => refusal(await runMcpSignIn(() => window.tet.sbx.mcpSignIn(name)))}
            signingInMcp={signingInMcp}
            mcpRegistered={mcpRegistered}
            askMcp={askMcp}
          />
        </FieldColumn>
      )}
    </DialogFrame>
  );
}
