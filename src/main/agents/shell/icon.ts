import type { AgentIcon } from "../../../shared/types/agents";

/**
 * Lucide's square-terminal (SquareTerminalIcon, the Commands lane's toggle). The extent, narrower
 * than the whole grid's, makes it as high as the agents' marks beside it.
 */
export const shellIcon: AgentIcon = {
  extent: 18,
  paths: ["m7 11 2-2-2-2", "M11 13h4", "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"],
};
