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
        d: "M12 3C6.5 3 7 13 2.8 18c-1.6 2 .6 3.6 2.4 2.3C8.5 18 9 15 12 15s3.5 3 6.8 5.3c1.8 1.3 4-.3 2.4-2.3C17 13 17.5 3 12 3z",
      },
    },
  ],
};
