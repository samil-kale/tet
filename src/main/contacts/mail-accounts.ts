import * as path from "node:path";
import type { MailAccount } from "../../shared/types/contacts";
import { readRows, writeJson } from "../util/json-file";
import { seal, unseal } from "../util/sealed";

/** What the file holds: the account plus its password, encrypted by the OS and base64-wrapped. */
interface StoredMailAccount extends MailAccount {
  password: string;
}

/** The account alone, without the password beside it. */
export function accountOf({ email, host, port, smtpHost, smtpPort }: MailAccount): MailAccount {
  return { email, host, port, smtpHost, smtpPort };
}

/**
 * The mail account, in `~/.tet/mail-accounts.json`: one at most, kept as a list as the
 * other accounts' files are. Its password leaves this class only decrypted into the contacts process
 * as it connects; the renderer never sees one. An entry without its SMTP server is none.
 */
export class MailAccountStore {
  private readonly file: string;
  private accounts: StoredMailAccount[] = [];

  constructor(dataRoot: string) {
    this.file = path.join(dataRoot, "mail-accounts.json");
    this.accounts = readRows<StoredMailAccount>(
      this.file,
      ["email", "host", "smtpHost", "password"],
      (entry) => typeof entry.port === "number" && typeof entry.smtpPort === "number",
    );
  }

  get(): MailAccount | undefined {
    const [entry] = this.accounts;
    return entry && accountOf(entry);
  }

  /** The decrypted password; undefined where there is none or it cannot be decrypted. */
  async password(): Promise<string | undefined> {
    const [entry] = this.accounts;
    return entry && (await unseal(entry.password));
  }

  /** Keeps the account in place of any other; throws when it cannot be sealed or written. */
  async set(account: MailAccount, password: string): Promise<void> {
    this.save([{ ...accountOf(account), password: await seal(password) }]);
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
