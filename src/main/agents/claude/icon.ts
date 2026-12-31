import type { AgentIcon } from "../../../shared/types/agents";

/**
 * Claude Code's own extension icon as one outline, in the shell icon's stroke. Each
 * pair of legs is one foot: four single ones run together at the shared box's size. The arms reach
 * past the box, since the figure is wider than high.
 */
export const claudeIcon: AgentIcon = {
  extent: 19,
  cx: 12,
  cy: 12,
  stroke: 4 / 3,
  shapes: [
    {
      element: "path",
      attributes: {
        d: "M5 2.75h14a2 2 0 0 1 2 2v4h2a1 1 0 0 1 1 1v2.5a1 1 0 0 1-1 1h-2v6.5a1 1 0 0 1-1 1h-3a1 1 0 0 1-1-1v-3H8v3a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-6.5H1a1 1 0 0 1-1-1v-2.5a1 1 0 0 1 1-1h2v-4a2 2 0 0 1 2-2z",
      },
    },
    { element: "path", attributes: { d: "M8 7.5v2M16 7.5v2" } },
  ],
};
