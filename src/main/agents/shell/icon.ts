import type { AgentIcon } from "../../../shared/types/agents";

/**
 * Lucide's square-terminal, as the Commands lane's toggle draws it (SquareTerminalIcon), on its own
 * 24 grid: the extent puts the whole grid in the box, the stroke comes out as Lucide's 2.
 */
export const shellIcon: AgentIcon = {
  kind: "stroke",
  extent: 19.2,
  cx: 12,
  cy: 12,
  stroke: 4 / 3,
  shapes: [
    { element: "path", attributes: { d: "m7 11 2-2-2-2" } },
    { element: "path", attributes: { d: "M11 13h4" } },
    { element: "rect", attributes: { x: 3, y: 3, width: 18, height: 18, rx: 2 } },
  ],
};
