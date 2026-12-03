import { CHANGE_REQUEST_OPTION_FLAGS } from "../../shared/ctl";
import {
  applicableOptions,
  CHANGE_REQUEST_STATE_FILTERS,
  changeRequestRefusal,
  startingOptions,
  type ChangeRequestFilter,
  type ChangeRequestOption,
  type ChangeRequestPeople,
} from "../../shared/types/providers";
import { trackedVerbs } from "./ctl-tracked-verbs";
import {
  ControlError,
  labelsArg,
  numberArg,
  onOff,
  oneOf,
  optionalText,
  refusable,
  repositoryOf,
  text,
  withoutAvatars,
  type ControlDeps,
  type HandlersOf,
  type OwnedTab,
  type RefFrom,
} from "./ctl-verb";

/** The section's filter as `change-requests-list` words it: the open ones, until `--state` says more. */
function changeRequestFilter(args: Record<string, unknown>): ChangeRequestFilter {
  const state = args.state === undefined ? "open" : oneOf(args, "state", "state", CHANGE_REQUEST_STATE_FILTERS);
  const author = optionalText(args, "author");
  const assignee = optionalText(args, "assignee");
  const reviewer = optionalText(args, "reviewer");
  return {
    ...(state === "all" ? {} : { state }),
    ...(author === undefined ? {} : { author }),
    ...(assignee === undefined ? {} : { assignee }),
    ...(reviewer === undefined ? {} : { reviewer }),
    labels: labelsArg(args),
  };
}

/**
 * The change request verbs: those an issue has too (`trackedVerbs`), and the host's own, as the issue
 * verbs (ctl-issue-verbs.ts).
 */
export function changeRequestVerbs(deps: ControlDeps, refFrom: RefFrom, ownedTab: OwnedTab): HandlersOf<"change-requests-"> {
  const shared = trackedVerbs("change-request", deps, refFrom, ownedTab);
  const requestNumber = (args: Record<string, unknown>): number => numberArg(args, "pull or merge request");

  return {
    "change-requests-read": shared.read,
    "change-requests-mark-seen": shared["mark-seen"],
    "change-requests-field-options": shared["field-options"],
    "change-requests-set-field": shared["set-field"],
    "change-requests-update": shared.update,
    "change-requests-edit-comment": shared["edit-comment"],
    "change-requests-delete-comment": shared["delete-comment"],
    "change-requests-open": shared.open,
    "change-requests-send-to-agent": shared["send-to-agent"],
    "change-requests-link-session": shared["link-session"],
    "change-requests-unlink-session": shared["unlink-session"],
    "change-requests-session": shared.session,

    "change-requests-list": (args, caller) => {
      const { project } = refFrom(args, caller);
      const filter = changeRequestFilter(args);
      return refusable(async () => ({ result: (await deps.changeRequests.list(project.id, filter)).map(withoutAvatars) }));
    },

    "change-requests-latest": (args, caller) => {
      const { project } = refFrom(args, caller);
      const filter = changeRequestFilter(args);
      return refusable(async () => ({ result: await deps.changeRequests.latest(project.id, filter) }));
    },

    "change-requests-filter-options": (args, caller) => {
      const { project } = refFrom(args, caller);
      return refusable(async () => ({ result: await deps.changeRequests.filterOptions(project.id) }));
    },

    "change-requests-unread": (args, caller) => {
      const { project } = refFrom(args, caller);
      return refusable(async () => {
        const unread = await deps.changeRequests.unread(project.id);
        return { result: unread.map(({ number, title, url, updatedAt, checks }) => ({ number, title, url, updatedAt, checks })) };
      });
    },

    // As the dialog opens one (askChangeRequest in the renderer's git/ChangeRequest.tsx): what is left out
    // is what it starts with.
    "change-requests-create": async (args, caller) => {
      const { ref } = refFrom(args, caller);
      const title = text(args, "title", "title").trim();
      const asked = optionalText(args, "from");
      // Read now: what the caller just committed is pushed by this state.
      const { head } = await repositoryOf(deps, ref).refresh();
      const from = asked ?? head;
      const target = deps.changeRequestTarget(ref, asked);
      if ("refusal" in target) {
        throw new ControlError("bad_args", target.refusal);
      }
      const { kind } = target;
      const [found, people] = await Promise.all([deps.findChangeRequest(ref, from), deps.changeRequestPeople(ref, from)]);
      const refusal = changeRequestRefusal(target, found);
      if (refusal !== undefined) {
        throw new ControlError("bad_args", refusal);
      }
      // Empty is nobody.
      const person = (role: keyof ChangeRequestPeople): string | undefined =>
        args[role] === undefined && people.ok ? people[role] : optionalText(args, role);
      const starting = startingOptions(kind, deps.settings.get().git);
      const option = (id: ChangeRequestOption, offered = true): boolean => {
        const flag = CHANGE_REQUEST_OPTION_FLAGS[id];
        const on = args[flag] === undefined ? starting[id] : onOff(args, flag);
        if (on && !offered) {
          throw new ControlError("bad_args", `--${flag}: the host has none for a ${kind.noun}`);
        }
        return on;
      };
      const applied = applicableOptions({
        from,
        into: optionalText(args, "into") ?? target.into,
        assignee: person("assignee"),
        reviewer: person("reviewer"),
        draft: option("draft"),
        autoMerge: option("autoMerge"),
        squash: option("squash"),
        approve: option("approve", kind.selfApproval),
        deleteSourceBranch: option("deleteSourceBranch", kind.deletesSourceBranch),
      });
      if (applied.autoMerge && args.confirm !== true) {
        throw new ControlError(
          "bad_args",
          `the host merges it once its checks passed, which is not taken back. Ask the user, then pass --confirm, or --${CHANGE_REQUEST_OPTION_FLAGS.autoMerge} off.`,
        );
      }
      const description = (optionalText(args, "body") ?? "").trim();
      const created = await deps.createChangeRequest(ref, { ...applied, title, description });
      if (!created.ok) {
        const login = created.loginUrl === undefined ? "" : `; the push of ${from} wants a login: push it yourself, or ask the user to`;
        throw new ControlError("bad_args", `${created.error}${login}`);
      }
      const { number, url, assignError, reviewError, approveError, autoMergeError } = created;
      return { result: { created: number, url, ...applied, assignError, reviewError, approveError, autoMergeError } };
    },

    "change-requests-comment": (args, caller) => {
      const { project } = refFrom(args, caller);
      const number = requestNumber(args);
      const body = text(args, "body", "comment text");
      const internal = args.internal === true;
      return refusable(async () => {
        await deps.tracked["change-request"].comment(project.id, number, body, internal);
        return { result: { commented: number } };
      });
    },

    "change-requests-approve": (args, caller) => {
      const { project } = refFrom(args, caller);
      const number = requestNumber(args);
      return refusable(async () => {
        await deps.changeRequests.approve(project.id, number);
        return { result: { approved: number } };
      });
    },

    "change-requests-merge": (args, caller) => {
      const { project } = refFrom(args, caller);
      const number = requestNumber(args);
      const auto = args.auto === true;
      if (args.confirm !== true) {
        throw new ControlError("bad_args", `merging ${number} is not taken back. Ask the user, then pass --confirm.`);
      }
      return refusable(async () => {
        await deps.changeRequests.merge(project.id, number, auto);
        return { result: auto ? { autoMerge: number } : { merged: number } };
      });
    },
  };
}
