/**
 * Hook reports are ordered by when they were made (ControlRequest.at), never by arrival: a late one
 * of the session left behind would take the tab back to it.
 *
 * How far behind the last applied one a report counts as having lost a race (two hooks in flight)
 * and is dropped. Further behind, the reporter's clock jumped back (a sandbox's, corrected after the
 * host slept), and as all of a tab's hooks share one clock it is taken, or the tab would keep its
 * session until time caught up.
 */
export const REPORT_STALE_MS = 30_000;

/** Whether a report still has something to say, given when the last one applied here was made. */
export function reportApplies(lastReportAt: number | undefined, at: number): boolean {
  const behind = (lastReportAt ?? 0) - at;
  return behind <= 0 || behind > REPORT_STALE_MS;
}
