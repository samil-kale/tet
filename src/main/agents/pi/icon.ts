import type { AgentIcon } from "../../../shared/types/agents";

/**
 * pi's own mark as an outline, drawn as Lucide draws: in the shell icon's stroke, with rounded
 * corners. The extent keeps it level with the marks beside it.
 */
export const piIcon: AgentIcon = {
  extent: 21.2,
  cx: 12,
  cy: 12,
  stroke: 4 / 3,
  shapes: [
    {
      element: "path",
      attributes: {
        d: "M3 2h13a1 1 0 0 1 1 1v9h-5v4a1 1 0 0 1-1 1H7v4a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1z",
      },
    },
    { element: "path", attributes: { d: "M12 12H8a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1z" } },
    { element: "path", attributes: { d: "M17 12h4a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-3a1 1 0 0 1-1-1z" } },
  ],
};
