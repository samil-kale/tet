/** The first wait before connecting again, doubled per failure up to `MAX_RETRY_MS`. */
const FIRST_RETRY_MS = 1000;
const MAX_RETRY_MS = 5 * 60 * 1000;

/** Failures in a row after which the user is told the connection is down. */
const FAILURES_TOLD = 5;

/**
 * Connecting a channel again after its connection failed, waiting longer each time, and telling the
 * user once it failed a few times in a row (`told`), as WhatsApp's and the mail account's do alike.
 */
export class Reconnect {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private failures = 0;

  constructor(
    private readonly connect: () => void,
    private readonly told: () => void,
  ) {}

  /** Another failure: `connect` runs after a wait that grows with each in a row. Once is enough
   *  while one waits. */
  later(): void {
    if (this.timer) {
      return;
    }
    this.failures++;
    if (this.failures === FAILURES_TOLD) {
      this.told();
    }
    const wait = Math.min(FIRST_RETRY_MS * 2 ** (this.failures - 1), MAX_RETRY_MS);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.connect();
    }, wait);
  }

  /** Connected: the next failure waits the shortest again. */
  succeeded(): void {
    this.failures = 0;
  }

  /** Nothing waits any more. */
  cancel(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }
}
