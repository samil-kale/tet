import type { ActionRefused, ActionResult } from "./types/action";

/**
 * What a caught value says, for anything the user is shown. `String(error)` prefixes an `Error`
 * with its class name; the message alone is the refusal's own words (Field.tsx's `DialogError`).
 * An `Error` without a message falls back to `String`, which at least names the class.
 *
 * Not for a log line or a text a caller matches against: those want everything the value carries.
 */
export function errorMessage(error: unknown): string {
  return (error instanceof Error && error.message) || String(error);
}

/** A caught value as a failed action. */
export function failure(error: unknown): ActionRefused {
  return { ok: false, error: errorMessage(error) };
}

/** An action as an `ActionResult`, what it threw as the failure. */
export function attempt(action: () => Promise<unknown>): Promise<ActionResult> {
  return action().then(() => ({ ok: true }), failure);
}
