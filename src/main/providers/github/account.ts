import type { RemoteRepository } from "../../../shared/types/providers";
import { type GitProviderAccount, allNodes, type GraphqlPage } from "../provider";
import { isDotcom, sender } from "./api";

export const githubAccount: GitProviderAccount = {
  /** The names most tools take, gh among them: a ghe.com tenant's token goes by github.com's. */
  tokenEnv: (host, token): Record<string, string> => ({
    ...(isDotcom(host) ? { GITHUB_TOKEN: token } : { GITHUB_ENTERPRISE_TOKEN: token }),
    ...(host !== "github.com" && { GH_HOST: host }),
  }),

  /** sbx sets GH_TOKEN in every sandbox, a placeholder its proxy replaces, and gh takes it first. */
  sandboxTokenEnv: (host, token): Record<string, string> => (isDotcom(host) ? { GH_TOKEN: token } : {}),

  async validate(host, token) {
    const data = (await sender(host, token)("{ viewer { login } }", {})) as { viewer: { login?: unknown } | null };
    const login = data.viewer?.login;
    if (typeof login !== "string" || login === "") {
      throw new Error("The API answered without a login");
    }
    return login;
  },

  async listRepositories(host, token) {
    // Both affiliations, or it leaves out the organizations' repositories.
    const query = `query($cursor: String) {
      viewer {
        repositories(
          first: 100
          after: $cursor
          orderBy: { field: PUSHED_AT, direction: DESC }
          affiliations: [OWNER, COLLABORATOR, ORGANIZATION_MEMBER]
          ownerAffiliations: [OWNER, COLLABORATOR, ORGANIZATION_MEMBER]
        ) {
          pageInfo { hasNextPage endCursor }
          nodes { nameWithOwner name url }
        }
      }
    }`;
    type Repository = { nameWithOwner: string; name: string; url: string };
    const entries = await allNodes<Repository>(
      sender(host, token),
      query,
      {},
      (data) => (data as { viewer: { repositories: GraphqlPage<Repository> } }).viewer.repositories,
    );
    return entries.map((entry): RemoteRepository => ({
      fullName: entry.nameWithOwner,
      name: entry.name,
      cloneUrl: `${entry.url}.git`,
    }));
  },
};
