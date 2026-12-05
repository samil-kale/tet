import { MasterDetail } from "../ui/MasterDetail";
import { AccountForm, AccountList, useAccountRows } from "./AccountList";

interface ProviderAccountsProps {
  /** An account is being added or removed: the dialog holds its tabs and Cancel until it is done. */
  onBusy: (busy: boolean) => void;
}

/**
 * The Settings' Accounts tab, laid out as Add Repository's Remote tab: the accounts added for the
 * git hosts, a row each, and the picked one's fields beside them. Adding and removing act at once,
 * since the host checks a token on the spot and a removal deletes it.
 */
export function ProviderAccounts({ onBusy }: ProviderAccountsProps) {
  const accountRows = useAccountRows(onBusy);
  return (
    <MasterDetail>
      <AccountList accountRows={accountRows} />
      <AccountForm accountRows={accountRows} />
    </MasterDetail>
  );
}
