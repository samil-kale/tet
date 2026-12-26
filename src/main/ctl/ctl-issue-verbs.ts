import * as path from "node:path";
import { ISSUE_STATE_FILTERS } from "../../shared/types/providers";
import { notOpenMessage } from "../store/runtime-ref";
import { listVerbs, trackedFilter, trackedVerbs } from "./ctl-tracked-verbs";
import {
  ControlError,
  numberArg,
  optionalText,
  refusable,
  requireConfirm,
  text,
  type ControlDeps,
  type HandlersOf,
  type OwnedTab,
  type RefFrom,
} from "./ctl-verb";

/**
 * The issue verbs: those a change request has too (`trackedVerbs`), and the tracker's own. The tracker
 * is the project's, so the verbs asking it act on the project of the repository or worktree `refFrom`
 * finds (resolveCallerRef), whichever of them that is.
 */
export function issueVerbs(deps: ControlDeps, refFrom: RefFrom, ownedTab: OwnedTab): HandlersOf<"issues-"> {
  const shared = trackedVerbs("issue", deps, refFrom, ownedTab);
  const lists = listVerbs(
    deps.issues,
    (args) => trackedFilter(args, ISSUE_STATE_FILTERS),
    ({ number, title, url, updatedAt }) => ({ number, title, url, updatedAt }),
    refFrom,
  );
  const issueNumber = (args: Record<string, unknown>): number => numberArg(args, "issue");

  return {
    "issues-read": shared.read,
    "issues-mark-seen": shared["mark-seen"],
    "issues-field-options": shared["field-options"],
    "issues-set-field": shared["set-field"],
    "issues-update": shared.update,
    "issues-comment": shared.comment,
    "issues-edit-comment": shared["edit-comment"],
    "issues-delete-comment": shared["delete-comment"],
    "issues-open": shared.open,
    "issues-send-to-agent": shared["send-to-agent"],
    "issues-link-session": shared["link-session"],
    "issues-unlink-session": shared["unlink-session"],
    "issues-session": shared.session,
    "issues-list": lists.list,
    "issues-latest": lists.latest,
    "issues-filter-options": lists["filter-options"],
    "issues-unread": lists.unread,

    "issues-set-source": (args, caller) => {
      const { project } = refFrom(args, caller);
      const source = optionalText(args, "source") ?? "";
      return refusable(async () => ({ result: { source: (await deps.issues.setSource(project.id, source)) ?? null } }));
    },

    "issues-get-source": (args, caller) => {
      const { project } = refFrom(args, caller);
      return refusable(async () => ({ result: await deps.issues.tracker(project.id) }));
    },

    "issues-image": (args, caller) => {
      const { project } = refFrom(args, caller);
      const source = text(args, "source", "image address");
      return refusable(async () => ({ result: { dataUrl: await deps.tracked.issue.image(project.id, source) } }));
    },

    "issues-create": (args, caller) => {
      const { project } = refFrom(args, caller);
      const title = text(args, "title", "title");
      const description = optionalText(args, "description") ?? "";
      const confidential = args.confidential === true;
      return refusable(async () => ({ result: { created: await deps.issues.create(project.id, title, description, confidential) } }));
    },

    "issues-delete": (args, caller) => {
      const { project } = refFrom(args, caller);
      const number = issueNumber(args);
      requireConfirm(args, `deleting #${number} removes it from the tracker for good.`);
      return refusable(async () => {
        await deps.issues.delete(project.id, number);
        return { result: { deleted: number } };
      });
    },

    "issues-upload": (args, caller) => {
      const { project, ref } = refFrom(args, caller);
      const root = deps.projectRefPath(ref);
      if (root === undefined) {
        throw new ControlError("not_found", notOpenMessage(deps.store, ref));
      }
      const file = path.resolve(root, text(args, "path", "path"));
      return refusable(async () => {
        const markdown = await deps.issues.upload(project.id, path.basename(file), await caller.side.readFile(root, file));
        return { result: { markdown } };
      });
    },
  };
}
