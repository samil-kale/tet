import type { AgentIcon } from "../../../shared/types/agents";

/**
 * Codex's own icon (not OpenAI's mark): a prompt in a circle, redrawn on the shell icon's grid and
 * in its stroke, since no first-party SVG exists. The extent is narrower than the drawing, since a
 * circle reads smaller than the marks beside it.
 */
export const codexIcon: AgentIcon = {
  extent: 18.6,
  cx: 12,
  cy: 12,
  stroke: 4 / 3,
  shapes: [
    { element: "circle", attributes: { cx: 12, cy: 12, r: 10 } },
    { element: "path", attributes: { d: "m8 9 3 3-3 3" } },
    { element: "path", attributes: { d: "M13 15h3" } },
  ],
};
