import * as path from "node:path";
import type { MailAccount } from "../../shared/types/contacts";
import { readRows, writeJson } from "../util/json-file";
import { seal, unseal } from "../util/sealed";

/** What the file holds: the account plus its password, encrypted by the OS and base64-wrapped. */
interface StoredMailAccount extends MailAccount {
  password: string;
}

/**
 * The mail account TET reads, in `~/.tet/mail-accounts.json`: one at most, kept as a list as the
 * other accounts' files are. Its password leaves this class only decrypted into the contacts process
 * as it connects; the renderer never sees one.
 */
export class MailAccountStore {
  private readonly file: string;
  private accounts: StoredMailAccount[] = [];

  constructor(dataRoot: string) {
    this.file = path.join(dataRoot, "mail-accounts.json");
    this.accounts = readRows<StoredMailAccount>(this.file, ["email", "host", "password"], (entry) => typeof entry.port === "number");
  }

  get(): MailAccount | undefined {
    const [entry] = this.accounts;
    return entry && { email: entry.email, host: entry.host, port: entry.port };
  }

  /** The decrypted password; undefined where there is none or it cannot be decrypted. */
  async password(): Promise<string | undefined> {
    const [entry] = this.accounts;
    return entry && (await unseal(entry.password));
  }

  /** Keeps the account in place of any other; throws when it cannot be sealed or written. */
  async set(account: MailAccount, password: string): Promise<void> {
    this.save([{ email: account.email, host: account.host, port: account.port, password: await seal(password) }]);
  }

  remove(): void {
    this.save([]);
  }

  /** Throws when the file cannot be written, the account unchanged. */
  private save(accounts: StoredMailAccount[]): void {
    writeJson(this.file, accounts);
    this.accounts = accounts;
  }
}
