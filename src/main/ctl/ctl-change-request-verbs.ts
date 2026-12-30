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
import { listVerbs, trackedFilter, trackedVerbs } from "./ctl-tracked-verbs";
import {
  ControlError,
  numberArg,
  onOff,
  optionalText,
  refusable,
  requireConfirm,
  repositoryOf,
  text,
  type ControlDeps,
  type HandlersOf,
  type OwnedTab,
  type RefFrom,
} from "./ctl-verb";

/** `change-requests-list`'s filter: an issue's (trackedFilter), and the reviewer. */
function changeRequestFilter(args: Record<string, unknown>): ChangeRequestFilter {
  const reviewer = optionalText(args, "reviewer");
  return { ...trackedFilter(args, CHANGE_REQUEST_STATE_FILTERS), ...(reviewer === undefined ? {} : { reviewer }) };
}

/** The change request verbs: those an issue has too (`trackedVerbs`), and the host's own. */
export function changeRequestVerbs(deps: ControlDeps, refFrom: RefFrom, ownedTab: OwnedTab): HandlersOf<"change-requests-"> {
  const shared = trackedVerbs("change-request", deps, refFrom, ownedTab);
  const lists = listVerbs(
    deps.changeRequests,
    changeRequestFilter,
    ({ number, title, url, updatedAt, checks }) => ({ number, title, url, updatedAt, checks }),
    refFrom,
  );
  const requestNumber = (args: Record<string, unknown>): number => numberArg(args, "pull or merge request");

  return {
    "change-requests-read": shared.read,
    "change-requests-mark-seen": shared["mark-seen"],
    "change-requests-field-options": shared["field-options"],
    "change-requests-set-field": shared["set-field"],
    "change-requests-update": shared.update,
    "change-requests-comment": shared.comment,
    "change-requests-edit-comment": shared["edit-comment"],
    "change-requests-delete-comment": shared["delete-comment"],
    "change-requests-open": shared.open,
    "change-requests-send-to-agent": shared["send-to-agent"],
    "change-requests-link-session": shared["link-session"],
    "change-requests-unlink-session": shared["unlink-session"],
    "change-requests-session": shared.session,
    "change-requests-list": lists.list,
    "change-requests-latest": lists.latest,
    "change-requests-filter-options": lists["filter-options"],
    "change-requests-unread": lists.unread,

    // What is left out is what the dialog starts with (askChangeRequest in the renderer's
    // git/ChangeRequest.tsx).
    "change-requests-create": async (args, caller) => {
      const { ref, project } = refFrom(args, caller);
      const title = text(args, "title", "title").trim();
      const asked = optionalText(args, "from");
      // Read now: this state pushes what the caller just committed.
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
      const starting = startingOptions(kind, project.changeRequestOptions);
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
      if (applied.autoMerge) {
        requireConfirm(
          args,
          `the host merges it once its checks passed, which is not taken back (--${CHANGE_REQUEST_OPTION_FLAGS.autoMerge} off leaves that out).`,
        );
      }
      const description = (optionalText(args, "description") ?? "").trim();
      const created = await deps.createChangeRequest(ref, { ...applied, title, description });
      if (!created.ok) {
        const login = created.loginUrl === undefined ? "" : `; the push of ${from} wants a login: push it yourself, or ask the user to`;
        throw new ControlError("bad_args", `${created.error}${login}`);
      }
      const { number, url, assignError, reviewError, approveError, autoMergeError } = created;
      return { result: { created: number, url, ...applied, assignError, reviewError, approveError, autoMergeError } };
    },

    "change-requests-delete": (args, caller) => {
      const { project } = refFrom(args, caller);
      const number = requestNumber(args);
      requireConfirm(args, `deleting merge request !${number} removes it from the host for good.`);
      return refusable(async () => {
        await deps.changeRequests.delete(project.id, number);
        return { result: { deleted: number } };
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
      requireConfirm(args, `merging ${number} is not taken back.`);
      return refusable(async () => {
        await deps.changeRequests.merge(project.id, number, auto);
        return { result: auto ? { autoMerge: number } : { merged: number } };
      });
    },
  };
}
