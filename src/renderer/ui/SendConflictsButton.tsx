import type { AgentId } from "../../shared/types/agents";
import { agentMenuEntries } from "./agent-icons";
import { useAnchoredMenu } from "./ContextMenu";
import { SendIcon } from "./icons";
import { useAgents } from "./use-agents";

/** Between the button and its list. */
const LIST_GAP = 4;

/** Sends the conflicts a notice is about to an agent picked from its list. The list opens beside the
 *  button: a toast stands at the window's bottom edge, with no room below it. */
export function SendConflictsButton({ onSend }: { onSend: (agentId: AgentId) => void }) {
  const agents = useAgents();
  const menu = useAnchoredMenu((rect) => ({ x: rect.left - LIST_GAP, y: rect.top, endsAtX: true }));
  return (
    <>
      <button type="button" className={`icon-button${menu.isOpen ? " open" : ""}`} title="Send to Agent" onMouseDown={menu.open}>
        <SendIcon />
      </button>
      {menu.render(() => agentMenuEntries(agents, onSend), "new-tab-menu")}
    </>
  );
}
