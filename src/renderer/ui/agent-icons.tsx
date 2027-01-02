import type { AgentId, AgentInfo } from "../../shared/types/agents";
import type { ContextMenuEntry } from "./ContextMenu";
import { Svg } from "./icons";
import { agentInfo, useAgents } from "./use-agents";

interface AgentIconProps {
  agentId: AgentId;
  className?: string;
}

/**
 * Drawn from the data the agent's definition carries (AgentInfo.icon), so nothing here names an
 * agent. Nothing until the agents are listed (useAgents), or for an id none has.
 */
export function AgentIcon({ agentId, className }: AgentIconProps) {
  const icon = agentInfo(useAgents(), agentId)?.icon;
  return icon ? (
    <Svg className={className} extent={icon.extent}>
      {icon.paths.map((path) => (
        <path key={path} d={path} />
      ))}
    </Svg>
  ) : null;
}

export function agentEntry(agent: AgentInfo, run: () => void): ContextMenuEntry {
  return { label: agent.displayName, icon: <AgentIcon agentId={agent.id} className="line-icon" />, run };
}

/** The agents a prompt can start. */
export function promptAgentEntries(agents: readonly AgentInfo[], open: (agentId: AgentId) => void): ContextMenuEntry[] {
  return agents.filter((agent) => agent.takesPrompt).map((agent) => agentEntry(agent, () => open(agent.id)));
}

/** `promptAgentEntries` for a button's own menu, saying so where there is none. */
export function agentMenuEntries(agents: readonly AgentInfo[], open: (agentId: AgentId) => void): ContextMenuEntry[] {
  const offered = promptAgentEntries(agents, open);
  return offered.length > 0 ? offered : [{ label: "No agent installed" }];
}
