import type { ControlRequest } from "../../shared/ctl";
import { projectRef, sameProjectRef, worktreeOf, type Project, type ProjectRef } from "../../shared/types/project";
import { turnMarked } from "../../shared/types/terminals";
import {
  callerRef,
  ControlError,
  refuseUnsaved,
  repositoryOf,
  seenPath,
  tetWorktree,
  text,
  type ControlDeps,
  type HandlersOf,
  type RefFrom,
} from "./ctl-verb";

/** The worktree verbs: add, delete, and the merge an agent runs. */
export function worktreeVerbs(deps: ControlDeps, refFrom: RefFrom): HandlersOf<"worktrees-"> {
  const project = (args: Record<string, unknown>, caller: ControlRequest["caller"]): Project => refFrom(args, caller).project;
  const repository = (ref: ProjectRef) => repositoryOf(deps, ref);

  return {
    "worktrees-add": async (args, caller) => {
      const branch = text(args, "branch", "branch");
      const added = await deps.addWorktree(project(args, caller).id, branch);
      if (!added.ok) {
        throw new ControlError("bad_args", added.error);
      }
      const worktree = worktreeOf(added.project, projectRef(added.project.id, added.worktree));
      if (!worktree) {
        throw new ControlError("bad_args", "could not add the worktree");
      }
      return { result: { projectId: added.project.id, worktree: worktree.key, branch: worktree.branch ?? branch, path: worktree.path } };
    },

    // Named by its branch within the project, so a worktree of another repository cannot be
    // reached. Not the caller's own: it would end the caller's tab before the folder can go.
    "worktrees-delete": async (args, caller) => {
      const found = project(args, caller);
      const branch = text(args, "branch", "branch");
      const { ref } = tetWorktree(found, branch);
      if (sameProjectRef(ref, callerRef(caller))) {
        throw new ControlError("bad_args", "a worktree cannot delete itself: run this from another tab of its project");
      }
      refuseUnsaved(deps, [ref], "nothing was deleted");
      const deleted = await deps.deleteWorktree(ref, args.force === true);
      if (deleted.needsConfirmation === "uncommitted") {
        throw new ControlError("bad_args", `${branch} has uncommitted changes or submodules: pass --force to delete them too`);
      }
      if (!deleted.ok) {
        throw new ControlError("bad_args", deleted.error ?? "could not delete the worktree");
      }
      return { result: { deleted: branch } };
    },

    // Not from the worktree merged: it is deleted at the end, which would end a caller inside it.
    // Every step before the fast-forward leaves nothing to undo, so each refusal says what to do
    // and that running it again picks up where it stopped.
    "worktrees-agent-merge": async (args, caller) => {
      const found = project(args, caller);
      const name = text(args, "branch", "branch");
      const { worktree, ref } = tetWorktree(found, name);
      if (sameProjectRef(ref, callerRef(caller))) {
        throw new ControlError(
          "bad_args",
          `worktrees-agent-merge cannot run from the worktree it merges: it deletes the worktree when done, which would close this tab. Run "tet-ctl worktrees-agent-merge ${name}" from another tab of the project, or ask the user to.`,
        );
      }
      const branch = worktree.branch;
      if (branch === undefined) {
        throw new ControlError(
          "bad_args",
          `the worktree ${name} has no branch checked out, so there is nothing to merge: check one out there or delete the worktree`,
        );
      }
      const main = repository(projectRef(found.id));
      const listed = main.getState().worktrees;
      const base = listed.find((entry) => entry.key === worktree.key)?.base;
      if (base === undefined) {
        throw new ControlError("bad_args", `${branch} has no recorded base, so TET cannot tell where it goes: merge it with git yourself`);
      }
      const checkedOut = listed.find((entry) => entry.isRepository)?.branch;
      if (checkedOut !== base) {
        throw new ControlError(
          "bad_args",
          `the repository has ${checkedOut ?? "a detached HEAD"} checked out, not ${branch}'s base ${base}: run "git switch ${base}" there, or ask the user, then run this again`,
        );
      }
      const own = repository(ref);
      // Read now: the caller may have committed just before this.
      const state = await own.refresh();
      if (state.operation !== undefined) {
        throw new ControlError(
          "bad_args",
          `a ${state.operation} is in progress in ${worktree.path}: resolve and commit it (or abort it with git), then run this again`,
        );
      }
      if (state.changes.length > 0) {
        throw new ControlError(
          "bad_args",
          `${branch} has uncommitted changes, nothing was merged: have them committed or stashed there (by its agent or the user), then run this again`,
        );
      }
      // One waiting for an answer too: deleting the worktree closes its tab.
      const busy = deps.tabManagers.get(ref)?.inspect().find(turnMarked);
      if (busy) {
        throw new ControlError(
          "bad_args",
          `an agent in ${branch} is mid-turn or waiting for an answer (tab ${busy.tabId}), nothing was merged: wait until it is done, then run this again`,
        );
      }
      refuseUnsaved(deps, [ref], "nothing was merged");

      const merged = await own.merge({ name: base });
      if (!merged.ok) {
        const conflicts = own.getState();
        if (conflicts.operation !== "merge") {
          throw new ControlError("bad_args", `${merged.error} — ${branch} is unchanged`);
        }
        // Where the caller sees the worktree: mounted into its sandbox if it would not.
        const at = await seenPath(deps, caller, worktree.path);
        return {
          result: {
            status: "conflicts",
            path: at,
            files: conflicts.changes.filter((change) => change.status === "conflicted").map((change) => change.path),
            next: `resolve the conflicts in ${at}, git add and git commit them there (or git merge --abort), then run "tet-ctl worktrees-agent-merge ${branch}" again`,
          },
        };
      }
      const markers = await own.conflictMarkers({ name: base });
      if (markers.length > 0) {
        throw new ControlError(
          "bad_args",
          `conflict markers are left in ${markers.join(", ")} of ${branch}, ${base} is unchanged: remove them, commit, then run this again`,
        );
      }
      const forwarded = await main.merge({ name: branch }, base);
      if (!forwarded.ok) {
        throw new ControlError(
          "bad_args",
          `${forwarded.error} — the merge is committed in ${branch}, ${base} is unchanged: commit or stash what is in the way in the repository if anything is, then run this again`,
        );
      }
      const deleted = await deps.deleteWorktree(ref, false);
      if (!deleted.ok) {
        const why =
          deleted.needsConfirmation === "uncommitted"
            ? `it has uncommitted changes since, or submodules: look at them, then run "tet-ctl worktrees-delete ${branch}" (--force if they can go)`
            : `${deleted.error ?? "unknown error"}: run "tet-ctl worktrees-delete ${branch}"`;
        throw new ControlError("bad_args", `${branch} is merged into ${base}, but its worktree could not be deleted — ${why}`);
      }
      return { result: { status: "merged", base, branch } };
    },
  };
}
