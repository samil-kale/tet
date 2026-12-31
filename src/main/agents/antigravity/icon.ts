import type { AgentIcon } from "../../../shared/types/agents";

/** Antigravity's own mark as an outline, in the shell icon's stroke; the extent brings it to the box's edges. */
export const antigravityIcon: AgentIcon = {
  extent: 17.5,
  cx: 12,
  cy: 11.9,
  stroke: 4 / 3,
  shapes: [
    {
      element: "path",
      attributes: {
        d: "M12 3C7.05 3 7.5 13 3.72 18c-1.44 2 .54 3.6 2.16 2.3C8.85 18 9.3 15 12 15s3.15 3 6.12 5.3c1.62 1.3 3.6-.3 2.16-2.3C16.5 13 16.95 3 12 3z",
      },
    },
  ],
};
