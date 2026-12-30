import {
  allNodes,
  checksText,
  fetchOk,
  firstNodes,
  getPaged,
  type GitProviderChangeRequests,
  type GraphqlPage,
  ownTotal,
  reached,
  sendDelete,
  withAllowed,
} from "../provider";
import { sender, mutate, projectAllows, projectHas, projectUrl, headers, readMergeRequest } from "./api";
import { mergeRequestFields } from "./fields";
import {
  type GitLabMergeRequest,
  ownMergeRequest,
  type GitLabMergeRequestRow,
  fromOwnProject,
  toChangeRequestRow,
  pipelineChecks,
  type GitLabMergeRequestDetail,
  type GitLabNote,
  toReviewThreads,
  toEvents,
  type GitLabLabelEvent,
  type GitLabStateEvent,
  type GitLabMilestoneEvent,
  toMergeRequestFields,
  toComments,
  jobChecksOf,
  blockersOf,
  reviewersOf,
} from "./mapping";
import {
  MERGE_REQUESTS_QUERY,
  mergeRequestsVariables,
  MERGE_REQUESTS_LATEST_QUERY,
  MERGE_REQUEST_QUERY,
  MERGE_REQUEST_NOTES_QUERY,
} from "./queries";

interface ProjectAccess {
  maxAccessLevel: { stringValue: string | null };
  userPermissions: { adminAllResources: boolean };
}

/** GitLab restricts merge request deletion to project owners and instance administrators. */
function canDeleteMergeRequest(project: ProjectAccess): boolean | undefined {
  if (project.userPermissions.adminAllResources) {
    return true;
  }
  const level = project.maxAccessLevel.stringValue;
  return level === null ? undefined : level === "OWNER";
}

export const gitlabChangeRequests: GitProviderChangeRequests = {
  kind: { noun: "merge request", prefix: "!", checks: "pipeline", selfApproval: true, deletable: true, deletesSourceBranch: true },

  enabled: ({ host, token, path }) => projectHas(sender(host, token), path, "mergeRequestsEnabled"),

  async find({ host, token, path }, head) {
    // A project's merge requests are those into it, forks' included. Paged whole, as forks' of that
    // branch name may come first.
    const query = `query($path: ID!, $head: [String!], $cursor: String) {
      project(fullPath: $path) {
        mergeRequests(sourceBranches: $head, state: opened, first: 100, after: $cursor) {
          pageInfo { hasNextPage endCursor }
          nodes { iid webUrl sourceProject { fullPath } }
        }
      }
    }`;
    const found = await allNodes<GitLabMergeRequest>(sender(host, token), query, { path, head: [head] }, (data) => {
      const { project } = data as { project: { mergeRequests: GraphqlPage<GitLabMergeRequest> } | null };
      return reached(project, path).mergeRequests;
    });
    return ownMergeRequest(found, path);
  },

  canCreate: ({ host, token, path }) => projectAllows(sender(host, token), path, "createMergeRequestFrom"),

  async create({ host, token, path }, { head, base, title, description, draft, deleteSourceBranch }) {
    const { mergeRequest } = await mutate<{ mergeRequest: { iid: string; webUrl: string } | null }>(
      sender(host, token),
      {
        mutation: "mergeRequestCreate",
        inputType: "MergeRequestCreateInput",
        input: {
          projectPath: path,
          sourceBranch: head,
          targetBranch: base,
          title: draft ? `Draft: ${title}` : title,
          description,
          removeSourceBranch: deleteSourceBranch,
        },
      },
      "mergeRequest { iid webUrl }",
    );
    const created = reached(mergeRequest, `The new merge request of ${path}`);
    return { number: Number(created.iid), url: created.webUrl };
  },

  delete({ host, token, path }, number) {
    return sendDelete(`${projectUrl(host, path)}/merge_requests/${number}`, headers(token));
  },

  async approve({ host, token, path }, number) {
    // Asked first: REST refuses an author the project or its policies keep from approving with a bare
    // 401, giving no reason.
    const { userPermissions } = await readMergeRequest<{ userPermissions: { canApprove: boolean } }>(
      sender(host, token),
      path,
      number,
      "userPermissions { canApprove }",
    );
    if (!userPermissions.canApprove) {
      throw new Error("GitLab does not let this account approve it");
    }
    const response = await fetchOk(`${projectUrl(host, path)}/merge_requests/${number}/approve`, headers(token), { method: "POST" });
    void response.body?.cancel();
  },

  async autoMerge({ host, token, path }, number, squash) {
    const send = sender(host, token);
    // The mutation takes the commit it merges, to refuse a branch pushed meanwhile.
    const { diffHeadSha } = await readMergeRequest<{ diffHeadSha: string | null }>(send, path, number, "diffHeadSha");
    await mutate(send, {
      mutation: "mergeRequestAccept",
      inputType: "MergeRequestAcceptInput",
      input: { projectPath: path, iid: String(number), sha: diffHeadSha, strategy: "MERGE_WHEN_CHECKS_PASS", squash },
    });
  },

  async list({ host, token, path }, filter, limit, after) {
    let canDelete: boolean | undefined;
    const { items, ...rest } = await firstNodes<GitLabMergeRequestRow>(
      sender(host, token),
      MERGE_REQUESTS_QUERY,
      mergeRequestsVariables(path, filter),
      (data) => {
        const { project } = data as { project: (ProjectAccess & { mergeRequests: GraphqlPage<GitLabMergeRequestRow> }) | null };
        const found = reached(project, path);
        canDelete = canDeleteMergeRequest(found);
        return found.mergeRequests;
      },
      { limit, after, keep: (entry) => fromOwnProject(entry, path) },
    );
    return { items: items.map((item) => ({ ...toChangeRequestRow(item), canDelete })), ...rest };
  },

  async readLatest({ host, token, path }, filter) {
    type Latest = Pick<GitLabMergeRequestRow, "iid" | "updatedAt" | "sourceProject" | "headPipeline">;
    let found = 0;
    const nodes = await allNodes<Latest>(sender(host, token), MERGE_REQUESTS_LATEST_QUERY, mergeRequestsVariables(path, filter), (data) => {
      const { project } = data as { project: { mergeRequests: GraphqlPage<Latest> & { count: number } } | null };
      const page = reached(project, path).mergeRequests;
      found = page.count;
      return page;
    });
    const own = nodes.filter((entry) => fromOwnProject(entry, path));
    return {
      total: ownTotal(own.length, nodes.length, found),
      updatedAt: own[0]?.updatedAt,
      checks: checksText(own.map((entry) => ({ number: Number(entry.iid), checks: pipelineChecks(entry.headPipeline) }))),
    };
  },

  async read({ host, token, path }, number) {
    const send = sender(host, token);
    const url = `${projectUrl(host, path)}/merge_requests/${number}`;
    const iid = String(number);
    const [answer, labels, states, milestones, closes] = await Promise.all([
      send(MERGE_REQUEST_QUERY, { path, iid }),
      getPaged(`${url}/resource_label_events?per_page=100`, headers(token)),
      getPaged(`${url}/resource_state_events?per_page=100`, headers(token)),
      getPaged(`${url}/resource_milestone_events?per_page=100`, headers(token)),
      getPaged(`${url}/closes_issues?per_page=100`, headers(token)),
    ]);
    const { project } = answer as { project: (ProjectAccess & { mergeRequest: GitLabMergeRequestDetail | null }) | null };
    const source = reached(project, path);
    const found = reached(source.mergeRequest, `Merge request !${number}`);
    const later = found.notes.pageInfo.hasNextPage
      ? await allNodes<GitLabNote>(send, MERGE_REQUEST_NOTES_QUERY, { path, iid, cursor: found.notes.pageInfo.endCursor }, (data) => {
          const { project: again } = data as { project: { mergeRequest: { notes: GraphqlPage<GitLabNote> } | null } | null };
          return reached(reached(again, path).mergeRequest, `Merge request !${number}`).notes;
        })
      : [];
    const notes = [...found.notes.nodes, ...later];
    const row = toChangeRequestRow(found);
    const reviewThreads = toReviewThreads(notes);
    const onChanges = new Set(reviewThreads.flatMap((thread) => thread.comments.map((comment) => comment.id)));
    return {
      ...row,
      canDelete: canDeleteMergeRequest(source),
      provider: "gitlab",
      kind: gitlabChangeRequests.kind,
      events: toEvents(notes, labels as GitLabLabelEvent[], states as GitLabStateEvent[], milestones as GitLabMilestoneEvent[]),
      fields: withAllowed(
        toMergeRequestFields(found, closes as { iid: number; title: string }[]),
        found.userPermissions.updateMergeRequest,
      ),
      canComment: found.userPermissions.createNote,
      description: found.description ?? "",
      comments: toComments(notes).filter((comment) => !onChanges.has(comment.id)),
      reviewThreads,
      status: {
        checks: jobChecksOf(host, found.headPipeline?.jobs?.nodes ?? []),
        checksUrl: found.headPipeline?.path ? `https://${host}${found.headPipeline.path}` : undefined,
        blockers: blockersOf(found.detailedMergeStatus),
        approvalsOutstanding: found.approvalsLeft ? { left: found.approvalsLeft } : undefined,
        conflicts: found.conflicts,
        autoMerge: found.autoMergeEnabled,
        // The strategy `changeRequests.merge` sets: GitLab offers it only while the merge request cannot merge at once.
        autoMergeable: found.availableAutoMergeStrategies?.includes("merge_when_checks_pass") ?? false,
        canMerge: found.userPermissions.canMerge,
        canApprove: found.userPermissions.canApprove,
        reviewers: reviewersOf(found),
        head: found.sourceBranch,
        base: found.targetBranch,
        commits: found.commitCount ?? 0,
        additions: found.diffStatsSummary?.additions,
        deletions: found.diffStatsSummary?.deletions,
        mergedBy: found.mergeUser?.username,
        mergedAt: found.mergedAt ?? undefined,
      },
    };
  },

  async readUpdate({ host, token, path }, number) {
    const found = await readMergeRequest<Pick<GitLabMergeRequestRow, "updatedAt" | "headPipeline">>(
      sender(host, token),
      path,
      number,
      "updatedAt headPipeline { status }",
    );
    return { updatedAt: found.updatedAt, checks: pipelineChecks(found.headPipeline) };
  },

  listOptions: mergeRequestFields.listOptions,

  setField: mergeRequestFields.setField,

  async update({ host, token, path }, number, { title, description, state }) {
    await mutate(sender(host, token), {
      mutation: "mergeRequestUpdate",
      inputType: "MergeRequestUpdateInput",
      input: { projectPath: path, iid: String(number), title, description, state: state && (state === "open" ? "OPEN" : "CLOSED") },
    });
  },

  async comment({ host, token, path }, number, body) {
    const send = sender(host, token);
    const { id } = await readMergeRequest<{ id: string }>(send, path, number, "id");
    await mutate(send, { mutation: "createNote", inputType: "CreateNoteInput", input: { noteableId: id, body } });
  },

  async merge({ host, token, path }, number, whenChecksPass) {
    const send = sender(host, token);
    // Read first: GraphQL takes the squash as off where left out.
    const found = await readMergeRequest<{ diffHeadSha: string | null; squashOnMerge: boolean; forceRemoveSourceBranch: boolean | null }>(
      send,
      path,
      number,
      "diffHeadSha squashOnMerge forceRemoveSourceBranch",
    );
    await mutate(send, {
      mutation: "mergeRequestAccept",
      inputType: "MergeRequestAcceptInput",
      input: {
        projectPath: path,
        iid: String(number),
        sha: found.diffHeadSha,
        squash: found.squashOnMerge,
        shouldRemoveSourceBranch: found.forceRemoveSourceBranch ?? undefined,
        ...(whenChecksPass && { strategy: "MERGE_WHEN_CHECKS_PASS" }),
      },
    });
  },
};
