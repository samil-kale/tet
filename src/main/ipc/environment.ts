import { handle } from "./channels";
import { failure } from "../../shared/errors";
import type { ActionResult } from "../../shared/types/action";
import type { EnvAnswer, EnvProfile, EnvProfileEdit, EnvSaveResult } from "../../shared/types/environment";
import { homesToApply } from "../projects";
import type { IpcDeps } from "./deps";

/** The environment dialog's answer and the Settings' Environment tab. */
export function registerEnvironmentIpc({
  environment,
  envRequests,
  projectDeps,
  settings,
}: Pick<IpcDeps, "environment" | "envRequests" | "projectDeps" | "settings">): void {
  handle("env:list", (): EnvProfile[] => environment.profiles());
  // Both answer why they could not save, for the dialog to show; nothing once it went through.
  handle("env:save", async (_event, profiles: EnvProfileEdit[], encryptValues: boolean): Promise<EnvSaveResult> => {
    try {
      // The checkbox last: a machine without encryption refuses it with nothing changed.
      await environment.edit(profiles, encryptValues);
      settings.patch({ environment: { encryptValues } });
      return { ok: true, homesToApply: await homesToApply(projectDeps) };
    } catch (error) {
      return failure(error);
    }
  });
  handle("env:answer", (_event, id: number, answer: EnvAnswer[] | null): Promise<ActionResult> => envRequests.answer(id, answer));
}
