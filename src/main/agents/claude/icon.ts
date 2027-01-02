import type { AgentIcon } from "../../../shared/types/agents";

/**
 * Claude Code's own extension icon as one outline. Each pair of legs is one foot: four single ones
 * run together at the shared box's size. The arms reach past the box, since the figure is wider than
 * high.
 */
export const claudeIcon: AgentIcon = {
  extent: 18,
  paths: [
    "M5 3h14a2 2 0 0 1 2 2v4h1a1 1 0 0 1 1 1v2.5a1 1 0 0 1-1 1h-1v6.5a1 1 0 0 1-1 1h-3a1 1 0 0 1-1-1v-3H8v3a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-6.5H2a1 1 0 0 1-1-1v-2.5a1 1 0 0 1 1-1h1v-4a2 2 0 0 1 2-2z",
    "M8 7.75v2M16 7.75v2",
  ],
};
