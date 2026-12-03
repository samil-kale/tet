import { useCallback, useEffect, useState } from "react";
import type { EnvProfile, EnvProfileChange } from "../../../shared/types/environment";
import type { Project } from "../../../shared/types/project";
import { turnMarked, type TabDescriptor } from "../../../shared/types/terminals";
import type { ResolvedRef } from "../../resolved-ref";
import { confirm, refusal, type ConfirmOptions } from "../../ui/Dialog";
import { notify } from "../../ui/Notices";
import { useLatest } from "../../ui/use-latest";

interface EnvProfiles {
  envProfiles: EnvProfile[];
  /** Read again: the Settings may have changed them. */
  loadEnvProfiles: () => void;
  /** Runs the project in the profile, asked first where one of its tabs runs. */
  setEnvProfile: (project: Project, profile: EnvProfile) => void;
  /** Applies what the Settings' Save changed of the agents' homes (`EnvSaveResult`), asked as above. */
  applyHomes: (changes: EnvProfileChange[]) => void;
}

/** What a question on the tabs' restart says of the agents still at work; nothing where none is. */
function interrupted(tabs: TabDescriptor[]): string {
  const active = tabs.filter(turnMarked).length;
  if (active === 0) {
    return "";
  }
  return active === 1
    ? " 1 agent session is still active and is interrupted."
    : ` ${active} agent sessions are still active and are interrupted.`;
}

/** A question has no field to blame, so what fails is a notice. */
async function apply({ projectId, profileId }: EnvProfileChange): Promise<void> {
  const failed = refusal(await window.tet.projects.setEnvProfile(projectId, profileId));
  if (failed !== undefined) {
    notify("error", failed);
  }
}

/** The environment profiles, and what changes a project's: it restarts what runs in the repository
 *  and its worktrees, so that is asked where something does. */
export function useEnvProfiles(resolvedRefs: Record<string, ResolvedRef>, tabs: Record<string, TabDescriptor[]>): EnvProfiles {
  const [envProfiles, setEnvProfiles] = useState<EnvProfile[]>([]);
  const refsRef = useLatest(resolvedRefs);
  const tabsRef = useLatest(tabs);

  const loadEnvProfiles = useCallback(() => void window.tet.env.list().then(setEnvProfiles), []);
  useEffect(loadEnvProfiles, [loadEnvProfiles]);

  /** Applies the changes, with `question` first where a tab of the projects runs on this machine: a
   *  sandbox takes nothing of a profile. */
  const applyAsked = useCallback(
    (changes: EnvProfileChange[], question: (restarted: string) => Omit<ConfirmOptions, "submit">): void => {
      const running = Object.values(refsRef.current)
        .filter(({ ref }) => changes.some(({ projectId }) => projectId === ref.projectId))
        .flatMap(({ refKey }) => tabsRef.current[refKey] ?? [])
        .filter((tab) => tab.status === "running" && tab.sandboxed !== true);
      const applyAll = async (): Promise<void> => {
        await Promise.all(changes.map(apply));
      };
      if (running.length === 0) {
        void applyAll();
        return;
      }
      const their = changes.length === 1 ? "its" : "their";
      const restarted = `All ${their} tabs on this machine are restarted, ${their} worktrees' too.${interrupted(running)}`;
      void confirm({ ...question(restarted), submit: applyAll });
    },
    [refsRef, tabsRef],
  );

  const setEnvProfile = useCallback(
    (project: Project, profile: EnvProfile): void =>
      applyAsked([{ projectId: project.id, project: project.name, profileId: profile.id }], (restarted) => ({
        title: "Switch environment profile",
        message: `Switch ${project.name} to ${profile.name}?`,
        detail: `${restarted} Where ${profile.name} sets another folder for an agent, that folder's sessions are shown instead.`,
        confirmLabel: "Switch",
      })),
    [applyAsked],
  );

  const applyHomes = useCallback(
    (changes: EnvProfileChange[]): void =>
      applyAsked(changes, (restarted) => ({
        title: "Apply environment profile",
        message: `Use the changed agent folders in ${changes.map(({ project }) => project).join(", ")} now?`,
        detail: `${restarted} The sessions of the folder changed to are shown instead. Otherwise it applies at TET's next start.`,
        confirmLabel: "Apply",
      })),
    [applyAsked],
  );

  return { envProfiles, loadEnvProfiles, setEnvProfile, applyHomes };
}
