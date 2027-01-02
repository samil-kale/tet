import type { AgentIcon } from "../../../shared/types/agents";

/**
 * Codex's own icon (not OpenAI's mark): a prompt in a circle, redrawn since no first-party SVG
 * exists. The extent is narrower than the drawing, since a circle reads smaller than the marks
 * beside it.
 */
export const codexIcon: AgentIcon = {
  extent: 18.6,
  paths: ["M2 12a10 10 0 1 0 20 0a10 10 0 1 0-20 0z", "m8 9 3 3-3 3", "M13 15h3"],
};
