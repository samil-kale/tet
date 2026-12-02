import { useEffect, type RefObject } from "react";
import type { AgentInfo } from "../../shared/types/agents";
import { refKeyOf, type ProjectRef } from "../../shared/types/project";
import type { TabDescriptor } from "../../shared/types/terminals";
import { setAnnotateTargets } from "../editor/annotate-views";
import { agentInfo } from "../ui/use-agents";
import { terminalLabel } from "./pane-tab";
import { hasTerminal, typeIntoTerminal } from "./terminal-views";

/**
 * The tabs an editor's annotations can be sent to: those of the repository or worktree whose agent
 * takes a prompt and runs. The feedback is typed into one's prompt and the tab shown. `tabsRef` holds
 * the terminals by `refKey`; `activateTab` is the layout's.
 */
export function useAnnotateTargets(
  tabsRef: RefObject<Record<string, TabDescriptor[]>>,
  agentsRef: RefObject<readonly AgentInfo[]>,
  activateTab: (refKey: string, tabId: string) => void,
): void {
  useEffect(() => {
    const running = (ref: ProjectRef): TabDescriptor[] =>
      (tabsRef.current[refKeyOf(ref)] ?? []).filter(
        (tab) =>
          tab.status === "running" &&
          tab.starting !== true &&
          agentInfo(agentsRef.current, tab.agentId)?.takesPrompt === true &&
          hasTerminal(ref, tab.tabId),
      );
    return setAnnotateTargets({
      list: (ref) =>
        running(ref).map((tab) => ({
          tabId: tab.tabId,
          agentId: tab.agentId,
          label: terminalLabel(tab, agentsRef.current),
          waiting: tab.waitingAt !== undefined,
        })),
      type: (ref, tabId, text) => {
        const tab = running(ref).find((candidate) => candidate.tabId === tabId);
        if (!tab || tab.waitingAt !== undefined) {
          return false;
        }
        typeIntoTerminal(ref, tabId, text);
        activateTab(refKeyOf(ref), tabId);
        return true;
      },
    });
  }, [tabsRef, agentsRef, activateTab]);
}
