import { failure } from "../shared/errors";
import { effectivePrompt } from "../shared/prompts";
import type { AgentId } from "../shared/types/agents";
import { worktreeName, worktreeOf, type ProjectRef } from "../shared/types/project";
import { capitalized, changeRequestName, titleCased, trackedFileName, type TrackedKind, type TrackedRef } from "../shared/types/providers";
import type { HandoverResult, LinkKind, LinkRef, TabDescriptor, LinkedSession } from "../shared/types/terminals";
import {
  changeRequestsEnabled,
  changeRequestFieldOptions,
  changeRequestImage,
  changeRequestMarkdown,
  changeRequestPrompt,
  commentChangeRequest,
  deleteChangeRequestComment,
  editChangeRequestComment,
  markChangeRequestsSeen,
  readChangeRequest,
  setChangeRequestField,
  updateChangeRequest,
} from "./change-requests/tracker";
import type { TrackedOps } from "./ops";
import {
  commentIssue,
  deleteIssueComment,
  editIssueComment,
  issueFieldOptions,
  issueImage,
  issuePrompt,
  issuesEnabled,
  markIssuesSeen,
  readIssue,
  setIssueField,
  updateIssue,
  type TrackedDeps,
} from "./issues";
import { issueMarkdown, NoRemoteError } from "./providers/tracker";
import { notOpenMessage, PROJECT_NOT_FOUND } from "./store/runtime-ref";
import type { InitialFile } from "./terminals/tab-state";

/**
 * Which of the two the project offers: none without a remote on a host, else what its host has
 * switched on. What cannot be read counts as offered, as its section tells what keeps it from
 * being read, such as a missing account.
 */
export async function offeredKinds(
  deps: Pick<TrackedDeps, "accounts" | "repositories">,
  projectId: string,
): Promise<Record<TrackedKind, boolean>> {
  const offered = async (enabled: typeof issuesEnabled): Promise<boolean> => {
    try {
      return await enabled(deps, projectId);
    } catch (error) {
      return !(error instanceof NoRemoteError);
    }
  };
  const [issue, changeRequest] = await Promise.all([offered(issuesEnabled), offered(changeRequestsEnabled)]);
  return { issue, "change-request": changeRequest };
}

/** The name of a session opened on something, one line: what it is, which one, and its topic, "" for
 *  none known. */
export function sessionTitle(kind: string, name: string, topic: string): string {
  return `${kind}: ${name}${topic.trim() && ` | ${topic}`}`.replace(/\s+/g, " ").trim();
}

/**
 * What an issue and a change request do alike: the tab of either, the session linked to it and the
 * `tet-ctl` verbs of both. An issue goes to the Issues section's tracker (issues.ts), a change
 * request to the repository's own remote (change-requests/tracker.ts).
 */
export function trackedOps(deps: TrackedDeps): Record<TrackedKind, TrackedOps> {
  return {
    issue: {
      nameOf: (number) => `issue #${number}`,
      read: async (projectId, number) => {
        const detail = await readIssue(deps, projectId, number);
        return { detail, markdown: issueMarkdown(detail) };
      },
      agentFile: async (ref, number) => {
        const issue = await readIssue(deps, ref.projectId, number);
        return {
          content: issueMarkdown(issue),
          prompt: issuePrompt(effectivePrompt(deps.settings.get().prompts.texts, "issue"), number),
          title: sessionTitle("Issue", `#${number}`, issue.title),
        };
      },
      image: (projectId, source) => issueImage(deps, projectId, source),
      fieldOptions: (projectId, number, fieldId) => issueFieldOptions(deps, projectId, number, fieldId),
      setField: (projectId, number, fieldId, value) => setIssueField(deps, projectId, number, fieldId, value),
      update: (projectId, number, change) => updateIssue(deps, projectId, number, change),
      comment: (projectId, number, body, internal) => commentIssue(deps, projectId, number, body, internal),
      editComment: (projectId, id, body) => editIssueComment(deps, projectId, id, body),
      deleteComment: (projectId, id) => deleteIssueComment(deps, projectId, id),
      markSeen: (projectId, number) => markIssuesSeen(deps, projectId, number),
    },
    "change-request": {
      nameOf: (number) => `change request ${number}`,
      read: async (projectId, number) => {
        const detail = await readChangeRequest(deps, projectId, number);
        return { detail, markdown: changeRequestMarkdown(detail) };
      },
      agentFile: async (ref, number) => {
        const request = await readChangeRequest(deps, ref.projectId, number);
        return {
          content: changeRequestMarkdown(request),
          prompt: changeRequestPrompt(deps, ref, request),
          title: sessionTitle(titleCased(request.kind.noun), changeRequestName(request.kind, number), request.title),
        };
      },
      image: (projectId, source) => changeRequestImage(deps, projectId, source),
      fieldOptions: (projectId, number, fieldId) => changeRequestFieldOptions(deps, projectId, number, fieldId),
      setField: (projectId, number, fieldId, value) => setChangeRequestField(deps, projectId, number, fieldId, value),
      update: (projectId, number, change) => updateChangeRequest(deps, projectId, number, change),
      // Neither host keeps internal comments of a change request: refused, never posted for everyone to read.
      comment: (projectId, number, body, internal) =>
        internal
          ? Promise.reject(new Error("A pull or merge request has no internal comments"))
          : commentChangeRequest(deps, projectId, number, body),
      editComment: (projectId, id, body) => editChangeRequestComment(deps, projectId, id, body),
      deleteComment: (projectId, id) => deleteChangeRequestComment(deps, projectId, id),
      markSeen: (projectId, number) => markChangeRequestsSeen(deps, projectId, number),
    },
  };
}

/**
 * The session linked to each of the project's issues, change requests or contacts, as its repository
 * or worktrees show it, open or archived: read off its tab's descriptor (`TabDescriptor.linked`),
 * so a rename or archive shows at once, and a tab waiting to link its session stands in for it
 * (tracked-links.ts). One no tab shows (a worktree closed, a session gone) is left out.
 */
export function linkedSessions(
  deps: Pick<TrackedDeps, "store" | "tabManagers">,
  projectId: string,
  kind: LinkKind,
): Record<number, LinkedSession> {
  const project = deps.store.get(projectId);
  if (!project) {
    throw new Error(PROJECT_NOT_FOUND);
  }
  const sessions: Record<number, LinkedSession> = {};
  for (const manager of deps.tabManagers.forProject(projectId)) {
    const { ref } = manager.at;
    const worktree = worktreeOf(project, ref);
    const shown = (tabs: TabDescriptor[], archived: boolean): void => {
      for (const { linked, tabId, agentId, title } of tabs) {
        const number = linked?.[kind];
        if (number !== undefined) {
          sessions[number] = { ref, ...(worktree && { worktree: worktreeName(worktree) }), tabId, agentId, title, archived };
        }
      }
    };
    shown(manager.snapshot(), false);
    shown(manager.archivedSnapshot(), true);
  }
  return sessions;
}

/**
 * A new tab of the agent in the repository or worktree, the file `read` gives its first prompt.
 * Its session is linked to `linked.link` once it has one, refused for a link that has a session:
 * `linked.name` says whose. The caller checks that the agent takes a prompt.
 * `sandboxOnly`: opened from a sandbox, so it never runs on this machine
 * (`TabSessionManager.createTab`).
 */
export async function sendFileToAgent(
  deps: Pick<TrackedDeps, "store" | "tabManagers">,
  ref: ProjectRef,
  linked: { link: LinkRef; name: string },
  read: () => Promise<InitialFile>,
  agentId: AgentId,
  sandboxOnly = false,
): Promise<HandoverResult> {
  try {
    const manager = deps.tabManagers.get(ref);
    if (!manager) {
      throw new Error(notOpenMessage(deps.store, ref));
    }
    const refuseTaken = (): void => {
      if (linked.link.number in linkedSessions(deps, ref.projectId, linked.link.kind)) {
        throw new Error(`${capitalized(linked.name)} has a session already`);
      }
    };
    refuseTaken();
    const file = await read();
    // Again after the read: another send may have taken it, or the worktree closed.
    if (deps.tabManagers.get(ref) !== manager) {
      throw new Error(notOpenMessage(deps.store, ref));
    }
    refuseTaken();
    const tab = manager.createTabOnFile(agentId, file, sandboxOnly);
    // A fresh tab has no session yet, so this only notes it on the tab.
    manager.link(tab.tabId, linked.link);
    return { ok: true, tab };
  } catch (error) {
    return failure(error);
  }
}

/** The issue or change request, read from its host, sent to an agent as `sendFileToAgent` says. */
export function sendTrackedToAgent(
  deps: Pick<TrackedDeps, "store" | "tabManagers">,
  ops: Record<TrackedKind, TrackedOps>,
  ref: ProjectRef,
  tracked: TrackedRef,
  agentId: AgentId,
  sandboxOnly = false,
): Promise<HandoverResult> {
  const op = ops[tracked.kind];
  const read = async (): Promise<InitialFile> => ({ name: trackedFileName(tracked), ...(await op.agentFile(ref, tracked.number)) });
  return sendFileToAgent(deps, ref, { link: tracked, name: op.nameOf(tracked.number) }, read, agentId, sandboxOnly);
}
