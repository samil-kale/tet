/** What TET reads off a remote's url for a login. An scp-style `git@host:path` is no url here, and
 *  gets nothing. */

/** "https://host[:port]" for an http(s) url, username and path dropped; "" for anything else: an
 *  ssh remote or a local path has no login to type, nor has a url carrying its own password, which
 *  git uses in place of asking. askpass never answers for "". */
export function urlOrigin(url: string): string {
  const parsed = URL.parse(url);
  return parsed && (parsed.protocol === "https:" || parsed.protocol === "http:") && parsed.password === "" ? parsed.origin : "";
}

/** The username written into a url (`https://user@host/...`), "" where there is none: git then
 *  asks only for its password. */
export function urlUsername(url: string): string {
  try {
    return decodeURIComponent(new URL(url).username);
  } catch {
    return "";
  }
}
