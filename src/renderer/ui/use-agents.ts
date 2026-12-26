import { useEffect, useState } from "react";
import type { AgentId, AgentInfo } from "../../shared/types/agents";

/** Asked once per window, not per view: the list cannot change while the process runs. */
let agentsPromise: Promise<AgentInfo[]> | undefined;
let agentsList: AgentInfo[] = [];

export function useAgents(): AgentInfo[] {
  const [agents, setAgents] = useState<AgentInfo[]>(agentsList);
  useEffect(() => {
    let cancelled = false;
    agentsPromise ??= window.tet.agents.list().then((list) => (agentsList = list));
    void agentsPromise.then((list) => {
      if (!cancelled) {
        setAgents(list);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return agents;
}

/** Undefined while the list has not landed. */
export function agentInfo(agents: readonly AgentInfo[], id: AgentId): AgentInfo | undefined {
  return agents.find((agent) => agent.id === id);
}

/** An agent's display name; its id while the list has not landed. */
export function agentName(agents: readonly AgentInfo[], id: AgentId): string {
  return agentInfo(agents, id)?.displayName ?? id;
}
