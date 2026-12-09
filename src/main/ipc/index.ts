import { registerAppIpc } from "./app";
import { registerChangeRequestsIpc } from "./change-requests";
import { registerCommandsIpc } from "./commands";
import { registerEnvironmentIpc } from "./environment";
import type { IpcDeps } from "./deps";
import { registerDropsIpc } from "./drops";
import { registerIssuesIpc } from "./issues";
import { registerProjectsIpc } from "./projects";
import { registerRepositoryIpc } from "./repository";
import { registerSbxIpc } from "./sbx";
import { registerShellIpc } from "./shell";
import { registerTrackedIpc } from "./tracked";
import { registerTerminalsIpc } from "./terminals";
import { registerWhatsAppIpc } from "./whatsapp";

export type { IpcDeps } from "./deps";

/** The renderer-facing surface, one registrar per group of `TETApi` (`src/shared/api.ts`). Each
 *  takes only the singletons it touches, so what a group reaches is visible at its signature. */
export function registerIpc(deps: IpcDeps): void {
  registerAppIpc(deps);
  registerSbxIpc(deps);
  registerEnvironmentIpc(deps);
  registerProjectsIpc(deps);
  registerIssuesIpc(deps);
  registerChangeRequestsIpc(deps);
  registerTrackedIpc(deps);
  registerRepositoryIpc(deps);
  registerCommandsIpc(deps);
  registerTerminalsIpc(deps);
  registerShellIpc(deps);
  registerDropsIpc(deps);
  registerWhatsAppIpc(deps);
}
