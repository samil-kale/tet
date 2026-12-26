import type { AgentId, AgentInfo } from "../../shared/types/agents";
import { agentEntry } from "../ui/agent-icons";
import { MenuButton } from "../ui/MenuButton";
import { PlusIcon } from "../ui/icons";

interface NewTabButtonProps {
  agents: AgentInfo[];
  onNewTab: (agentId: AgentId) => void;
}

/** The plus that starts a tab of the agent picked: the Tabs section's and an empty pane's. */
export function NewTabButton({ agents, onNewTab }: NewTabButtonProps) {
  return (
    <MenuButton
      className="icon-button"
      title="New Tab"
      entries={agents.map((agent) => agentEntry(agent, () => onNewTab(agent.id)))}
      menuClassName="new-tab-menu"
      endsAtX
    >
      <PlusIcon />
    </MenuButton>
  );
}
