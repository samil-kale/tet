import { shellIcon } from "./icon";
import type { AgentDefinition } from "../agent";
import { PLATFORM } from "../../util/host-platform";

export const shellAgent: AgentDefinition = {
  id: "shell",
  displayName: "shell",
  icon: shellIcon,
  quotePath: (path) => PLATFORM.shellQuotePath(path),
  executable: () => PLATFORM.shellExecutable(process.env),
  clearable: true,
};
