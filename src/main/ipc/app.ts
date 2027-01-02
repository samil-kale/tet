import * as os from "node:os";
import { app } from "electron";
import { handle, on } from "./channels";
import { getAgent, listAgents, listAskableAgents, listAskModels } from "../agents";
import type { AgentId, AskModelsResult, Requirements } from "../../shared/types/agents";
import type { AppInfo } from "../../shared/types/app";
import type { AppSettings, SettingsEdits } from "../../shared/types/settings";
import { anyAgentInstalled, checkRequirements } from "../requirements";
import { augmentAgentPath } from "../agents/agent-path";
import type { IpcDeps } from "./deps";
import { PLATFORM } from "../util/host-platform";

/** The startup gate, the app's own facts, the settings, and what the agents are. */
export function registerAppIpc({
  agentEnv,
  settings,
  initialRequirements,
  openWorkspace,
  shutdown,
}: Pick<IpcDeps, "agentEnv" | "settings" | "initialRequirements" | "openWorkspace" | "shutdown">): void {
  let firstCheck: Promise<Requirements> | undefined = initialRequirements;
  /** The startup gate, asked on every re-check; passing opens the workspace. */
  handle("startup:check", async (_event, activeRefKey: string | null): Promise<Requirements> => {
    const initial = firstCheck;
    firstCheck = undefined;
    // Re-checks re-scan manager bin dirs, so an install since startup is found.
    const requirements = await (initial ?? augmentAgentPath().then(checkRequirements));
    if (requirements.met) {
      await openWorkspace(activeRefKey);
    }
    return requirements;
  });

  // Mid-session, so not the check above, which opens the workspace.
  handle("startup:any-agent-installed", () => anyAgentInstalled());

  on("startup:quit", () => app.quit());

  // The settings dialog's answer to a light/dark switch, which it asked the user about first, and a
  // click on the notice of TET's update, which says so itself.
  on("app:restart", () => shutdown(true));

  // The settings Info tab, fixed for the process's life.
  handle("app:info", (): AppInfo => ({
    version: app.getVersion(),
    electron: process.versions.electron,
    chromium: process.versions.chrome,
    node: process.versions.node,
    os: `${PLATFORM.id} ${process.arch}`,
  }));

  handle("settings:get", (): AppSettings => settings.get());

  // Only the keys the dialog touched, which says itself when a theme waits for a restart.
  handle("settings:patch", (_event, edits: SettingsEdits): void => {
    settings.patch(edits);
  });

  handle("agents:list", () => listAgents());

  // The settings Prompts tab's picker, which belongs to no project: the default profile's variables.
  handle("agents:askable", (): Promise<AgentId[]> => listAskableAgents(os.tmpdir()));
  handle("agents:ask-models", async (_event, agentId: AgentId): Promise<AskModelsResult> =>
    listAskModels(getAgent(agentId), os.tmpdir(), await agentEnv()),
  );
}
