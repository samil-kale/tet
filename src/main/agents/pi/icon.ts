import type { AgentIcon } from "../../../shared/types/agents";

/** pi's own mark as an outline with rounded corners. The extent keeps it level with the marks beside it. */
export const piIcon: AgentIcon = {
  extent: 20,
  paths: [
    "M4 2h11.5a1 1 0 0 1 1 1v9H12v4a1 1 0 0 1-1 1H7.5v4a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1z",
    "M12 12H8.5a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1H11a1 1 0 0 1 1 1z",
    "M16.5 12H20a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-2.5a1 1 0 0 1-1-1z",
  ],
};
