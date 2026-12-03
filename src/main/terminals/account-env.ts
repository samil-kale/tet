import { urlOrigin } from "../../shared/git-url";
import { askpassEnv } from "../git/askpass";
import type { TabAccount } from "../providers/tracker";
import { machineName, machineSets } from "../store/env-names";

/**
 * What a host tab gets of its project's account (TerminalEnv.account), in two sets: the variables
 * the host's CLI reads (GitProviderAccount.tokenEnv), and git's login for that host alone, as TET's own
 * git runs have it (git.ts's loginEnv): the user's credential helper answers first, Git Credential
 * Manager told not to open a window of its own there (it reads `credential.<url>.interactive`), then
 * askpass with the account's token, which git stores in the helper once it worked. A set is given whole
 * or not at all, so no token goes beside another one's host: one of whose names the machine or TET's
 * `stored` variables set already is left out.
 */
export function accountEnv(account: TabAccount, askpass: string, stored: Record<string, string>): Record<string, string> {
  const origin = urlOrigin(`https://${account.host}`);
  const storedNames = new Set(Object.keys(stored).map(machineName));
  const taken = (name: string): boolean => machineSets(name) || storedNames.has(machineName(name));
  const sets = [
    account.provider.account.tokenEnv(account.host, account.token),
    {
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: `credential.${origin}.interactive`,
      GIT_CONFIG_VALUE_0: "false",
      ...askpassEnv(askpass, { origin, username: account.user, password: account.token }),
    },
  ];
  return Object.assign({}, ...sets.filter((set) => !Object.keys(set).some(taken))) as Record<string, string>;
}

/** Answers git with the account of its environment; what git tells it to store or erase is TET's. */
const CREDENTIAL_HELPER =
  '!f() { test "$1" = get && printf \'username=%s\\npassword=%s\\n\' "$TET_ACCOUNT_USER" "$TET_ACCOUNT_TOKEN"; }; f';

/**
 * What a sandboxed tab gets of the account passed on (TerminalEnv.sandboxAccount): the variables the
 * host's CLI reads there, and git's login for that host alone. A credential helper of its
 * environment, in place of the askpass of a host tab: it needs no file in the sandbox, and git itself
 * asks it for that origin only.
 */
export function sandboxAccountEnv({ provider, host, user, token }: TabAccount): Record<string, string> {
  return {
    ...provider.account.tokenEnv(host, token),
    ...provider.account.sandboxTokenEnv?.(host, token),
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: `credential.${urlOrigin(`https://${host}`)}.helper`,
    GIT_CONFIG_VALUE_0: CREDENTIAL_HELPER,
    TET_ACCOUNT_USER: user,
    TET_ACCOUNT_TOKEN: token,
  };
}
