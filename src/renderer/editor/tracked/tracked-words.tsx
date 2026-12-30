import { Fragment } from "react";
import {
  type ChangeRequestFilter,
  type IssueFilter,
  type TrackedDetail,
  type ChangeRequestDetail,
  isChangeRequest,
  titleCased,
  type TrackedRef,
  changeRequestName,
} from "../../../shared/types/providers";

export const DAY_MS = 86_400_000;

/** The day of a time, counted from today where that says more than the date. */
export function dayOf(at: string): string {
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / DAY_MS);
  return days === 0 ? "Today" : days === 1 ? "Yesterday" : new Date(at).toLocaleDateString();
}

/** The longest unit first: a time is counted in the first it fills. */
export const ELAPSED_UNITS = [
  ["week", 7 * DAY_MS],
  ["day", DAY_MS],
  ["hour", 3_600_000],
  ["minute", 60_000],
] as const;

export const RELATIVE_TIME = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

/** Worded as GitHub does: how long ago for 30 days, then its date, with the year where it is not
 *  this one. */
export function agoOf(at: string): string {
  const date = new Date(at);
  const elapsed = Date.now() - date.getTime();
  if (elapsed >= 30 * DAY_MS) {
    const year = date.getFullYear() === new Date().getFullYear() ? undefined : "numeric";
    return `on ${date.toLocaleDateString("en-US", { month: "short", day: "numeric", year })}`;
  }
  const filled = ELAPSED_UNITS.find(([, ms]) => elapsed >= ms);
  return filled ? RELATIVE_TIME.format(-Math.floor(elapsed / filled[1]), filled[0]) : "now";
}

/** Undefined for an issue. */
export function changeRequestOf(detail: TrackedDetail): ChangeRequestDetail | undefined {
  return isChangeRequest(detail) ? detail : undefined;
}

/** What the tab calls what it shows, in title case: "Issue", or the host's own word for a change
 *  request, "Pull Request" or "Merge Request". */
export function trackedNoun(detail: TrackedDetail): string {
  const request = changeRequestOf(detail);
  return request ? titleCased(request.kind.noun) : "Issue";
}

/** Why the account cannot do `action` on the host, for the tooltip of what is then off; undefined where it may. */
export function rightRefusal(allowed: boolean | undefined, action: string): string | undefined {
  return allowed === true
    ? undefined
    : allowed === false
      ? `This account cannot ${action}.`
      : `Could not verify this account's permission to ${action}.`;
}

export function trackedRefOf(detail: TrackedDetail): TrackedRef {
  return { kind: isChangeRequest(detail) ? "change-request" : "issue", number: detail.number };
}

/** How the tab names it: `#142`, `!42`. */
export function numberOf(detail: TrackedDetail): string {
  const request = changeRequestOf(detail);
  return request ? changeRequestName(request.kind, request.number) : `#${detail.number}`;
}

/** Items as a sentence lists them, each drawn by `show`, the last joined by `joiner`. */
export function listed<T = string>(items: T[], show: (item: T) => React.ReactNode, joiner = "and"): React.ReactNode {
  return items.map((item, index) => (
    <Fragment key={index}>
      {index > 0 && (index === items.length - 1 ? ` ${joiner} ` : ", ")}
      {show(item)}
    </Fragment>
  ));
}

export function login(name: string): React.ReactNode {
  return <span className="tracked-event-name">{name}</span>;
}

export function label(name: string): React.ReactNode {
  return <span className="label-pill">{name}</span>;
}

/** As the bar says it: open or closed, a change request also draft or merged. */
export function stateOf(detail: TrackedDetail): string {
  const request = changeRequestOf(detail);
  if (request?.state === "merged") {
    return "Merged";
  }
  if (!detail.open) {
    return "Closed";
  }
  return request?.draft ? "Draft" : "Open";
}

/** What a section says in place of its rows while the host has none of `plural` in the state picked;
 *  undefined under a filter narrowing further, which may only hide them. */
export function noneWords(plural: string, { state, labels, ...people }: IssueFilter | ChangeRequestFilter): string | undefined {
  if (labels.length > 0 || Object.values(people).some((value) => value !== undefined)) {
    return undefined;
  }
  return `No ${state === undefined ? "" : `${state} `}${plural} to show.`;
}
