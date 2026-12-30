import { errorMessage, failure } from "../../shared/errors";
import { effectivePrompt } from "../../shared/prompts";
import type { SuggestionResult } from "../../shared/types/agents";
import {
  branchRemote,
  branchRemoteBranch,
  trackOf,
  upstreamOf,
  type GitCommandResult,
  type GitLogin,
  type RepositoryState,
} from "../../shared/types/git";
import type { ProjectRef } from "../../shared/types/project";
import type {
  ChangeRequestCreateResult,
  ChangeRequestFindResult,
  ChangeRequestFollowUps,
  ChangeRequestInput,
  ChangeRequestPeople,
  ChangeRequestPeopleResult,
  ChangeRequestTargetResult,
} from "../../shared/types/providers";
import { suggestChangeRequest as suggestText } from "../agents/suggest";
import { git } from "../git/git-client";
import { hostProvider, NoAccountError, onHost, parseRemoteUrl, WRITE_HANDS_OVER, type TrackerAccounts } from "../providers/tracker";
import type { GitProvider, Tracker } from "../providers/provider";
import { notOpenMessage } from "../store/runtime-ref";
import type { ProjectStore } from "../store/project-store";
import type { SettingsAccess } from "../store/settings";
import { logFailure } from "../util/json-file";

/**
 * A pull or merge request from a local branch, the checked-out one unless named, into a branch of
 * the repository it is pushed to (`branchRemote`), on that remote's host, through the host's
 * accounts (`onHost`): what Branches' button, the checked-out branch's menu and the change requests
 * section's button ask.
 */
export interface ChangeRequestDeps {
  accounts: TrackerAccounts;
  /** The environment of an agent asked for its title and description. */
  agentEnv: (projectId: string) => Promise<NodeJS.ProcessEnv>;
  repositories: { get(ref: ProjectRef): OpenRepository | undefined };
  settings: SettingsAccess;
  store: ProjectStore;
}

/** The repository or worktree, as far as one is opened from it. */
interface OpenRepository {
  at: { path: string };
  getState(): RepositoryState;
  pushBranch(name: string, login?: GitLogin): Promise<GitCommandResult>;
}

/** Where the branch goes: its remote, that remote's host and repository path, the branch's name
 *  there (`branchRemoteBranch`), and the branch it merges into. */
interface PushTarget {
  remote: string;
  host: string;
  path: string;
  head: string;
  into: string;
}

/**
 * The repository or worktree, the push target of the local branch `from` (the checked-out one unless
 * named) and the branches of the remote but its own, or why it has none. It merges into `into`, one
 * of those; asked for none, into the one offered first: the base TET recorded when it made the branch
 * (`WorktreeInfo.base`, of the worktree it is checked out in), else the default branch, each where
 * the remote has it, else the remote's first.
 */
function targetOf(
  deps: Pick<ChangeRequestDeps, "repositories" | "store">,
  ref: ProjectRef,
  from?: string,
  into?: string,
): { repository: OpenRepository; target: PushTarget; branches: string[] } | { refusal: string } {
  const repository = deps.repositories.get(ref);
  if (!repository) {
    return { refusal: notOpenMessage(deps.store, ref) };
  }
  const state = repository.getState();
  if (from === undefined && (state.detached || state.head === "")) {
    return { refusal: "Only a checked-out branch can be opened as a pull or merge request" };
  }
  const source = from ?? state.head;
  if (!state.localBranches.includes(source)) {
    return { refusal: `There is no local branch ${source}` };
  }
  const remote = branchRemote(state, source);
  if (remote === undefined) {
    return { refusal: "This repository has no remote" };
  }
  const known = state.remotes.find((entry) => entry.name === remote);
  const parsed = known?.url === undefined ? undefined : parseRemoteUrl(known.url);
  if (!parsed) {
    return { refusal: `The remote ${remote} is on no host` };
  }
  const head = branchRemoteBranch(state, source);
  const branches = (known?.branches ?? []).filter((name) => name !== head);
  if (branches.length === 0) {
    return { refusal: `${remote} has no other branch to merge ${source} into` };
  }
  if (into !== undefined && !branches.includes(into)) {
    return { refusal: `${remote} has no branch ${into} to merge ${source} into` };
  }
  const base = state.worktrees.find((worktree) => worktree.branch === source)?.base;
  const offered = [base, state.defaultBranch?.name].find((name) => name !== undefined && branches.includes(name)) ?? branches[0];
  return { repository, target: { remote, ...parsed, head, into: into ?? offered }, branches };
}

function requireTarget(
  deps: Pick<ChangeRequestDeps, "repositories" | "store">,
  ref: ProjectRef,
  from: string,
  into?: string,
): { repository: OpenRepository; target: PushTarget } {
  const found = targetOf(deps, ref, from, into);
  if ("refusal" in found) {
    throw new Error(found.refusal);
  }
  return found;
}

/** Where it goes, and what the push target's host calls one, by its accounts' provider, without
 *  asking the host. */
export function changeRequestTarget(
  deps: Pick<ChangeRequestDeps, "accounts" | "repositories" | "store">,
  ref: ProjectRef,
  from?: string,
): ChangeRequestTargetResult {
  const found = targetOf(deps, ref, from);
  if ("refusal" in found) {
    return found;
  }
  const { host, into } = found.target;
  const provider = hostProvider(deps.accounts, host);
  return provider ? { kind: provider.changeRequests.kind, into, branches: found.branches } : { refusal: new NoAccountError(host).message };
}

export async function findChangeRequest(
  deps: Pick<ChangeRequestDeps, "accounts" | "repositories" | "store">,
  ref: ProjectRef,
  from: string,
): Promise<ChangeRequestFindResult> {
  try {
    const { target } = requireTarget(deps, ref, from);
    const { open, canCreate, noun } = await onHost(deps.accounts, target, async ({ changeRequests }, tracker) => {
      const [found, allowed] = await Promise.all([
        changeRequests.find(tracker, target.head),
        changeRequests.canCreate(tracker).catch(() => undefined),
      ]);
      return { open: found, canCreate: allowed, noun: changeRequests.kind.noun };
    });
    if (open === undefined && canCreate === false) {
      throw new Error(`This account cannot open a ${noun} in ${target.path}`);
    }
    return { ok: true, open };
  } catch (error) {
    return failure(error);
  }
}

/** Who can be assigned to it or review it, asked of its host, and of the project's last picks those
 *  still among them. */
export async function changeRequestPeople(
  deps: Pick<ChangeRequestDeps, "accounts" | "repositories" | "store">,
  ref: ProjectRef,
  from: string,
): Promise<ChangeRequestPeopleResult> {
  try {
    const { target } = requireTarget(deps, ref, from);
    const people = await onHost(deps.accounts, target, (provider, tracker) => provider.repository.listPeople(tracker));
    const { assignee, reviewer } = deps.store.get(ref.projectId)?.changeRequestPeople ?? {};
    return {
      ok: true,
      people,
      ...(assignee !== undefined && people.some((person) => person.name === assignee) && { assignee }),
      ...(reviewer !== undefined && people.some((person) => person.name === reviewer) && { reviewer }),
    };
  } catch (error) {
    return failure(error);
  }
}

/** Its title and description, suggested from the commits `into`, the branch it merges into, lacks. */
export async function suggestChangeRequest(
  deps: Pick<ChangeRequestDeps, "agentEnv" | "repositories" | "settings" | "store">,
  ref: ProjectRef,
  from: string,
  into: string,
): Promise<SuggestionResult> {
  const found = targetOf(deps, ref, from, into);
  if ("refusal" in found) {
    return { error: found.refusal };
  }
  const { target } = found;
  const cwd = found.repository.at.path;
  const { commitSuggesters, texts } = deps.settings.get().prompts;
  return suggestText(
    commitSuggesters,
    cwd,
    await deps.agentEnv(ref.projectId),
    effectivePrompt(texts, "changeRequest"),
    () => git.readRangeContext(cwd, `${target.remote}/${target.into}`, from),
    `No new commits on ${target.head} to merge into ${target.into}`,
  );
}

/** Whether the remote lacks what the local branch has, or has no branch of it yet: the checked-out
 *  one's upstream as the status header reads it, a local one too. */
function needsPush(state: RepositoryState, branch: string): boolean {
  const upstream = branch === state.head ? state.upstream : upstreamOf(state, branch);
  return upstream === undefined || (trackOf(state, branch)?.ahead ?? 0) > 0;
}

/** Opens one from the branch `from`, pushed first where the remote lacks what it has by the state as
 *  it stands then, with the `login` typed after the push answered `loginUrl`; assigns it, asks for a
 *  review, approves it and sets it to auto-merge as asked, through the account that opened it; whom
 *  it went to and its checkboxes are what the project's next one starts with. A write: another
 *  account takes over only from one that does not reach the repository (`WRITE_HANDS_OVER`). */
export async function createChangeRequest(
  deps: Pick<ChangeRequestDeps, "accounts" | "repositories" | "store">,
  ref: ProjectRef,
  { from, into, title, description, draft, deleteSourceBranch, assignee, reviewer, ...asked }: ChangeRequestInput,
  login?: GitLogin,
): Promise<ChangeRequestCreateResult> {
  try {
    const { repository, target } = requireTarget(deps, ref, from, into);
    if (needsPush(repository.getState(), from)) {
      const pushed = await repository.pushBranch(from, login);
      if (!pushed.ok) {
        return pushed;
      }
    }
    const created = await onHost(
      deps.accounts,
      target,
      async (provider, tracker) => {
        const opened = await provider.changeRequests.create(tracker, {
          head: target.head,
          base: target.into,
          title,
          description,
          draft,
          deleteSourceBranch,
        });
        return {
          ...opened,
          ...(await assignAndRequestReview(provider, tracker, opened.number, { assignee, reviewer })),
          ...(await approveAndAutoMerge(provider, tracker, opened.number, asked)),
        };
      },
      WRITE_HANDS_OVER,
    );
    logFailure("remember whom the change request went to", () => deps.store.setChangeRequestPeople(ref.projectId, { assignee, reviewer }));
    logFailure("remember the change request's options", () =>
      deps.store.setChangeRequestOptions(ref.projectId, { ...asked, draft, deleteSourceBranch }),
    );
    return { ok: true, ...created };
  } catch (error) {
    return failure(error);
  }
}

/**
 * Assigns an open one and asks for its review, as asked. Must run before `approveAndAutoMerge`: once
 * approved and set to auto-merge, the host may merge it before the reviewer is asked. Never throws,
 * for the reason `approveAndAutoMerge` gives.
 */
export async function assignAndRequestReview(
  provider: GitProvider,
  tracker: Tracker,
  number: number,
  { assignee, reviewer }: ChangeRequestPeople,
): Promise<Pick<ChangeRequestFollowUps, "assignError" | "reviewError">> {
  const told: Pick<ChangeRequestFollowUps, "assignError" | "reviewError"> = {};
  if (assignee !== undefined) {
    try {
      await provider.changeRequests.setField(tracker, number, "assignees", [assignee]);
    } catch (error) {
      told.assignError = errorMessage(error);
    }
  }
  if (reviewer !== undefined) {
    try {
      await provider.changeRequests.setField(tracker, number, "reviewers", [reviewer]);
    } catch (error) {
      told.reviewError = errorMessage(error);
    }
  }
  return told;
}

/**
 * Approves an open one and sets it to auto-merge, as asked, approving first: the approval may be
 * what the merge waits on. Never throws: inside `onHost`'s call a failure would hand over to the
 * next account, which would open a second one.
 */
export async function approveAndAutoMerge(
  provider: GitProvider,
  tracker: Tracker,
  number: number,
  { approve, autoMerge, squash }: Pick<ChangeRequestInput, "approve" | "autoMerge" | "squash">,
): Promise<ChangeRequestFollowUps> {
  const told: ChangeRequestFollowUps = {};
  if (approve) {
    try {
      await provider.changeRequests.approve(tracker, number);
    } catch (error) {
      told.approveError = errorMessage(error);
    }
  }
  if (autoMerge) {
    try {
      await provider.changeRequests.autoMerge(tracker, number, squash);
    } catch (error) {
      told.autoMergeError = errorMessage(error);
    }
  }
  return told;
}
