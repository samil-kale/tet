import type { AgentId, AgentInfo } from "../../shared/types/agents";
import { agentEntry } from "../ui/agent-icons";
import { SEPARATOR, type ContextMenuEntry } from "../ui/ContextMenu";
import { MenuButton } from "../ui/MenuButton";
import { PlusIcon } from "../ui/icons";

interface NewTabButtonProps {
  agents: AgentInfo[];
  onNewTab: (agentId: AgentId) => void;
}

/** The shell, which takes no prompt, is set off from the agents above it. */
function newTabEntries(agents: AgentInfo[], onNewTab: (agentId: AgentId) => void): ContextMenuEntry[] {
  return agents.flatMap((agent) => {
    const entry = agentEntry(agent, () => onNewTab(agent.id));
    return agent.takesPrompt ? [entry] : [SEPARATOR, entry];
  });
}

/** The plus that starts a tab of the agent picked: the Tabs section's and an empty pane's. */
export function NewTabButton({ agents, onNewTab }: NewTabButtonProps) {
  return (
    <MenuButton className="icon-button" title="New Tab" entries={newTabEntries(agents, onNewTab)} menuClassName="new-tab-menu" endsAtX>
      <PlusIcon />
    </MenuButton>
  );
}
