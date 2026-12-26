import { sameProjectRef, type ProjectRef } from "../../shared/types/project";
import { LINK_KINDS, type LinkKind, type LinkRef, type TabDescriptor, type TabRef, type LinkChange } from "../../shared/types/terminals";
import { forgetLinkedSession, linkSession, sessionLinks, unlinkSession } from "../store/session-links";
import { logFailure } from "../util/json-file";
import type { TabState } from "./tab-state";

function isTab(tab: TabRef, ref: ProjectRef, tabId: string): boolean {
  return tab.tabId === tabId && sameProjectRef(tab.ref, ref);
}

/**
 * Every link between the project's issues, change requests and contacts and its sessions, in the
 * repository and its worktrees alike: each has one session, a session one of each kind: once linked,
 * the window offers "Open Session" in place of "Send to Agent", and a contact's message goes into the
 * session. A session's link is kept by the store (session-links.ts). A tab that has no session yet, or
 * waits to claim another, holds its link here until it claims one (`claimed`), standing in for the
 * linked session meanwhile. What changes a link calls `changed`, for every tab of the project to show
 * it.
 */
export class TrackedLinks {
  /** Per kind and project, each one's tab that links its session once it has one. */
  private readonly waiting = new Map<string, Map<number, TabRef>>();

  constructor(
    private readonly dataRoot: string,
    /** Whether the tab is open in its repository or worktree: a closed one waits no more. */
    private readonly isOpen: (tab: TabRef) => boolean,
    private readonly changed: (projectId: string) => void,
  ) {}

  /** The project's waiting tabs of the kind, those closed meanwhile dropped. */
  private waitingOf(projectId: string, kind: LinkKind): Map<number, TabRef> {
    const key = `${kind}\u0000${projectId}`;
    let waiting = this.waiting.get(key);
    if (!waiting) {
      waiting = new Map();
      this.waiting.set(key, waiting);
    }
    for (const [number, at] of waiting) {
      if (!this.isOpen(at)) {
        waiting.delete(number);
      }
    }
    return waiting;
  }

  private waitedBy(waiting: Map<number, TabRef>, ref: ProjectRef, tabId: string): number | undefined {
    return [...waiting].find(([, at]) => isTab(at, ref, tabId))?.[0];
  }

  /** What each of the repository's or worktree's tabs shows linked, by its id: of each kind the one
   *  it waits for, else its session's, unless another tab waits for that one. */
  linksOf(ref: ProjectRef, tabs: readonly TabState[]): Map<string, NonNullable<TabDescriptor["linked"]>> {
    const links = new Map<string, NonNullable<TabDescriptor["linked"]>>();
    for (const kind of LINK_KINDS) {
      for (const [tabId, number] of this.linksOfKind(ref, tabs, kind)) {
        links.set(tabId, { ...links.get(tabId), [kind]: number });
      }
    }
    return links;
  }

  /** `linksOf` of one kind. The store is read once, and not at all for tabs without a session. */
  private linksOfKind(ref: ProjectRef, tabs: readonly TabState[], kind: LinkKind): Map<string, number> {
    const waiting = this.waitingOf(ref.projectId, kind);
    const linked = new Map<string, number>();
    for (const [number, at] of waiting) {
      if (sameProjectRef(at.ref, ref)) {
        linked.set(at.tabId, number);
      }
    }
    const sessions = new Map(tabs.flatMap((tab) => (tab.sessionId && !linked.has(tab.tabId) ? [[tab.sessionId, tab.tabId]] : [])));
    if (sessions.size === 0) {
      return linked;
    }
    for (const [number, link] of Object.entries(sessionLinks(this.dataRoot, ref.projectId, kind))) {
      const tabId = sessions.get(link.sessionId);
      if (tabId !== undefined && sameProjectRef(link.ref, ref) && !waiting.has(Number(number))) {
        linked.set(tabId, Number(number));
      }
    }
    return linked;
  }

  /**
   * Links the tab to one of the kind, taking it off any other of the kind: by its session where it
   * has one, else by the one it claims, waiting meanwhile. Answers what that changed beside the link.
   * Throws when the store cannot be written, nothing changed.
   */
  link(ref: ProjectRef, tabId: string, sessionId: string | undefined, { kind, number }: LinkRef): LinkChange {
    const waiting = this.waitingOf(ref.projectId, kind);
    const waited = this.waitedBy(waiting, ref, tabId);
    const other = waiting.get(number);
    const displaced = other !== undefined && !isTab(other, ref, tabId);
    let change: LinkChange;
    if (sessionId === undefined) {
      change = {
        ...(waited !== undefined && waited !== number && { movedFrom: waited }),
        ...((displaced || number in sessionLinks(this.dataRoot, ref.projectId, kind)) && { replacedSession: true }),
      };
    } else {
      change = { ...linkSession(this.dataRoot, ref, kind, number, sessionId), ...(displaced && { replacedSession: true }) };
    }
    if (waited !== undefined) {
      waiting.delete(waited);
    }
    if (sessionId === undefined) {
      waiting.set(number, { ref, tabId });
    } else {
      waiting.delete(number);
    }
    this.changed(ref.projectId);
    return change;
  }

  /** Takes the tab, its session or its waiting, off one of the kind. Throws when the store cannot be
   *  written, nothing changed. */
  unlink(ref: ProjectRef, tabId: string, sessionId: string | undefined, { kind, number }: LinkRef): void {
    if (sessionId !== undefined) {
      unlinkSession(this.dataRoot, ref, kind, number, sessionId);
    }
    const waiting = this.waitingOf(ref.projectId, kind);
    const at = waiting.get(number);
    if (at && isTab(at, ref, tabId)) {
      waiting.delete(number);
    }
    this.changed(ref.projectId);
  }

  /** Takes whatever session or waiting tab of the project is linked to one, as when a contact is taken
   *  off the project. A failure to write is logged: left behind, the link is only unused. */
  forget(projectId: string, { kind, number }: LinkRef): void {
    forgetLinkedSession(this.dataRoot, projectId, kind, number);
    this.waitingOf(projectId, kind).delete(number);
    this.changed(projectId);
  }

  /** The project's session or waiting tab linked to `from` linked to `to` instead, as when a contact
   *  is merged into another; forgotten where `to` has one of its own. A failure to write is logged:
   *  left behind, the link is only unused. */
  move(projectId: string, { kind, number: from }: LinkRef, to: number): void {
    const links = sessionLinks(this.dataRoot, projectId, kind);
    const waiting = this.waitingOf(projectId, kind);
    const taken = to in links || waiting.has(to);
    const session = links[from];
    if (session && !taken) {
      logFailure(`move the session of a ${kind}`, () => linkSession(this.dataRoot, session.ref, kind, to, session.sessionId));
    }
    forgetLinkedSession(this.dataRoot, projectId, kind, from);
    const tab = waiting.get(from);
    waiting.delete(from);
    if (tab && !taken) {
      waiting.set(to, tab);
    }
    this.changed(projectId);
  }

  /** The tab claimed its session: the links it waited to make, of every kind, are made. A failure is
   *  logged, as the claim goes on. */
  claimed(ref: ProjectRef, tabId: string, sessionId: string): void {
    let made = false;
    for (const kind of LINK_KINDS) {
      const waiting = this.waitingOf(ref.projectId, kind);
      const number = this.waitedBy(waiting, ref, tabId);
      if (number !== undefined) {
        waiting.delete(number);
        logFailure(`link a session to its ${kind}`, () => linkSession(this.dataRoot, ref, kind, number, sessionId));
        made = true;
      }
    }
    if (made) {
      this.changed(ref.projectId);
    }
  }
}
