import { useEffect, useMemo, useRef, useState } from "react";
import type { GitLogin } from "../../shared/types/git";
import type { AddRepositoryResult } from "../../shared/types/project";
import type { RemoteRepository } from "../../shared/types/providers";
import { emptyLogin, GitLoginFields, loginReady } from "../git/GitLogin";
import { forget } from "../identity";
import { parentOf } from "../paths";
import { DialogFrame, useSubmit, type DialogPrimary } from "../ui/DialogFrame";
import { Dropdown } from "../ui/Dropdown";
import { FieldColumn, lastDirectory, PathField, TextField } from "../ui/Field";
import { FilterField } from "../ui/FilterField";
import { fetchHeld } from "../ui/fetch-held";
import { AccountForm, AccountList, useAccountRows } from "./AccountList";

/** Picked off an account's list, cloned from a url, or added from disk — initialized there where it
 *  holds no repository yet. Not in Dialog.tsx, which asks one question. */
type Mode = "remote" | "clone" | "add";

const MODES: { id: Mode; label: string }[] = [
  { id: "remote", label: "Remote" },
  { id: "clone", label: "Clone" },
  { id: "add", label: "Add" },
];

/** The folder a url clones into, by git's rule: the last path segment without ".git". */
function cloneFolder(url: string): string {
  const segment =
    url
      .replace(/[/\\]+$/, "")
      .split(/[/\\:]/)
      .pop() ?? "";
  return segment.replace(/\.git$/, "");
}

interface Namespace {
  path: string;
  /** Repositories covered, subgroups included. */
  count: number;
  /** Nesting level, the entry's indent. */
  depth: number;
}

/** The filter's entries: every level of every namespace, even one holding no repository directly.
 *  A GitLab group nests and covers its subgroups, so counts go by prefix. */
function namespacesOf(repositories: RemoteRepository[]): Namespace[] {
  const counts = new Map<string, number>();
  for (const repository of repositories) {
    const segments = parentOf(repository.fullName)
      .split("/")
      .filter((segment) => segment !== "");
    for (let end = 1; end <= segments.length; end++) {
      const path = segments.slice(0, end).join("/");
      counts.set(path, (counts.get(path) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([path, count]) => ({ path, count, depth: path.split("/").length - 1 }));
}

/** In the namespace or below it — not merely sharing its name as a prefix. */
function inNamespace(fullName: string, namespace: string): boolean {
  const own = parentOf(fullName);
  return own === namespace || own.startsWith(`${namespace}/`);
}

interface RemoteTabProps {
  /** Opens the clone tab with url, name and account filled in. */
  onClone: (repository: RemoteRepository, accountId: string) => void;
  /** The listing underway, on the dialog's bar (as `PromptFields.hold`): the header's progress bar
   *  is the only one. */
  hold: (held: boolean) => void;
  /** An account is being added or removed: the dialog holds its tabs and Cancel until it is done. */
  onBusy: (busy: boolean) => void;
  /** Why the selected account's listing failed, for the frame's button row; undefined once listed. */
  onError: (message: string | undefined) => void;
}

function RemoteTab({ onClone, hold, onBusy, onError }: RemoteTabProps) {
  /** Loaded lists by account, kept while the dialog is open. */
  const [repositories, setRepositories] = useState<Record<string, RemoteRepository[]>>({});
  /** The accounts whose list was fetched in this dialog; a kept list in `repositories` alone is still stale. */
  const [listed, setListed] = useState<Record<string, true>>({});
  const accountRows = useAccountRows(onBusy, (account) => {
    // A re-entered token may reach further, so the cached list is stale.
    setRepositories((current) => forget(current, account.id));
    setListed((current) => forget(current, account.id));
  });
  /** The stored account shown, whose repositories are listed; none while a new one is. */
  const selected = accountRows.shown?.account;
  const selectedId = selected?.id ?? null;
  /** Why the last listing failed, reported on the button row (`onError`). Tagged with its account:
   *  another account's failure is not this one's. */
  const [listFailure, setListFailure] = useState<{ accountId: string; message: string } | undefined>(undefined);
  const listError = listFailure?.accountId === selectedId ? listFailure.message : undefined;
  useEffect(() => {
    onError(listError);
    return () => onError(undefined);
  }, [listError, onError]);
  const [filter, setFilter] = useState("");
  /** The groups picked in this dialog by account, "" for all: groups are per account, so one pick
   *  would filter another's list to nothing. */
  const [picked, setPicked] = useState<Record<string, string>>({});
  const namespace: string | undefined = selectedId !== null ? picked[selectedId] : undefined;

  useEffect(() => {
    if (selectedId === null || listed[selectedId]) {
      return;
    }
    // A failure of this account's last listing stands only until it is listed again.
    setListFailure(undefined);
    let cancelled = false;
    // The kept listing shows at once, until the fetch below replaces it.
    void window.tet.providers.cachedRepositories(selectedId).then((kept) => {
      if (kept && !cancelled) {
        setRepositories((current) => (current[selectedId] ? current : { ...current, [selectedId]: kept }));
      }
    });
    // Its cleanup releases the bar only for a fetch still running: the next run turns the bar on
    // only when it fetches, so an already-listed account shows none.
    const release = fetchHeld(
      () => window.tet.providers.repositories(selectedId),
      hold,
      (result) => {
        const list = result.repositories;
        if (list) {
          setListed((current) => ({ ...current, [selectedId]: true }));
          // Unchanged keeps the identity, so nothing redraws or jumps.
          setRepositories((current) =>
            JSON.stringify(current[selectedId]) === JSON.stringify(list) ? current : { ...current, [selectedId]: list },
          );
        } else {
          setListFailure({ accountId: selectedId, message: result.error ?? "The repositories could not be listed" });
        }
      },
    );
    return () => {
      cancelled = true;
      release();
    };
  }, [selectedId, listed, hold]);

  /** Stores the pick on its account, so the tab opens there next time. */
  const pickNamespace = (next: string): void => {
    if (selectedId !== null) {
      setPicked((current) => ({ ...current, [selectedId]: next }));
      void window.tet.providers.setNamespace(selectedId, next);
    }
  };

  const list = selectedId !== null ? repositories[selectedId] : undefined;
  const query = filter.trim().toLowerCase();
  const groups = useMemo(() => namespacesOf(list ?? []), [list]);
  /** The dropdown's value: this dialog's pick, else the stored group, else the first row's (the
   *  list is sorted by recent activity). "All" only when that group is gone from the list. */
  const stored = selected?.namespace;
  const wanted = namespace ?? stored ?? (list?.[0] ? parentOf(list[0].fullName) : "");
  const active = wanted === "" || groups.some((group) => group.path === wanted) ? wanted : "";
  const filtered = (list ?? []).filter(
    (repository) => repository.fullName.toLowerCase().includes(query) && (active === "" || inNamespace(repository.fullName, active)),
  );

  return (
    <div className="master-detail">
      <AccountList accountRows={accountRows} />
      {selected ? (
        <FieldColumn fill className="remote-main">
          {/* Only with more than one group. */}
          {groups.length > 1 && (
            <Dropdown
              value={active}
              onChange={pickNamespace}
              options={[
                { value: "", label: `All repositories (${list?.length ?? 0})` },
                ...groups.map((group) => ({
                  value: group.path,
                  // Non-breaking: leading plain spaces collapse.
                  label: `${"\u00a0\u00a0".repeat(group.depth)}${group.path} (${group.count})`,
                })),
              ]}
            />
          )}
          <FilterField placeholder="Search" value={filter} onChange={setFilter} />
          <div className="repository-list">
            {filtered.map((repository) => (
              <div className="repository-row" key={repository.fullName}>
                <span className="repository-name">{repository.fullName}</span>
                <button type="button" className="button secondary repository-clone" onClick={() => onClone(repository, selected.id)}>
                  Clone
                </button>
              </div>
            ))}
            {listError === undefined && list && filtered.length === 0 && <div className="placeholder">No repositories.</div>}
          </div>
        </FieldColumn>
      ) : (
        <AccountForm accountRows={accountRows} />
      )}
    </div>
  );
}

interface AddRepositoryDialogProps {
  /** The project added shows through `projects:changed`, as one opened any other way. */
  onClose: () => void;
}

/** The one place TET talks to a host rather than a repository, so provider accounts are added and
 *  removed here, as in the Settings' Accounts tab. */
export function AddRepositoryDialog({ onClose }: AddRepositoryDialogProps) {
  const [mode, setMode] = useState<Mode>("remote");
  const [url, setUrl] = useState("");
  /** The parent of the new folder, starting at the last one remembered. Apart from the add tab's
   *  path, which is the folder itself. */
  const [cloneDirectory, setCloneDirectory] = useState(lastDirectory);
  const [addDirectory, setAddDirectory] = useState("");
  /** null follows the url; a string is the user's and stays. */
  const [name, setName] = useState<string | null>(null);
  /** The account authenticating the clone: the remote tab's row. */
  const [accountId, setAccountId] = useState<string | null>(null);
  /** null until a clone wanted a login (`loginUrl`), then the url it wants one for. */
  const [loginUrl, setLoginUrl] = useState<string | null>(null);
  const [login, setLogin] = useState<GitLogin>({ username: "", password: "" });
  /** null until an add found no repository (`notRepository`), then the folder it found none in, or
   *  found missing. */
  const [uninitialized, setUninitialized] = useState<string | null>(null);
  /** The remote tab's listing underway, on the header's bar. */
  const [listing, setListing] = useState(false);
  /** Why the remote tab's listing failed; beside the buttons, as `refused` is for the other tabs. */
  const [listError, setListError] = useState<string | undefined>(undefined);
  /** An account is being added or removed in the remote tab (`RemoteTabProps.onBusy`). */
  const [accountBusy, setAccountBusy] = useState(false);
  const loginField = useRef<HTMLInputElement>(null);

  // The login's first field, once the clone asks for it.
  useEffect(() => {
    loginField.current?.focus();
  }, [loginUrl]);

  const folderName = name ?? cloneFolder(url.trim());
  /** The add tab offers `git init` for the folder it found no repository in, as long as it is the
   *  one typed. */
  const initializing = mode === "add" && uninitialized !== null && uninitialized === addDirectory.trim();
  const ready =
    mode === "clone"
      ? url.trim() !== "" && cloneDirectory.trim() !== "" && folderName.trim() !== "" && (loginUrl === null || loginReady(login))
      : mode === "add"
        ? addDirectory.trim() !== ""
        : false;

  const cloneRepository = (): Promise<AddRepositoryResult> =>
    window.tet.projects.clone(
      url.trim(),
      cloneDirectory.trim(),
      folderName.trim(),
      accountId ?? undefined,
      loginUrl === null ? undefined : { username: login.username.trim(), password: login.password },
    );

  /** What refused the add goes beside the buttons: which field is to blame depends on the tab — a
   *  url, a path, a folder name — so none of them carries it. */
  const {
    busy: adding,
    refused,
    submit,
    changing,
  } = useSubmit(async () => {
    const result =
      mode === "add"
        ? initializing
          ? await window.tet.projects.initialize(addDirectory.trim())
          : await window.tet.projects.open(addDirectory.trim())
        : await cloneRepository();
    if (result.ok) {
      return undefined;
    }
    // Only the first time: a second failure must not discard what was typed.
    if (result.loginUrl !== undefined && loginUrl === null) {
      setLoginUrl(result.loginUrl);
      setLogin(emptyLogin(result.loginUrl));
      // An account's token the host refused: the login typed next goes in its stead.
      setAccountId(null);
    }
    if (result.notRepository) {
      setUninitialized(addDirectory.trim());
    }
    return result.error;
  }, onClose);

  // Fields survive a tab switch.
  const switchMode = changing(setMode);

  // The listing only reads, and its late answer is dropped (RemoteTab): it holds no Cancel.
  const locked = adding || accountBusy;
  const busy = locked || listing;
  // The remote tab has none: an account's sign-in is its own button, a repository's clone its row's.
  const primary: DialogPrimary | undefined =
    mode !== "remote"
      ? {
          label: initializing ? "Initialize" : (MODES.find((entry) => entry.id === mode)?.label ?? ""),
          disabled: !ready || busy,
          run: () => void submit(),
        }
      : undefined;

  /** A remote row's Clone: the clone tab filled in, with the row's account. */
  const cloneFromRemote = (repository: RemoteRepository, fromAccountId: string): void => {
    setUrl(repository.cloneUrl);
    setName(repository.name);
    setAccountId(fromAccountId);
    // A login asked for a previous url would be sent instead of the row's account.
    setLoginUrl(null);
    setMode("clone");
  };

  return (
    <DialogFrame
      header={{ tabs: MODES, active: mode, onSelect: switchMode }}
      error={mode === "remote" ? listError : refused}
      className="tall"
      busy={busy}
      locked={locked}
      onCancel={onClose}
      primary={primary}
    >
      {mode === "remote" && <RemoteTab onClone={cloneFromRemote} hold={setListing} onBusy={setAccountBusy} onError={setListError} />}
      {mode === "clone" && (
        <>
          <TextField
            label="Repository URL"
            value={url}
            placeholder="https://github.com/owner/repository.git"
            onChange={changing((next: string) => {
              setUrl(next);
              // Hand-edited: the remote tab's account, or a login asked for, must not carry over to a
              // new host.
              setAccountId(null);
              setLoginUrl(null);
            })}
          />
          <PathField label="Destination" value={cloneDirectory} pickTitle="Clone Into" onChange={changing(setCloneDirectory)} />
          <TextField label="Folder name" value={folderName} onChange={changing(setName)} />
          {loginUrl !== null && (
            // Its failure shows beside the buttons, as the tab's others do (`refused`).
            <GitLoginFields url={loginUrl} value={login} onChange={changing(setLogin)} busy={busy} field={loginField} />
          )}
        </>
      )}
      {mode === "add" && (
        <>
          <PathField label="Repository path" value={addDirectory} pickTitle="Add Repository" onChange={changing(setAddDirectory)} />
          {initializing && (
            <p className="dialog-detail">Initialize creates a git repository in this folder, and the folder where it is missing.</p>
          )}
        </>
      )}
    </DialogFrame>
  );
}
