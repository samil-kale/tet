/** Runs `action` once the one underway under `name` in `queue` is over, however it ended. */
export function inTurn<T>(queue: Map<string, Promise<unknown>>, name: string, action: () => Promise<T>): Promise<T> {
  const turn = (queue.get(name) ?? Promise.resolve()).catch(() => undefined).then(action);
  queue.set(name, turn);
  const forget = (): void => {
    if (queue.get(name) === turn) {
      queue.delete(name);
    }
  };
  turn.then(forget, forget);
  return turn;
}

/** Lets everything already waiting in the event loop run first. */
export function yieldToLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/** Waits for `promise` at most `ms`: true where it settled by then, whichever way. Its outcome is
 *  dropped, so a rejection after the wait is no unhandled one. */
export function settledWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  return Promise.race([
    promise.then(
      () => true,
      () => true,
    ),
    timedOut,
  ]).finally(() => clearTimeout(timer));
}

/**
 * `run` one at a time: `start` runs it now or, asked while it runs, once more after, however often it was
 * asked. `running` waits for the run under way. What goes wrong is `run`'s to catch.
 */
export function coalesced(run: () => Promise<void>): { start: () => void; running: () => Promise<void> } {
  let current: Promise<void> | undefined;
  let again = false;
  const start = (): void => {
    if (current) {
      again = true;
      return;
    }
    current = run().finally(() => {
      current = undefined;
      if (again) {
        again = false;
        start();
      }
    });
  };
  return { start, running: () => current ?? Promise.resolve() };
}

/** `fn` over `items` with at most `limit` calls pending; results in the order of `items`. */
export async function mapLimited<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await fn(items[index]);
      }
    }),
  );
  return results;
}
