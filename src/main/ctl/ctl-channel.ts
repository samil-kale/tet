import * as crypto from "node:crypto";
import * as path from "node:path";
import { CONTROL_ENV } from "../../shared/ctl";
import type { ControlChannel } from "../util/control-channel";
import { logError } from "../util/error-log";
import { writeLaunchers } from "./ctl-launcher";
import { findControlPort } from "./ctl-port";

/**
 * Readies the control channel before the first spawn: its token, its port, the `tet-ctl` launcher
 * on every tab's PATH, and what a sandbox needs to reach it. Each terminal gets only a token made
 * from this one for its own tab (ctl-token.ts); this one never leaves this process, neither to
 * disk nor a command line. `reuseToken` is the one a TET started from a tab of another hands on.
 */
export async function prepareControl(
  dataRoot: string,
  appDir: string,
  installed: boolean,
  reuseToken: string | undefined,
): Promise<ControlChannel> {
  const token = reuseToken || crypto.randomBytes(24).toString("base64url");
  const port = await findControlPort(dataRoot);
  // Installed, dist/ is in app.asar, unreadable outside electron; electron-builder.yml unpacks
  // the CLI.
  const cliPath = path.join(installed ? appDir.replace("app.asar", "app.asar.unpacked") : appDir, "tet-ctl.js");
  let binDir: string | undefined;
  try {
    binDir = writeLaunchers(dataRoot, cliPath);
  } catch (error) {
    // Not fatal: terminals then just lack `tet-ctl` on PATH.
    logError("could not write the tet-ctl launcher", error);
  }
  return { token, port, cliPath, binDir, env: { [CONTROL_ENV.port]: String(port), [CONTROL_ENV.token]: token } };
}
