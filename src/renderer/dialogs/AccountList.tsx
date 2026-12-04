import { useEffect, useState } from "react";
import type { ProviderAccount } from "../../shared/types/providers";
import {
  AccountFields,
  accountReady,
  addAccount,
  emptyAccount,
  PROVIDER_LABEL,
  removeAccount,
  type AccountDraft,
} from "../git/ProviderAccount";
import { ActionLink } from "../ui/ActionLink";
import { confirmed, filled, refusal } from "../ui/Dialog";
import { FieldColumn, FieldRow } from "../ui/Field";
import { IconButton } from "../ui/IconButton";
import { CloseIcon } from "../ui/icons";
import { atLeastOne, patched, RowMark, without, withId, type Row } from "../ui/RowSection";
import { useBusy } from "../ui/use-busy";

/** A row's account: a stored one, or a new one ("New account") until its host answers with the
 *  login. `draft` the fields, a stored account's without a token, which never reaches the renderer;
 *  `mark` what the host refused of a new one's token, or why a stored one could not be removed. */
interface AccountEntry {
  account?: ProviderAccount;
  draft: AccountDraft;
  mark?: string;
}

type AccountRow = Row<AccountEntry>;

/** What "+ Add account" adds, and what stands in where there is no account (`atLeastOne`). */
function newAccount(): AccountEntry {
  return { draft: emptyAccount() };
}

function storedAccount(account: ProviderAccount): AccountEntry {
  return { account, draft: { provider: account.provider, host: account.host, token: "" } };
}

/** The rows of `AccountList` and what is done to them. */
export interface AccountRows {
  rows: AccountRow[];
  /** The row whose account is shown beside the list: the one picked, else the first. */
  shown: AccountRow | undefined;
  /** A sign-in or removal runs: the rows cannot be picked. */
  busy: boolean;
  show: (id: string) => void;
  add: () => void;
  edit: (id: string, draft: AccountDraft) => void;
  remove: (row: AccountRow) => Promise<void>;
  signIn: (row: AccountRow) => Promise<void>;
}

/**
 * The accounts as the Settings' Accounts tab and Add Repository's Remote tab list them, acting at
 * once: a new account is stored as its host accepts the token, a stored one deleted with its token
 * as it is removed. Either holds the dialog (`onBusy`) until the answer lands beside the row.
 * `onSignedIn` follows a sign-in; a fresh token of a stored account answers with that account.
 */
export function useAccountRows(onBusy: (busy: boolean) => void, onSignedIn?: (account: ProviderAccount) => void): AccountRows {
  const [rows, setRows] = useState<AccountRow[]>([]);
  const [shownId, setShownId] = useState<string | null>(null);
  const { busy, run } = useBusy();

  useEffect(() => {
    void window.tet.providers.accounts().then((accounts) =>
      setRows(
        atLeastOne(
          accounts.map((account) => withId(storedAccount(account))),
          newAccount(),
        ),
      ),
    );
  }, []);

  useEffect(() => {
    onBusy(busy);
    return () => onBusy(false);
  }, [busy, onBusy]);

  const add = (): void => {
    const row = withId(newAccount());
    setRows((current) => [...current, row]);
    setShownId(row.id);
  };

  /** Typing clears what the host refused. */
  const edit = (id: string, draft: AccountDraft): void => setRows((current) => patched(current, id, { draft, mark: undefined }));

  /** A new account goes without asking: nothing of it is stored. */
  const remove = async (row: AccountRow): Promise<void> => {
    const { account } = row;
    if (account) {
      const answer = await confirmed({
        title: "Remove account",
        message: `Remove ${account.user} on ${account.host}?`,
        detail: "The stored token is deleted with it.",
        confirmLabel: "Remove",
      });
      if (!answer) {
        return;
      }
      const failed = refusal(await run(() => removeAccount(account.id)));
      if (failed !== undefined) {
        setRows((current) => patched(current, row.id, { mark: failed }));
        return;
      }
    }
    setRows((current) => atLeastOne(without(current, row.id), newAccount()));
  };

  const signIn = async (row: AccountRow): Promise<void> => {
    const result = await run(() => addAccount(row.draft));
    if (!result.ok) {
      setRows((current) => patched(current, row.id, { mark: result.error }));
      return;
    }
    const { account } = result;
    setRows((current) =>
      // A row of the account already stored is this one now (AccountStore.add).
      patched(
        current.filter((other) => other.id === row.id || other.account?.id !== account.id),
        row.id,
        { ...storedAccount(account), mark: undefined },
      ),
    );
    onSignedIn?.(account);
  };

  const shown = rows.find((row) => row.id === shownId) ?? rows[0];
  return { rows, shown, busy, show: setShownId, add, edit, remove, signIn };
}

/** The accounts, a row each with its removal, and "+ Add account" under them. */
export function AccountList({ accountRows: { rows, shown, busy, show, add, remove } }: { accountRows: AccountRows }) {
  return (
    <div className="master-list">
      {rows.map((row) => (
        <div
          key={row.id}
          className={`list-row master-row two-line${row === shown ? " active" : ""}${busy ? " disabled" : ""}`}
          // Not while busy: picking a row swaps the fields beside the list.
          onClick={busy ? undefined : () => show(row.id)}
        >
          <span className="list-main">
            <span className="list-label">{row.account?.user ?? "New account"}</span>
            <span className="list-detail">
              {PROVIDER_LABEL[row.draft.provider]}
              {filled(row.draft.host) && ` · ${row.draft.host.trim()}`}
            </span>
          </span>
          <RowMark title={row.mark} />
          <IconButton title="Remove account" isolated onClick={() => void remove(row)}>
            <CloseIcon />
          </IconButton>
        </div>
      ))}
      <div className="master-add">
        <ActionLink onClick={add}>+ Add account</ActionLink>
      </div>
    </div>
  );
}

/**
 * The shown row's fields beside the list. A new account's take a token, and "Sign in" (Enter in a
 * field too) has its host check it and stores the account at once; what the host refused stands
 * under the token field and as the row's mark. A stored account's are dimmed.
 */
export function AccountForm({ accountRows: { shown, edit, signIn } }: { accountRows: AccountRows }) {
  if (!shown) {
    return null;
  }
  const stored = shown.account !== undefined;
  const ready = !stored && accountReady(shown.draft);
  const submit = (): void => {
    if (ready) {
      void signIn(shown);
    }
  };
  return (
    <FieldColumn fill>
      <AccountFields
        value={shown.draft}
        stored={stored}
        onChange={(draft) => edit(shown.id, draft)}
        error={stored ? undefined : shown.mark}
        onEnter={submit}
      />
      {!stored && (
        <FieldRow>
          <button type="button" className="button secondary" disabled={!ready} onClick={submit}>
            Sign in
          </button>
        </FieldRow>
      )}
    </FieldColumn>
  );
}
