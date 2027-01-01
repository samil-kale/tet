import type {
  Channel,
  Contact,
  ContactChange,
  ContactMessages,
  MailStatus,
  MessageCursor,
  NewContact,
  WhatsAppStatus,
} from "../shared/types/contacts";
import type { ProjectRef } from "../shared/types/project";
import type {
  ChangeRequestFilter,
  ChangeRequestKind,
  ChangeRequestListResult,
  ChangeRequestRow,
  ChangeRequestsLatest,
  Issue,
  IssueFilter,
  IssueListResult,
  IssueTrackerInfo,
  TrackedChange,
  TrackedDetail,
  TrackedFieldValue,
  TrackedLatest,
  TrackedOption,
} from "../shared/types/providers";
import type { FetchedMedia } from "./contacts/protocol";
import type { ListPage } from "./providers/provider";

/** What the services of issues, change requests and contacts do for both transports, ipc/ and ctl/:
 *  declared below ctl/, which gets them handed over (`ControlDeps`), and implemented above it. */

/** What an issue's tab and a change request's do alike on its host (tracked.ts's `trackedOps`); each
 *  throws what the host or the account refused (`refusable`). */
export interface TrackedOps {
  /** How a sentence names one: `issue #3`, `change request 4`. */
  nameOf(number: number): string;
  /** It, with its text: its tab's, and the file a tab opened on it starts with. */
  read(projectId: string, number: number): Promise<{ detail: TrackedDetail; markdown: string }>;
  /** The text, first prompt and title of a tab of the repository or worktree `ref` opened on it. */
  agentFile(ref: ProjectRef, number: number): Promise<{ content: string; prompt: string; title: string }>;
  /** An image of its text as a data url; null when it takes no token or cannot be read. */
  image(projectId: string, source: string): Promise<string | null>;
  fieldOptions(projectId: string, number: number, fieldId: string): Promise<TrackedOption[]>;
  setField(projectId: string, number: number, fieldId: string, value: TrackedFieldValue): Promise<void>;
  /** Its title, text or state; a change request is merged by `mergeChangeRequest` alone. */
  update(projectId: string, number: number, change: TrackedChange): Promise<void>;
  /** `internal` where its host has such comments (`TrackedDetail.internalNotes`). */
  comment(projectId: string, number: number, body: string, internal: boolean): Promise<void>;
  editComment(projectId: string, id: string, body: string): Promise<void>;
  deleteComment(projectId: string, id: string): Promise<void>;
  /** Counts it as seen as the host has it now; without a number, every one until now. */
  markSeen(projectId: string, number?: number): Promise<void>;
}

/** What the Issues section and `tet-ctl`'s issue verbs do on the project's tracker beyond an issue's
 *  tab (issues.ts's `issueOps`); each throws what the tracker or the account refused (`refusable`). */
export interface IssueOps {
  /** Where the project's issues are read from (`readIssueTracker`). */
  tracker(projectId: string): Promise<IssueTrackerInfo>;
  /** The `issues` of the project's tet.json, where it names one. */
  source(projectId: string): Promise<string | undefined>;
  /** Saves the project's issue source once the tracker reads it, answering what was saved; "" goes
   *  back to the remote's own. */
  setSource(projectId: string, source: string): Promise<string | undefined>;
  /** At least the first `limit` issues the filter leaves, from `after` where given, with where they
   *  are read from and what the tracker said of the list just before. */
  page(
    projectId: string,
    filter: IssueFilter,
    limit: number,
    after?: string,
  ): Promise<ListPage<Issue> & Pick<IssueListResult, "latest" | "tracker">>;
  list(projectId: string, filter: IssueFilter): Promise<Issue[]>;
  /** What the tracker says of the filtered list without sending it. */
  latest(projectId: string, filter: IssueFilter): Promise<TrackedLatest>;
  filterOptions(projectId: string): Promise<{ labels: string[]; people: TrackedOption[] }>;
  /** Those changed since their tab last showed them (`isUnread`), among the section's first list. */
  unread(projectId: string): Promise<Issue[]>;
  /** Answers the new issue's number. */
  create(projectId: string, title: string, description: string, confidential: boolean): Promise<number>;
  delete(projectId: string, number: number): Promise<void>;
  /** Answers the Markdown that shows the file in an issue's text. */
  upload(projectId: string, name: string, bytes: Buffer<ArrayBuffer>): Promise<string>;
  /** The file name of the upload a link of an issue's text leads to; undefined for any other link. */
  uploadName(projectId: string, source: string): Promise<string | undefined>;
  /** Saves that upload as `target`; `onProgress` gets the share read after each chunk. */
  saveUpload(projectId: string, source: string, target: string, onProgress: (fraction: number) => void): Promise<void>;
}

/** What the change requests section and `tet-ctl`'s change request verbs do on the repository's own
 *  remote beyond a change request's tab (change-requests/tracker.ts's `changeRequestOps`); each throws
 *  what the host or the account refused (`refusable`). */
export interface ChangeRequestOps {
  /** What the host calls one; undefined without an account for it. */
  kind(projectId: string): Promise<ChangeRequestKind | undefined>;
  /** As `IssueOps.page`, and whether the account may open one. */
  page(
    projectId: string,
    filter: ChangeRequestFilter,
    limit: number,
    after?: string,
  ): Promise<ListPage<ChangeRequestRow> & Pick<ChangeRequestListResult, "latest" | "canCreate">>;
  list(projectId: string, filter: ChangeRequestFilter): Promise<ChangeRequestRow[]>;
  latest(projectId: string, filter: ChangeRequestFilter): Promise<ChangeRequestsLatest>;
  filterOptions(projectId: string): Promise<{ labels: string[]; people: TrackedOption[] }>;
  /** Those changed, or whose checks failed, since their tab last showed them (`isChangeRequestUnread`). */
  unread(projectId: string): Promise<ChangeRequestRow[]>;
  delete(projectId: string, number: number): Promise<void>;
  approve(projectId: string, number: number): Promise<void>;
  /** By the repository's own method; `whenChecksPass` has the host merge it once they did. */
  merge(projectId: string, number: number, whenChecksPass: boolean): Promise<void>;
}

/** What the Contacts section and a contact's tab do, for `tet-ctl`'s contact verbs
 *  (contact-sessions.ts's `contactOps`); each throws what refused it (`refusable`). */
export interface ContactOps {
  /** Every contact: the unread first, then those with a note not done, each newest message first. */
  list(): Promise<Contact[]>;
  /** undefined for one not kept. */
  get(contactId: number): Promise<Contact | undefined>;
  /** A page of the messages before `before`, oldest first; of the channel alone where one is given. */
  messages(contactId: number, before: MessageCursor | undefined, limit: number, channel?: Channel): Promise<ContactMessages>;
  /** A WhatsApp message's media, or a mail's attachment or a note's file by its `part`, fetched to a file. */
  fetchMedia(contactId: number, messageId: string, part?: string): Promise<FetchedMedia>;
  /** Taken off a project, its session there is no longer linked to it. */
  update(contactId: number, change: ContactChange): Promise<void>;
  /** `fromId` merged into `intoId`, its sessions moving along. */
  merge(fromId: number, intoId: number): Promise<void>;
  /** Answers the id of the contact the address became. */
  detach(contactId: number, addressId: number): Promise<number>;
  /** Answers the contact merged in, where another one had the address. */
  addMailAddress(contactId: number, email: string): Promise<{ merged?: number }>;
  /** Answers the new contact's id. */
  create(contact: NewContact): Promise<number>;
  /** Its messages until `at` count as seen. */
  markSeen(contactId: number, at: number): Promise<void>;
  setDone(contactId: number, messageId: string, done: boolean): Promise<void>;
  /** Answers the note's id. */
  addNote(contactId: number, text: string): Promise<string>;
  status(): { whatsapp: WhatsAppStatus; mail: MailStatus };
}
