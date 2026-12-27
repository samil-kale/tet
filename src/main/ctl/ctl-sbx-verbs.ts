import * as path from "node:path";
import type { ControlRequest, ControlResults } from "../../shared/ctl";
import type { Project } from "../../shared/types/project";
import { SBX_ACCESS, SBX_MCP_NEEDS_AUTH, type SbxSkillsSettings, type SbxProjectSettings } from "../../shared/types/sbx";
import {
  SBX_SKILLS_KINDS,
  keptValues,
  sbxMcpRefusal,
  sbxNeedsRestart,
  sbxPortRefusal,
  sbxVariableRefusal,
  withoutProblems,
} from "../../shared/sbx-rules";
import { sbxBlocked, sbxNotReady } from "../sbx/sbx-policy";
import type { SbxReading } from "../sbx/sbx-status";
import {
  ControlError,
  list,
  onOff,
  oneOf,
  optionalText,
  text,
  type Answer,
  type ControlDeps,
  type HandlersOf,
  type RefFrom,
} from "./ctl-verb";
import { inTurn } from "../util/async";
import { PLATFORM } from "../util/host-platform";

/**
 * The SBX Settings verbs: `sbx-get` and one `sbx-set-*` per field, each a Save as the dialog's
 * (ControlDeps.sbx).
 */
export function sbxVerbs(deps: ControlDeps, refFrom: RefFrom): HandlersOf<"sbx-"> {
  /** What the SBX Settings dialog waits for before it shows its fields (SbxSettingsDialog's setup),
   *  which only the user can set up there. Returns the reading, which the Save takes the
   *  organization from. */
  const readySbx = async (found: Project): Promise<SbxReading> => {
    const reading = await deps.sbx.status(found);
    const { status } = reading;
    const missing = sbxNotReady(status);
    if (missing) {
      throw new ControlError("bad_args", `${missing}: the user sets it up in ${found.name}'s SBX Settings in TET`);
    }
    const blocked = sbxBlocked(status.blockers, status.organization);
    if (blocked !== undefined) {
      throw new ControlError("bad_args", blocked);
    }
    return reading;
  };

  /** Each project's edits one after another: each writes the whole settings it read. */
  const edits = new Map<string, Promise<unknown>>();

  /**
   * One SBX Settings field changed, then saved as the dialog's Save does: a row that cannot be applied
   * here is left out and answered as `notApplied`. As the dialog's tabs: only once sbx is ready
   * (readySbx), and nothing but the switch while SBX is disabled. A stored value stays with its row's
   * name; a removed row's goes. Refused for a worktree before anything is read, as it takes its
   * project's (tet-json.ts's configRoot).
   */
  const editSbx = async (
    args: Record<string, unknown>,
    caller: ControlRequest["caller"],
    edit: (loaded: { settings: SbxProjectSettings; skills: SbxSkillsSettings }) => {
      settings?: SbxProjectSettings;
      skills?: SbxSkillsSettings;
      environmentValues?: Record<string, string>;
      accountHost?: string;
    },
    switching = false,
  ): Promise<Answer<ControlResults["sbx-set-enabled"]>> => {
    const { project: found, ref } = refFrom(args, caller);
    if (ref.worktree !== undefined) {
      throw new ControlError(
        "bad_args",
        `a worktree takes its SBX Settings from its project ${found.name}: change them there (--project ${found.id})`,
      );
    }
    return inTurn(edits, found.id, async () => {
      const reading = await readySbx(found);
      const settings = await deps.sbx.settings(found);
      const stored = await deps.sbx.stored(found.id);
      if (!settings.enabled && !switching) {
        throw new ControlError("bad_args", `SBX is disabled for ${found.name}: sbx-set-enabled on first`);
      }
      // Spread last: an `accountHost` given as undefined stops passing one on.
      const next = { settings, environmentValues: {}, ...stored, ...edit({ settings, skills: stored.skills }) };
      const saved = await deps.sbx.save(
        found,
        next.settings,
        {
          environment: { ...keptValues(next.settings.environment), values: next.environmentValues },
          skills: next.skills,
          accountHost: next.accountHost,
        },
        reading,
      );
      if (!saved.ok) {
        throw new ControlError("internal", saved.error);
      }
      const { problems } = saved;
      const applied = withoutProblems(next.settings, next.skills, problems);
      const restartRequired = sbxNeedsRestart(settings, stored, applied.settings, { ...next, skills: applied.skills });
      return { result: { saved: true, restartRequired, ...(Object.keys(problems).length > 0 ? { notApplied: problems } : {}) } };
    });
  };

  /** Refuses the first variable that cannot be saved beside those before it (sbxVariableRefusal),
   *  names compared as this machine does. */
  const refuseVariables = (variables: string[]): void => {
    variables.forEach((variable, index) => {
      const refusal = sbxVariableRefusal(variable, variables.slice(0, index), PLATFORM.envNamesIgnoreCase);
      if (refusal) {
        throw new ControlError("bad_args", `${refusal}: ${variable}`);
      }
    });
  };

  /** Absolute, as the dialog's folder picker gives one. */
  const absolute = (value: string): string => {
    if (!path.isAbsolute(value)) {
      throw new ControlError("bad_args", `not an absolute path: ${value}`);
    }
    return value;
  };

  return {
    // The machine's, not a project's (readSbxSignedIn).
    "sbx-accounts-list": async () => {
      const signedIn = await deps.sbx.signedIn();
      const account = signedIn ? await deps.sbx.signedInUser() : undefined;
      return {
        result: {
          signedIn,
          ...(account !== undefined ? { account } : {}),
          accounts: deps.sbx.accounts().map((kept) => kept.user),
        },
      };
    },

    "sbx-sign-in": async (args) => {
      const user = text(args, "user", "a Docker username");
      const account = deps.sbx.accounts().find((candidate) => candidate.user === user);
      if (!account) {
        throw new ControlError("bad_args", `no access token kept for ${user}: the user adds it in TET's SBX Settings`);
      }
      const result = await deps.sbx.signIn(account);
      if (!result.ok) {
        throw new ControlError("internal", result.error);
      }
      return {
        result: {
          signedIn: true,
          account: result.account?.user ?? user,
          ...(result.notKept !== undefined && { notKept: result.notKept }),
        },
      };
    },

    "sbx-get": async (args, caller) => {
      const found = refFrom(args, caller).project;
      const stored = await deps.sbx.stored(found.id);
      const [reading, settings] = await Promise.all([deps.sbx.status(found), deps.sbx.settings(found)]);
      const problems = await deps.sbx.problems(found, settings, stored.skills, stored, reading);
      return { result: { status: reading.status, settings, stored, problems } };
    },

    "sbx-set-enabled": async (args, caller) => {
      const enabled = onOff(args, "value");
      // As the dialog's switch, locked where no agent runs on this machine.
      if (!enabled && !(await deps.sbx.anyAgentInstalled())) {
        throw new ControlError("bad_args", "no agent is installed on this machine, so SBX cannot be disabled");
      }
      return editSbx(args, caller, ({ settings }) => ({ settings: { ...settings, enabled } }), true);
    },

    "sbx-set-ports": (args, caller) => {
      const ports = list(args, "ports").map((entry) => {
        const [host, container, ...rest] = entry.split(":").map((side) => side.trim());
        if (rest.length > 0 || container === undefined) {
          throw new ControlError("bad_args", `not <host>:<container>: ${entry}`);
        }
        const refusal = sbxPortRefusal({ host, container });
        if (refusal) {
          throw new ControlError("bad_args", `${refusal}: ${entry}`);
        }
        return { host, container };
      });
      return editSbx(args, caller, ({ settings }) => ({ settings: { ...settings, ports } }));
    },

    "sbx-set-paths": (args, caller) => {
      const paths = list(args, "paths").map((entry) => {
        // The last colon: a Windows path has its own.
        const at = entry.lastIndexOf(":");
        const access = SBX_ACCESS.find((candidate) => candidate === entry.slice(at + 1));
        if (at < 0 || access === undefined) {
          throw new ControlError("bad_args", `not <path>:<ro|rw>: ${entry}`);
        }
        return { path: absolute(entry.slice(0, at)), access };
      });
      return editSbx(args, caller, ({ settings }) => ({ settings: { ...settings, paths } }));
    },

    "sbx-set-hosts": (args, caller) => {
      const hosts = list(args, "hosts")
        .map((host) => host.trim())
        .filter(Boolean);
      return editSbx(args, caller, ({ settings }) => ({ settings: { ...settings, hosts } }));
    },

    "sbx-set-environment": (args, caller) => {
      // `NAME=value` types a value as the dialog's field does (an empty one keeps the stored one);
      // the first `=` splits, so a value may hold more. Safe from a sandbox too: an agent there can
      // already set any variable for its own processes, and these reach only its project's
      // sandboxes.
      const entries = list(args, "environment").map((entry) => {
        const at = entry.indexOf("=");
        return at < 0 ? { env: entry.trim(), value: "" } : { env: entry.slice(0, at).trim(), value: entry.slice(at + 1) };
      });
      const variables = entries.map(({ env }) => env);
      const environmentValues = Object.fromEntries(entries.filter(({ value }) => value !== "").map(({ env, value }) => [env, value]));
      return editSbx(args, caller, ({ settings }) => {
        refuseVariables(variables);
        return { settings: { ...settings, environment: variables }, environmentValues };
      });
    },

    "sbx-set-mcp": async (args, caller) => {
      // The first `=` splits, so a URL may hold more; a bare NAME has no URL to register from.
      const servers = list(args, "servers").map((entry) => {
        const at = entry.indexOf("=");
        return at < 0 ? { name: entry.trim(), url: "" } : { name: entry.slice(0, at).trim(), url: entry.slice(at + 1).trim() };
      });
      servers.forEach((server, index) => {
        const refusal = server.name === "" ? "needs a name" : sbxMcpRefusal(server, servers.slice(0, index));
        if (refusal) {
          throw new ControlError("bad_args", `${refusal}: ${server.name || server.url}`);
        }
      });
      const saved = await editSbx(args, caller, ({ settings }) => ({ settings: { ...settings, mcp: servers } }));
      if (args.auth !== true) {
        return saved;
      }
      // Of what the Save kept, the servers that still want a sign-in, one after the other: each
      // browser flow waits on the user.
      const found = refFrom(args, caller).project;
      const kept = (await deps.sbx.settings(found)).mcp.map((server) => server.name);
      const registered = await deps.sbx.mcpRegistered();
      const needing = (registered ?? []).filter((server) => kept.includes(server.name) && server.status === SBX_MCP_NEEDS_AUTH);
      const notSignedIn: Record<string, string> = {};
      for (const { name } of needing) {
        const signedIn = await deps.sbx.mcpSignIn(name);
        if (!signedIn.ok) {
          notSignedIn[name] = signedIn.error;
        }
      }
      return {
        ...saved,
        result: {
          ...saved.result,
          signedIn: needing.map((server) => server.name).filter((name) => notSignedIn[name] === undefined),
          ...(Object.keys(notSignedIn).length > 0 ? { notSignedIn } : {}),
        },
      };
    },

    "sbx-set-skills": (args, caller) => {
      const kind = oneOf(args, "kind", "kind", SBX_SKILLS_KINDS);
      const access = oneOf(args, "access", "access", ["off", ...SBX_ACCESS]);
      return editSbx(args, caller, ({ skills }) => ({
        skills: { ...skills, [kind]: access === "off" ? false : access },
      }));
    },

    "sbx-set-skills-folder": (args, caller) => {
      const typed = optionalText(args, "path");
      const folder = typed === undefined ? undefined : absolute(typed);
      return editSbx(args, caller, ({ skills }) => {
        const next = { ...skills, skillsFolder: folder };
        if (folder === undefined) {
          delete next.skillsFolder;
        }
        return { skills: next };
      });
    },

    "sbx-set-account": async (args, caller) => {
      const passed = onOff(args, "value");
      const { project } = refFrom(args, caller);
      const accountHost = passed ? await deps.sbx.projectAccountHost(project.id) : undefined;
      // As the dialog's checkbox, locked where there is none.
      if (passed && accountHost === undefined) {
        throw new ControlError("bad_args", `${project.name}'s host has no account in TET: the user adds one under Accounts in Settings`);
      }
      return editSbx(args, caller, () => ({ accountHost }));
    },
  };
}
