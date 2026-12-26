import type { AgentPlaces } from "./place-resolver";
import type { ReconcileScheduler } from "./reconcile-scheduler";

/** Per-agent state within one repository or worktree. */
export interface AgentRuntime extends AgentPlaces {
  /** The host executable is there, or the repository's or worktree's sandbox stands in (sbxOnly). */
  startable: boolean;
  /** Resolves once the version check, the host setup (HostSetups) and initial listing are done. */
  ready: Promise<void>;
  stopWatching?: () => void;
  /** Only for an agent with sessions. */
  reconciler?: ReconcileScheduler;
}
