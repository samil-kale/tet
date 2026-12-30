import { allNodes, type GraphqlPage, type GraphqlSend, type NamedId, reached, sendGraphql, sendMutation, type Write } from "../provider";

// GraphQL for all that it answers in structure and out of experiment. REST for the rest: label,
// state and milestone events, which GraphQL words only as text, and the issues a merge request
// closes; deleting an issue and uploading a file, whose mutations are experiments; reading an
// upload's bytes, which GraphQL cannot carry; and approving a merge request, which it has no
// mutation for.

export function apiBase(host: string): string {
  return `https://${host}/api/v4`;
}

export function headers(token: string): Record<string, string> {
  return { "PRIVATE-TOKEN": token };
}

export function graphqlUrl(host: string): string {
  return `https://${host}/api/graphql`;
}

export function bearer(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

export function sender(host: string, token: string): GraphqlSend {
  return (query, variables) => sendGraphql(graphqlUrl(host), bearer(token), query, variables);
}

/** The issue a project's answer holds, both reached (`reached`). */
export function reachedIssue<T>(project: { issue: T | null } | null, path: string, number: number): T {
  return reached(reached(project, path).issue, `Issue #${number}`);
}

/** One mutation. GitLab words what it refused in the payload's `errors`, so every one asks for them. */
export function mutate<T>(send: GraphqlSend, write: Write, selection = ""): Promise<T> {
  return sendMutation<T>(send, write, `${selection} errors`);
}

/** Whether the project has `field` switched on; null where the token may not tell. */
export async function projectHas(send: GraphqlSend, path: string, field: "issuesEnabled" | "mergeRequestsEnabled"): Promise<boolean> {
  const query = `query($path: ID!) { project(fullPath: $path) { ${field} } }`;
  const { project } = (await send(query, { path })) as { project: Record<string, boolean | null> | null };
  return reached(project, path)[field] !== false;
}

/** Whether the account has a right in the project. */
export async function projectAllows(
  send: GraphqlSend,
  path: string,
  permission: "createIssue" | "createMergeRequestFrom",
): Promise<boolean> {
  const query = `query($path: ID!) { project(fullPath: $path) { userPermissions { ${permission} } } }`;
  const { project } = (await send(query, { path })) as { project: { userPermissions: Record<string, boolean> } | null };
  return reached(project, path).userPermissions[permission];
}

/** Every node of one of a project's connections, up to the cap; `args` are those beyond the paging. */
export function projectNodes<T>(send: GraphqlSend, path: string, connection: string, selection: string, args: string): Promise<T[]> {
  const query = `query($path: ID!, $cursor: String) {
    project(fullPath: $path) {
      ${connection}(first: 100, after: $cursor, ${args}) {
        pageInfo { hasNextPage endCursor }
        nodes { ${selection} }
      }
    }
  }`;
  return allNodes<T>(send, query, { path }, (data) => {
    const { project } = data as { project: Record<string, GraphqlPage<T>> | null };
    return reached(project, path)[connection];
  });
}

/** A project's labels, those of its groups included. */
export function allLabels(send: GraphqlSend, path: string): Promise<NamedId[]> {
  return projectNodes(send, path, "labels", "id name: title", "includeAncestorGroups: true");
}

/** Who can be assigned, by login. */
export async function allPeople(send: GraphqlSend, path: string): Promise<NamedId[]> {
  // relations: the default leaves out who reaches the project through a group shared with it.
  const members = await projectNodes<{ user: NamedId | null }>(
    send,
    path,
    "projectMembers",
    "user { id name: username fullName: name }",
    "relations: [DIRECT, INHERITED, INVITED_GROUPS, SHARED_INTO_ANCESTORS]",
  );
  return members.flatMap((member) => (member.user ? [member.user] : []));
}

/** The API takes the whole path as one segment. */
export function projectUrl(host: string, path: string): string {
  return `${apiBase(host)}/projects/${encodeURIComponent(path)}`;
}

/** The secret and file name of an upload in an issue's text: linked relative to the project, or
 *  whole on this host, the only one its token goes to. */
export function uploadOf(host: string, source: string): { secret: string; file: string } | undefined {
  let pathname = source;
  if (/^[a-z][a-z0-9+.-]*:/i.test(source)) {
    const url = URL.parse(source);
    if (url?.protocol !== "https:" || url.host.toLowerCase() !== host.toLowerCase()) {
      return undefined;
    }
    pathname = url.pathname;
  }
  const match = /(?:^|\/)uploads\/([0-9a-f]{16,})\/([^/?#]+)$/.exec(pathname);
  if (!match) {
    return undefined;
  }
  try {
    return { secret: match[1], file: encodeURIComponent(decodeURIComponent(match[2])) };
  } catch {
    return undefined;
  }
}

export async function readMergeRequest<T>(send: GraphqlSend, path: string, number: number, selection: string): Promise<T> {
  const query = `query($path: ID!, $iid: String!) { project(fullPath: $path) { mergeRequest(iid: $iid) { ${selection} } } }`;
  const { project } = (await send(query, { path, iid: String(number) })) as { project: { mergeRequest: T | null } | null };
  return reached(reached(project, path).mergeRequest, `Merge request !${number}`);
}
