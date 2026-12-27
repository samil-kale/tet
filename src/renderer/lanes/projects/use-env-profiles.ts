import { useCallback, useEffect, useState } from "react";
import type { EnvProfile, EnvProfileChange } from "../../../shared/types/environment";
import type { Project } from "../../../shared/types/project";
import { turnMarked, type TabDescriptor } from "../../../shared/types/terminals";
import type { ResolvedRef } from "../../resolved-ref";
import { confirm, refusal, type ConfirmOptions } from "../../ui/dialog/Dialog";
import { notify } from "../../ui/Notices";
import { agentName, useAgents } from "../../ui/use-agents";
import { useLatest } from "../../ui/use-latest";

interface EnvProfiles {
  envProfiles: EnvProfile[];
  /** Runs the project in the profile, asked first where one of its tabs runs. */
  setEnvProfile: (project: Project, profile: EnvProfile) => void;
  /** Applies what the Settings' Save changed of the agents' homes (`EnvSaveResult`), asked as above. */
  applyHomes: (changes: EnvProfileChange[]) => void;
}

const AGENT_LIST = new Intl.ListFormat("en");

function isRunning(tab: TabDescriptor): boolean {
  return tab.status === "running";
}

/** What a question on the tabs' restart says of the agents still at work; nothing where none is. */
function interrupted(tabs: TabDescriptor[]): string {
  const active = tabs.filter((tab) => isRunning(tab) && turnMarked(tab)).length;
  if (active === 0) {
    return "";
  }
  return active === 1
    ? " 1 agent session is still active and is interrupted."
    : ` ${active} agent sessions are still active and are interrupted.`;
}

function restarted(their: "its" | "their"): string {
  return `All ${their} tabs on this machine are restarted, ${their} worktrees' too.`;
}

/** What a switch to the profile does to the project's tabs: those of the `closed` agents, by name, whose
 *  home it moves, are closed. */
function switched(project: Project, profile: EnvProfile, closed: string[]): string {
  if (closed.length === 0) {
    return restarted("its");
  }
  const names = AGENT_LIST.format(closed);
  return `The ${names} tabs of ${project.name} and its worktrees are closed, because ${profile.name} has other ${names} sessions. They come back when you switch back. All other tabs on this machine are restarted.`;
}

/** A question has no field to blame, so what fails is a notice. */
async function apply({ projectId, profileId }: EnvProfileChange): Promise<void> {
  const failed = refusal(await window.tet.projects.setEnvProfile(projectId, profileId));
  if (failed !== undefined) {
    notify("error", failed);
  }
}

/** The environment profiles, and what changes a project's: that restarts what runs in the
 *  repository and its worktrees, so it is asked where something does. */
export function useEnvProfiles(resolvedRefs: Record<string, ResolvedRef>, tabs: Record<string, TabDescriptor[]>): EnvProfiles {
  const [envProfiles, setEnvProfiles] = useState<EnvProfile[]>([]);
  const agents = useAgents();
  const refsRef = useLatest(resolvedRefs);
  const tabsRef = useLatest(tabs);

  useEffect(() => {
    void window.tet.env.list().then(setEnvProfiles);
    return window.tet.env.onChanged(setEnvProfiles);
  }, []);

  /** Applies the changes, asking `question` first where one of the projects' tabs on this machine runs:
   *  a sandbox takes nothing of a profile. */
  const applyAsked = useCallback(
    (changes: EnvProfileChange[], question: (hostTabs: TabDescriptor[]) => Omit<ConfirmOptions, "submit">): void => {
      const hostTabs = Object.values(refsRef.current)
        .filter(({ ref }) => changes.some(({ projectId }) => projectId === ref.projectId))
        .flatMap(({ refKey }) => tabsRef.current[refKey] ?? [])
        .filter((tab) => tab.sandboxed !== true);
      const applyAll = async (): Promise<void> => {
        await Promise.all(changes.map(apply));
      };
      if (!hostTabs.some(isRunning)) {
        void applyAll();
        return;
      }
      void confirm({ ...question(hostTabs), submit: applyAll });
    },
    [refsRef, tabsRef],
  );

  const setEnvProfile = useCallback(
    (project: Project, profile: EnvProfile): void => {
      void window.tet.projects.agentsMovedBy(project.id, profile.id).then((moved) =>
        applyAsked([{ projectId: project.id, project: project.name, profileId: profile.id }], (hostTabs) => {
          const closed = moved.filter((id) => hostTabs.some(({ agentId }) => agentId === id)).map((id) => agentName(agents, id));
          return {
            title: "Switch Environment Profile",
            message: `Switch ${project.name} to ${profile.name}?`,
            detail: `${switched(project, profile, closed)}${interrupted(hostTabs)}`,
            confirmLabel: "Switch",
          };
        }),
      );
    },
    [applyAsked, agents],
  );

  const applyHomes = useCallback(
    (changes: EnvProfileChange[]): void =>
      applyAsked(changes, (hostTabs) => ({
        title: "Apply Environment Profile",
        message: `Use the changed agent folders in ${changes.map(({ project }) => project).join(", ")} now?`,
        detail: `${restarted(changes.length === 1 ? "its" : "their")}${interrupted(hostTabs)} The sessions of the folder changed to are shown instead. Otherwise it applies at TET's next start.`,
        confirmLabel: "Apply",
      })),
    [applyAsked],
  );

  return { envProfiles, setEnvProfile, applyHomes };
}
