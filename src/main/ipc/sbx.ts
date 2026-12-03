import { handle, on } from "./channels";
import { failure } from "../../shared/errors";
import type { ActionResult } from "../../shared/types/action";
import { EMPTY_SBX_SETTINGS } from "../../shared/types/sbx";
import type {
  SbxAccount,
  SbxAccountEdit,
  SbxRegisteredMcp,
  SbxSkillsSettings,
  SbxSkillsSource,
  SbxLocalSave,
  SbxProblems,
  SbxProjectSettings,
  SbxSaveResult,
  SbxSignInResult,
  SbxStatus,
  SbxStoredLocal,
} from "../../shared/types/sbx";
import { cancelSbxSetup, initSbxPolicy, readSbxUser, runSbxSignIn, runSbxSignOut } from "../sbx/sbx-cli";
import { readRegisteredMcp, signInMcp } from "../sbx/sbx-mcp";
import { readSkillsSources } from "../sbx/sbx-mounts";
import { readSbxStatus } from "../sbx/sbx-status";
import { signInToSbx } from "../sbx/sbx-accounts";
import { readProjectSbxProblems, saveProjectSbx } from "../sbx/sbx-settings";
import { readSbxSettings } from "../store/tet-json";
import { PROJECT_NOT_FOUND } from "../store/resolved-ref";
import type { IpcDeps } from "./deps";

/** The sandbox settings dialog: what sbx says, and what the project stores. */
export function registerSbxIpc({
  store,
  sbxLocal,
  sbxAccounts,
  sandboxChannel,
  projectAccountHost,
  notice,
}: Pick<IpcDeps, "store" | "sbxLocal" | "sbxAccounts" | "sandboxChannel" | "projectAccountHost" | "notice">): void {
  // Per project: the policy has to allow the repository's folder.
  handle("sbx:status", async (_event, projectId: string): Promise<SbxStatus> => {
    const project = store.get(projectId);
    return project
      ? readSbxStatus(project.path, { projectId }, sandboxChannel())
      : { installed: false, signedIn: false, policyInitialized: false, blockers: [], failure: PROJECT_NOT_FOUND };
  });

  // The General tab's Docker account (sbx-accounts.ts); its access tokens are one list for every
  // project.
  handle("sbx:sign-in-browser", () => runSbxSignIn());
  handle("sbx:signed-in-user", () => readSbxUser(true));
  handle("sbx:sign-in", (_event, user: string, token: string, accountId?: string): Promise<SbxSignInResult> =>
    signInToSbx(sbxAccounts, user, token, accountId),
  );
  handle("sbx:sign-out", () => runSbxSignOut());
  handle("sbx:accounts", (): SbxAccount[] => sbxAccounts.list());
  handle("sbx:save-accounts", async (_event, edits: SbxAccountEdit[]): Promise<ActionResult> => {
    try {
      await sbxAccounts.update(edits);
      return { ok: true };
    } catch (error) {
      return failure(error);
    }
  });
  handle("sbx:init-policy", () => initSbxPolicy());
  on("sbx:cancel-setup", () => cancelSbxSetup());

  // The rows' marks; asked fresh, as the policy and this machine change outside TET.
  handle(
    "sbx:problems",
    async (
      _event,
      projectId: string,
      settings: SbxProjectSettings,
      skills: SbxSkillsSettings,
      values: Pick<SbxStoredLocal, "environment">,
      status: Pick<SbxStatus, "organization">,
    ): Promise<SbxProblems> => {
      const project = store.get(projectId);
      return project ? readProjectSbxProblems(project, settings, skills, values, status && { status }) : {};
    },
  );

  // Read fresh: tet.json may be edited outside TET.
  handle("sbx:get-settings", async (_event, projectId: string): Promise<SbxProjectSettings> => {
    const project = store.get(projectId);
    return project ? readSbxSettings(project.path) : EMPTY_SBX_SETTINGS;
  });
  // The Environment rows holding a value on this machine, never the values; the skills; the host whose account is passed on.
  handle("sbx:stored", (_event, projectId: string): Promise<SbxStoredLocal> => sbxLocal.stored(projectId));
  // The Environment tab's checkbox; asked fresh, as accounts and remotes change outside the dialog.
  handle("sbx:project-account-host", (_event, projectId: string): Promise<string | undefined> => projectAccountHost(projectId));
  // The Skills tab's agents; asked fresh, as agents are installed outside TET.
  handle("sbx:skills-sources", (): Promise<SbxSkillsSource[]> => readSkillsSources());
  // The MCP tab's picker; asked fresh, as servers are registered outside TET.
  handle("sbx:mcp-registered", (): Promise<SbxRegisteredMcp[] | undefined> => readRegisteredMcp());
  handle("sbx:mcp-sign-in", (_event, name: string): Promise<ActionResult> => signInMcp(name));
  // The dialog's Save, shared with tet-ctl's sbx-set-* verbs (sbx-settings.ts).
  handle(
    "sbx:save-settings",
    async (_event, projectId: string, request: SbxProjectSettings, local: SbxLocalSave): Promise<SbxSaveResult> => {
      const project = store.get(projectId);
      return project ? saveProjectSbx({ sbxLocal, notice }, project, request, local) : { ok: false, error: PROJECT_NOT_FOUND };
    },
  );
}
