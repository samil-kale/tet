import type { AgentInfo } from "../../../shared/types/agents";
import type { ContactMessage } from "../../../shared/types/contacts";
import type { ProjectRef } from "../../../shared/types/project";
import type { LinkedSession } from "../../../shared/types/terminals";
import { IconButton } from "../../ui/IconButton";
import { ChannelIcon, DoneIcon, DownloadIcon, IssuesIcon, ReplyIcon, SendIcon } from "../../ui/icons";
import { MenuButton } from "../../ui/MenuButton";
import { notify } from "../../ui/Notices";
import { createContactIssue, sendContactToAgent, sendContactToSession } from "../editor-tab";
import { agentMenuEntries } from "../tracked/TrackedBar";
import { timeOf } from "./contact-words";

/** Opens a message's media, or a mail's attachment by its `part`, with the system's own app; a notice
 *  when it cannot. */
export async function openMedia(contactId: number, messageId: string, part?: string): Promise<void> {
  const result = await window.tet.contacts.openMedia(contactId, messageId, part);
  if (!result.ok) {
    notify("error", `Could not open the ${part === undefined ? "media" : "attachment"}: ${result.error}`);
  }
}

/** Saves a copy of a message's media, or of a mail's attachment by its `part`, where the user picks; a
 *  notice of the file saved, or of what refused it. */
export async function saveMedia(contactId: number, messageId: string, part?: string): Promise<void> {
  const result = await window.tet.contacts.saveMedia(contactId, messageId, part);
  if (!result.ok) {
    notify("error", `Could not save the ${part === undefined ? "media" : "attachment"}: ${result.error}`);
  } else if (result.saved !== undefined) {
    notify("info", `Saved ${result.saved}`);
  }
}

/** Marks a message done, or no longer; a notice when main refuses. */
async function setDone(contactId: number, messageId: string, done: boolean): Promise<void> {
  const result = await window.tet.contacts.setDone(contactId, messageId, done);
  if (!result.ok) {
    notify("error", result.error);
  }
}

/** A message's media, or a mail's attachment by its `part`, as its menu is opened on (`ContactView`). */
export interface MediaRef {
  messageId: string;
  part?: string;
}

/** A message's media or a mail's attachment not shown itself: its words, a press opening or fetching
 *  it, a right click its menu; neither where it can be fetched no more. */
export function MediaButton({
  title,
  words,
  disabled,
  onClick,
  onContextMenu,
}: {
  title: string;
  words: string;
  disabled?: boolean;
  onClick?: () => void;
  onContextMenu?: (event: React.MouseEvent) => void;
}) {
  return (
    <button
      type="button"
      className="message-media-button"
      title={title}
      disabled={disabled}
      onClick={onClick}
      onContextMenu={onContextMenu}
    >
      <DownloadIcon className="line-icon" />
      <span className="message-media-words">{words}</span>
    </button>
  );
}

/**
 * A message's card, drawn as an issue's comment is (`.tracked-card`): headed by its channel and time,
 * the contact's on the left, the user's own on the right. A message of the contact offers in its head
 * to go to an agent of `agents`, picked from a list below the button, as an issue's bar offers it
 * (`TrackedBar`), or by the same button into the contact's session where it has one, and, where the
 * project has an issue tracker (`hasTracker`), to an agent making an issue of it, picked alike; before
 * them, with `onReply`, to be answered. Every message but a deleted one, the user's own too, is marked
 * done there.
 */
export function MessageCard({
  at,
  contactId,
  message,
  session,
  agents,
  hasTracker,
  onReply,
  children,
}: {
  at: ProjectRef;
  contactId: number;
  message: ContactMessage;
  session: LinkedSession | undefined;
  agents: readonly AgentInfo[];
  hasTracker: boolean;
  onReply?: () => void;
  children: React.ReactNode;
}) {
  const own = message.fromMe;
  const deleted = message.channel === "whatsapp" && message.deleted;
  const edited = message.channel === "whatsapp" && message.edited;
  return (
    <div className={`message-card${own ? " own" : ""}`}>
      <div className="tracked-card-header">
        <span className="tracked-card-title message-card-when">
          <ChannelIcon channel={message.channel} className="line-icon" />
          {edited && "Edited · "}
          {timeOf(message.at)}
        </span>
        {!own && !deleted && (
          <>
            {onReply && (
              <IconButton title="Reply" onClick={onReply}>
                <ReplyIcon />
              </IconButton>
            )}
            {session ? (
              <IconButton title="Send to Session" onClick={() => void sendContactToSession(session, contactId, message.id)}>
                <SendIcon />
              </IconButton>
            ) : (
              <MenuButton
                className="icon-button"
                title="Send to Agent"
                entries={agentMenuEntries(agents, (agentId) => void sendContactToAgent(at, contactId, message.id, agentId))}
                menuClassName="new-tab-menu"
              >
                <SendIcon />
              </MenuButton>
            )}
            {hasTracker && (
              <MenuButton
                className="icon-button"
                title="Create Issue with Agent"
                entries={agentMenuEntries(agents, (agentId) => void createContactIssue(at, contactId, message.id, agentId))}
                menuClassName="new-tab-menu"
              >
                <IssuesIcon />
              </MenuButton>
            )}
          </>
        )}
        {!deleted && (
          <IconButton
            title={message.done ? "Mark as Not Done" : "Mark as Done"}
            active={message.done}
            className="message-done"
            onClick={() => void setDone(contactId, message.id, !message.done)}
          >
            <DoneIcon />
          </IconButton>
        )}
      </div>
      <div className="message-card-body">{children}</div>
    </div>
  );
}
