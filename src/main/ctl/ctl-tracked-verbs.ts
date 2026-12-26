import {
  ISSUE_STATES,
  type TrackedChange,
  type TrackedDetail,
  type TrackedFieldValue,
  type TrackedKind,
} from "../../shared/types/providers";
import type { LinkKind } from "../../shared/types/terminals";
import {
  bringToFront,
  ControlError,
  list,
  numberArg,
  oneOf,
  labelsArg,
  openableAgent,
  optionalText,
  refusable,
  requireConfirm,
  text,
  withoutAvatars,
  type ControlDeps,
  type Handler,
  type OwnedTab,
  type RefFrom,
} from "./ctl-verb";

/** How the verbs of a kind word it: what one is, where it lives, and what its verbs start with. */
const WORDS: Record<TrackedKind, { noun: string; host: string; verbs: string }> = {
  issue: { noun: "issue", host: "tracker", verbs: "issues" },
  "change-request": { noun: "pull or merge request", host: "host", verbs: "change-requests" },
};

/**
 * What `*-set-field` sets the field to, as its kind takes it (`TrackedFieldValue`): the values given,
 * or none for a pick to empty and for the rest to take it off.
 */
function fieldValue(detail: TrackedDetail, fieldId: string, args: Record<string, unknown>, missing: string): TrackedFieldValue {
  const field = detail.fields.find((candidate) => candidate.id === fieldId);
  if (!field) {
    throw new ControlError("bad_args", missing);
  }
  if (!field.editable) {
    throw new ControlError("bad_args", `the field ${field.name} cannot be changed`);
  }
  const values = list(args, "value");
  const single = (): string | null => {
    if (values.length > 1) {
      throw new ControlError("bad_args", `the field ${field.name} takes one value`);
    }
    return values[0] ?? null;
  };
  switch (field.kind) {
    case "pick":
      if (values.length > 1 && !field.several) {
        throw new ControlError("bad_args", `the field ${field.name} takes one value`);
      }
      return values;
    case "text":
    case "date":
    case "duration":
      return single();
    case "number": {
      const typed = single();
      const number = typed === null ? null : Number(typed);
      if (number !== null && !Number.isFinite(number)) {
        throw new ControlError("bad_args", `not a number: ${typed}`);
      }
      return number;
    }
    case "flag": {
      const typed = single();
      if (typed !== "on" && typed !== "off") {
        throw new ControlError("bad_args", `the field ${field.name} takes on or off`);
      }
      return typed === "on";
    }
    case "timelog": {
      const remove = optionalText(args, "remove");
      if (remove !== undefined) {
        return { remove };
      }
      const timeSpent = single();
      if (timeSpent === null) {
        throw new ControlError("bad_args", `the field ${field.name} takes the time spent, or --remove <id of a booking>`);
      }
      const spentAt = optionalText(args, "date");
      const summary = optionalText(args, "summary");
      return {
        timeSpent,
        ...(spentAt === undefined ? {} : { spentAt }),
        ...(summary === undefined ? {} : { summary }),
      };
    }
  }
}

/**
 * The verbs linking a session to the project's issue, change request or contact, as `*-link-session`,
 * `*-unlink-session` and `*-session` name them: on a tab of the repository or worktree `refFrom` finds
 * (`ownedTab`), the one of its kind `numberOf` reads.
 */
export function linkVerbs(
  kind: LinkKind,
  numberOf: (args: Record<string, unknown>) => number,
  deps: Pick<ControlDeps, "linkedSession">,
  refFrom: RefFrom,
  ownedTab: OwnedTab,
) {
  return {
    "link-session": ((args, caller) => {
      const number = numberOf(args);
      const { tabs, tabId } = ownedTab(args, caller);
      const linked = tabs.link(tabId, { kind, number });
      if (!linked.ok) {
        throw new ControlError("bad_args", linked.error);
      }
      // Undefined fields are left out of the JSON answer.
      return { result: { linked: number, tabId, movedFrom: linked.movedFrom, replacedSession: linked.replacedSession } };
    }) satisfies Handler,

    "unlink-session": ((args, caller) => {
      const number = numberOf(args);
      const { tabs, tabId } = ownedTab(args, caller);
      const unlinked = tabs.unlink(tabId, { kind, number });
      if (!unlinked.ok) {
        throw new ControlError("bad_args", unlinked.error);
      }
      return { result: { unlinked: number, tabId } };
    }) satisfies Handler,

    session: ((args, caller) => {
      const { project } = refFrom(args, caller);
      const session = deps.linkedSession(project.id, { kind, number: numberOf(args) });
      if (!session) {
        return { result: null };
      }
      const { worktree, tabId, agentId, title, archived } = session;
      return { result: { ...(worktree !== undefined && { worktree }), tabId, agentId, title, archived } };
    }) satisfies Handler,
  };
}

/** What a section's filter narrows an issue and a change request by alike, as `*-list` words it: the open
 *  ones, until `--state` says more. */
export function trackedFilter<State extends string>(
  args: Record<string, unknown>,
  states: readonly State[],
): { state?: Exclude<State, "all">; author?: string; assignee?: string; labels: string[] } {
  const state = args.state === undefined ? "open" : oneOf(args, "state", "state", states);
  const author = optionalText(args, "author");
  const assignee = optionalText(args, "assignee");
  return {
    ...(state === "all" ? {} : { state: state as Exclude<State, "all"> }),
    ...(author === undefined ? {} : { author }),
    ...(assignee === undefined ? {} : { assignee }),
    labels: labelsArg(args),
  };
}

/**
 * The verbs reading a section's list, as `issues-*` and `change-requests-*` name them: `filterOf` reads
 * its filter, `unreadOf` picks what `*-unread` answers of a row.
 */
export function listVerbs<Filter, Row extends object, Latest, Options, Unread>(
  ops: {
    list(projectId: string, filter: Filter): Promise<Row[]>;
    latest(projectId: string, filter: Filter): Promise<Latest>;
    filterOptions(projectId: string): Promise<Options>;
    unread(projectId: string): Promise<Row[]>;
  },
  filterOf: (args: Record<string, unknown>) => Filter,
  unreadOf: (row: Row) => Unread,
  refFrom: RefFrom,
) {
  return {
    list: ((args, caller) => {
      const { project } = refFrom(args, caller);
      const filter = filterOf(args);
      return refusable(async () => ({ result: (await ops.list(project.id, filter)).map(withoutAvatars) }));
    }) satisfies Handler,

    latest: ((args, caller) => {
      const { project } = refFrom(args, caller);
      const filter = filterOf(args);
      return refusable(async () => ({ result: await ops.latest(project.id, filter) }));
    }) satisfies Handler,

    "filter-options": ((args, caller) => {
      const { project } = refFrom(args, caller);
      return refusable(async () => ({ result: await ops.filterOptions(project.id) }));
    }) satisfies Handler,

    unread: ((args, caller) => {
      const { project } = refFrom(args, caller);
      return refusable(async () => ({ result: (await ops.unread(project.id)).map(unreadOf) }));
    }) satisfies Handler,
  };
}

/**
 * The verbs issues and change requests share, as `issues-*` and `change-requests-*` name them: the host
 * is the project's, so the verbs asking it act on the project of the repository or worktree `refFrom`
 * finds (resolveCallerRef), whichever of them that is; those linking a session act on a tab there
 * (`ownedTab`).
 */
export function trackedVerbs(kind: TrackedKind, deps: ControlDeps, refFrom: RefFrom, ownedTab: OwnedTab) {
  const { noun, host, verbs } = WORDS[kind];
  const ops = deps.tracked[kind];
  const numberOf = (args: Record<string, unknown>): number => numberArg(args, noun);

  return {
    ...linkVerbs(kind, numberOf, deps, refFrom, ownedTab),

    read: ((args, caller) => {
      const { project } = refFrom(args, caller);
      const number = numberOf(args);
      return refusable(async () => ({ result: withoutAvatars((await ops.read(project.id, number)).detail) }));
    }) satisfies Handler,

    "mark-seen": ((args, caller) => {
      const { project } = refFrom(args, caller);
      const number = optionalText(args, "number") === undefined ? undefined : numberOf(args);
      return refusable(async () => {
        await ops.markSeen(project.id, number);
        return { result: { seen: number ?? ("all" as const) } };
      });
    }) satisfies Handler,

    "field-options": ((args, caller) => {
      const { project } = refFrom(args, caller);
      const number = numberOf(args);
      const fieldId = text(args, "field", "field");
      return refusable(async () => ({ result: { options: await ops.fieldOptions(project.id, number, fieldId) } }));
    }) satisfies Handler,

    "set-field": ((args, caller) => {
      const { project } = refFrom(args, caller);
      const number = numberOf(args);
      const fieldId = text(args, "field", "field");
      return refusable(async () => {
        const missing = `${ops.nameOf(number)} has no field ${fieldId} (see ${verbs}-read)`;
        const value = fieldValue((await ops.read(project.id, number)).detail, fieldId, args, missing);
        await ops.setField(project.id, number, fieldId, value);
        return { result: { set: fieldId, value } };
      });
    }) satisfies Handler,

    update: ((args, caller) => {
      const { project } = refFrom(args, caller);
      const number = numberOf(args);
      const title = optionalText(args, "title");
      const state = args.state === undefined ? undefined : oneOf(args, "state", "state", ISSUE_STATES);
      const change: TrackedChange = {
        ...(title === undefined ? {} : { title }),
        // Empty is a text too: it empties its own.
        ...(typeof args.description === "string" ? { description: args.description } : {}),
        ...(state === undefined ? {} : { state }),
      };
      if (Object.keys(change).length === 0) {
        throw new ControlError("bad_args", "nothing to change: pass --title, --description or --state");
      }
      return refusable(async () => {
        await ops.update(project.id, number, change);
        return { result: { updated: number } };
      });
    }) satisfies Handler,

    comment: ((args, caller) => {
      const { project } = refFrom(args, caller);
      const number = numberOf(args);
      const body = text(args, "body", "comment text");
      const internal = args.internal === true;
      return refusable(async () => {
        await ops.comment(project.id, number, body, internal);
        return { result: { commented: number, internal } };
      });
    }) satisfies Handler,

    "edit-comment": ((args, caller) => {
      const { project } = refFrom(args, caller);
      const id = text(args, "commentId", "comment id");
      const body = text(args, "body", "comment text");
      return refusable(async () => {
        await ops.editComment(project.id, id, body);
        return { result: { edited: id } };
      });
    }) satisfies Handler,

    "delete-comment": ((args, caller) => {
      const { project } = refFrom(args, caller);
      const id = text(args, "commentId", "comment id");
      requireConfirm(args, `deleting a comment removes it from the ${host} for good.`);
      return refusable(async () => {
        await ops.deleteComment(project.id, id);
        return { result: { deleted: id } };
      });
    }) satisfies Handler,

    open: ((args, caller) => {
      const { ref } = refFrom(args, caller);
      const number = numberOf(args);
      const keep = args.keep === true;
      deps.openTracked(ref, { kind, number }, keep, args.background === true);
      return { result: { opened: number, keep } };
    }) satisfies Handler,

    "send-to-agent": (async (args, caller) => {
      const { ref } = refFrom(args, caller);
      const number = numberOf(args);
      const agent = openableAgent(deps, args, caller);
      if (!agent.terminal) {
        throw new ControlError("bad_args", `a ${agent.id} tab takes no ${noun}`);
      }
      const opened = await deps.sendTrackedToAgent(ref, { kind, number }, agent.id, caller.side.holdsTabs);
      if (!opened.ok) {
        throw new ControlError("bad_args", opened.error);
      }
      bringToFront(deps, args, ref, opened.tab.tabId);
      return { result: opened.tab };
    }) satisfies Handler,
  };
}
