import type { HookEvent } from "../../shared/ctl";

/**
 * The hook command Claude Code and Codex run to report one event: `tet-ctl` off the terminal's
 * PATH (ctl-launcher.ts). pi reports from inside its own process over the wire contract.
 *
 * A bare name plus arguments, nothing else, because the agent picks the shell (bash, PowerShell or
 * cmd.exe on win32): all three resolve a bare name off PATH; anything richer differs between them.
 *
 * The event is TET's vocabulary; each agent's setup maps its own events onto it.
 */
export function hookCommand(event: HookEvent): string {
  return `tet-ctl hook ${event}`;
}
