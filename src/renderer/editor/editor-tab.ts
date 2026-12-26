import type { AgentId } from "../../shared/types/agents";
import { contactFileName } from "../../shared/types/contacts";
import type { ProjectRef } from "../../shared/types/project";
import { sameTracked, trackedFileName, type TrackedKind, type TrackedRef } from "../../shared/types/providers";
import type { HandoverResult, LinkRef, LinkedSession } from "../../shared/types/terminals";
import { notify } from "../ui/Notices";

/**
 * The non-terminal tabs: a project's files in monaco, VS Code's preview semantics. One preview tab
 * per repository or worktree, replaced by the next file opened until an edit, "Keep Open" or an
 * Explorer double-click keeps it. Which tab is the preview is the editor's own state
 * (`editor-views.ts`), decided where an edit lands. A path is open in at most one tab per repository
 * or worktree, a commit's file in one per commit, and an issue or change request in one.
 * Renderer-only: no pty, no session; a restart brings it back under its id (`use-tab-restore.ts`,
 * `serializeLayout`).
 *
 * Ids count up within a run, after a stamp of the run, so the preview tab keeps its id, pane and
 * place when its file changes, and a restored tab's id is never handed out again. The prefix is
 * shaped unlike any session id, which `loadLayout` hands back as tab ids.
 */
const EDITOR_TAB_PREFIX = "tet:editor:";

const RUN_STAMP = Date.now().toString(36);

let editorTabs = 0;

export function nextEditorTabId(): string {
  return `${EDITOR_TAB_PREFIX}${RUN_STAMP}-${++editorTabs}`;
}

/** The match a search result opens its file at, 1-based as the editor counts. */
export interface EditorReveal {
  line: number;
  column: number;
  length: number;
}

/** A file as a commit left it, against the commit's first parent: the Graph's diff. */
export interface CommitSide {
  sha: string;
  /** The first parent; absent for a root commit. */
  parent?: string;
  /** A rename's source path, the one the parent has. */
  origPath?: string;
}

/** How a file is opened. */
export interface OpenEditor {
  /** The side the tab opens on: against HEAD from the changes list, a plain file from everywhere
   *  else, as in VS Code. A tab already open only ever has its diff switched on. */
  diff?: boolean;
  /** A tab of its own instead of the project's preview tab. */
  keep?: boolean;
  /** Left behind its pane's active tab (`tet-ctl editor-open --background`). */
  background?: boolean;
  /** A Markdown file with its preview beside the editor, and the default for the ones after. */
  markdownPreview?: boolean;
  /** Brought back by a restart (`use-tab-restore.ts`): its source, diff, Markdown preview and view
   *  as they were left, the default left alone; a file gone meanwhile shows as such, without a
   *  notice. */
  restored?: EditorEntry;
  /** A search result's match, selected once the file's text is in the editor. */
  reveal?: EditorReveal;
  /** The file at a commit, read-only, instead of the working tree's. */
  commit?: CommitSide;
  /** The project's issue or change request, as `trackedFileName`: no file of the tree. */
  tracked?: TrackedRef;
  /** A contact, by TET's id of it, as `contactFileName`: no file of the tree. */
  contact?: number;
}

/** Opens a contact in an editor tab as `open` opens a file: by its `contactFileName`. */
export function openContactTab<T>(
  open: (ref: ProjectRef, path: string, how: OpenEditor) => T,
  ref: ProjectRef,
  contactId: number,
  how: Omit<OpenEditor, "contact" | "tracked"> = {},
): T {
  return open(ref, contactFileName(contactId), { ...how, contact: contactId });
}

/** Opens the project's issue or change request in an editor tab as `open` opens a file: by its
 *  `trackedFileName`. */
export function openTrackedTab<T>(
  open: (ref: ProjectRef, path: string, how: OpenEditor) => T,
  ref: ProjectRef,
  tracked: TrackedRef,
  how: Omit<OpenEditor, "tracked"> = {},
): T {
  return open(ref, trackedFileName(tracked), { ...how, tracked });
}

/** The editor alone, the preview beside it, or the preview alone. */
export type MarkdownPreviewMode = "off" | "side" | "only";

export const MARKDOWN_PREVIEW_MODES: readonly MarkdownPreviewMode[] = ["off", "side", "only"];

/** What a restart brings back of an editor tab, kept in the layout (`serializeLayout`), read from
 *  the editor (`editorEntry`). */
export interface EditorEntry {
  path: string;
  commit?: CommitSide;
  tracked?: TrackedRef;
  contact?: number;
  preview: boolean;
  diff: boolean;
  markdownPreview: MarkdownPreviewMode;
  /** Cursor, scroll and folds, in monaco's own shape (`saveViewState`). */
  viewState?: unknown;
}

export interface EditorTab {
  tabId: string;
  ref: ProjectRef;
  /** Repository-relative path of the file shown. */
  path: string;
  /** Set for a Graph diff: a path is then open once per commit. */
  commit?: CommitSide;
  /** Set for an issue or change request, whose `path` is only its `trackedFileName`. */
  tracked?: TrackedRef;
  /** Set for a contact, whose `path` is only its `contactFileName`. */
  contact?: number;
}

/** Closes every tab of an issue that is gone, in the repository and its worktrees. Set by `useEditorOpening`. */
let issueGoneHandler: ((projectId: string, number: number) => void) | undefined;

export function setIssueGoneHandler(handler: (projectId: string, number: number) => void): () => void {
  issueGoneHandler = handler;
  return () => {
    if (issueGoneHandler === handler) {
      issueGoneHandler = undefined;
    }
  };
}

export function issueGone(projectId: string, number: number): void {
  issueGoneHandler?.(projectId, number);
}

/** Closes every tab of a contact in the project's repository and worktrees, as it is taken off the
 *  project, or in every project (no `projectId`), as it is merged into another. Set by
 *  `useEditorOpening`. */
let contactGoneHandler: ((contactId: number, projectId?: string) => void) | undefined;

export function setContactGoneHandler(handler: (contactId: number, projectId?: string) => void): () => void {
  contactGoneHandler = handler;
  return () => {
    if (contactGoneHandler === handler) {
      contactGoneHandler = undefined;
    }
  };
}

export function contactGone(contactId: number, projectId?: string): void {
  contactGoneHandler?.(contactId, projectId);
}

/** Shows a tab opened on an issue or change request or linked to one, making its repository or
 *  worktree active. Set by `useEditorOpening`. */
let trackedTabHandler: ((ref: ProjectRef, tabId: string) => void) | undefined;

export function setTrackedTabHandler(handler: (ref: ProjectRef, tabId: string) => void): () => void {
  trackedTabHandler = handler;
  return () => {
    if (trackedTabHandler === handler) {
      trackedTabHandler = undefined;
    }
  };
}

/** Shows the tab main opened on an issue, a change request or a contact's message, or a notice of
 *  what refused it. */
function showOpened(ref: ProjectRef, result: HandoverResult): void {
  if (result.ok) {
    trackedTabHandler?.(ref, result.tab.tabId);
  } else {
    notify("error", result.error);
  }
}

/** Shows a new tab of the agent in the repository or worktree, the issue or change request its first
 *  prompt; a notice when it cannot be read. */
export async function sendTrackedToAgent(ref: ProjectRef, tracked: TrackedRef, agentId: AgentId): Promise<void> {
  showOpened(ref, await window.tet.tracked.sendToAgent(ref, tracked, agentId));
}

/** Shows a new tab of the agent in the repository or worktree, the contact's message its first prompt,
 *  or without one the contact alone; a notice when it cannot be made. */
export async function sendContactToAgent(
  ref: ProjectRef,
  contactId: number,
  messageId: string | undefined,
  agentId: AgentId,
): Promise<void> {
  showOpened(ref, await window.tet.contacts.sendToAgent(ref, contactId, messageId, agentId));
}

/** Types the contact's message into its session and shows it, an archived one reopened by main; a
 *  notice of what refused it. */
export async function sendContactToSession(session: LinkedSession, contactId: number, messageId: string): Promise<void> {
  const result = await window.tet.contacts.sendToSession(session.ref.projectId, contactId, messageId);
  if (result.ok) {
    trackedTabHandler?.(session.ref, session.tabId);
  } else {
    notify("error", result.error);
  }
}

/** Shows a new tab of the agent in the repository or worktree that makes an issue of the contact's
 *  message; a notice when it cannot be made. */
export async function createContactIssue(ref: ProjectRef, contactId: number, messageId: string, agentId: AgentId): Promise<void> {
  showOpened(ref, await window.tet.contacts.createIssue(ref, contactId, messageId, agentId));
}

/** Brings a linked session to the front, an archived one reopened first; a notice when it cannot
 *  be. */
export async function openLinkedSession({ ref, tabId, archived }: LinkedSession): Promise<void> {
  if (archived) {
    const result = await window.tet.archive.reopen(ref, tabId);
    if (!result.ok) {
      notify("error", result.error);
      return;
    }
  }
  trackedTabHandler?.(ref, tabId);
}

/** Takes a session off the issue, change request or contact; a notice when it cannot be. */
export async function unlinkSession({ ref, tabId }: LinkedSession, link: LinkRef): Promise<void> {
  const result = await window.tet.tabs.unlink(ref, tabId, link);
  if (!result.ok) {
    notify("error", result.error);
  }
}

/** Links the tab's session to the issue or change request it was dropped on; a notice says what
 *  that changed, named by `nameOf`, a click on it opening that one, or what refused it. */
export async function linkTrackedSession(
  ref: ProjectRef,
  tabId: string,
  tracked: TrackedRef,
  nameOf: (number: number) => string,
): Promise<void> {
  const result = await window.tet.tabs.link(ref, tabId, tracked);
  if (!result.ok) {
    notify("error", result.error);
    return;
  }
  const { movedFrom, replacedSession } = result;
  const linked =
    movedFrom === undefined
      ? `Session linked to ${nameOf(tracked.number)}`
      : `Session moved from ${nameOf(movedFrom)} to ${nameOf(tracked.number)}`;
  notify("info", replacedSession ? `${linked} in place of its previous one` : linked, { opens: { projectId: ref.projectId, tracked } });
}

const trackedListeners = new Set<(projectId: string, kind: TrackedKind) => void>();

/** Tells the section that a project's issue or change request changed through its tab, so that it
 *  reads again. */
export function trackedChanged(kind: TrackedKind, projectId: string): void {
  for (const listener of trackedListeners) {
    listener(projectId, kind);
  }
}

/** `listener` hears of changes of the kind alone. */
export function subscribeTracked(kind: TrackedKind, listener: (projectId: string) => void): () => void {
  const heard = (projectId: string, changed: TrackedKind): void => {
    if (changed === kind) {
      listener(projectId);
    }
  };
  trackedListeners.add(heard);
  return () => trackedListeners.delete(heard);
}

type EditorSource = Pick<EditorTab, "commit" | "tracked" | "contact">;

/** A commit's file, an issue, a change request and a contact are not in the working tree. */
export function inWorkingTree({ commit, tracked, contact }: EditorSource): boolean {
  return !commit && tracked === undefined && contact === undefined;
}

/** Whether `tab` shows what `wanted` names, so that it is not opened twice. */
export function showsSame(tab: EditorTab, wanted: EditorSource & { path: string }): boolean {
  return (
    tab.path === wanted.path &&
    tab.commit?.sha === wanted.commit?.sha &&
    sameTracked(tab.tracked, wanted.tracked) &&
    tab.contact === wanted.contact
  );
}

/** The path the Explorer marks open: tab `tabId`'s, where it shows the working tree's file. */
export function workingTreePathOf(tabs: EditorTab[] | undefined, tabId: string | undefined): string | null {
  const tab = tabs?.find((candidate) => candidate.tabId === tabId);
  return tab && inWorkingTree(tab) ? tab.path : null;
}

/** The number the kind's section marks open: of the issue or change request tab `tabId` shows. */
export function trackedNumberOf(kind: TrackedKind, tabs: EditorTab[] | undefined, tabId: string | undefined): number | null {
  const { tracked } = tabs?.find((candidate) => candidate.tabId === tabId) ?? {};
  return tracked?.kind === kind ? tracked.number : null;
}

/** The contact its section marks open: the one tab `tabId` shows. */
export function contactOfTab(tabs: EditorTab[] | undefined, tabId: string | undefined): number | null {
  return tabs?.find((candidate) => candidate.tabId === tabId)?.contact ?? null;
}

export function isEditorTabId(tabId: string): boolean {
  return tabId.startsWith(EDITOR_TAB_PREFIX);
}

/** Opens a file in the preview tab of the repository or worktree, a Markdown file with its preview
 *  beside the editor if asked. Set by `useEditorOpening`. */
let revealHandler: ((ref: ProjectRef, path: string, how: OpenEditor) => void) | undefined;

export function setRevealHandler(handler: (ref: ProjectRef, path: string, how: OpenEditor) => void): () => void {
  revealHandler = handler;
  return () => {
    if (revealHandler === handler) {
      revealHandler = undefined;
    }
  };
}

/** Opens the project's issue or change request in the preview tab of the repository or worktree, as
 *  a file is: a change request's linked issue. */
export function revealTracked(ref: ProjectRef, tracked: TrackedRef): void {
  if (revealHandler) {
    openTrackedTab(revealHandler, ref, tracked);
  }
}

/** A ctrl-clicked path or a Markdown preview's link: main finds it, opens one outside the
 *  repository itself, and says when there is none. */
export function openFile(ref: ProjectRef, filePath: string, markdownPreview = false): void {
  void window.tet.shell.openFile(ref, filePath).then((repoPath) => {
    if (repoPath) {
      revealHandler?.(ref, repoPath, { markdownPreview });
    }
  });
}
