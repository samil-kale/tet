import { useEffect, useLayoutEffect, useRef } from "react";
import { contactName, type ChatMessage } from "../../../shared/types/chats";
import type { ProjectRef } from "../../../shared/types/project";
import { AgentIcon } from "../../ui/agent-icons";
import { useContextMenu } from "../../ui/ContextMenu";
import { IconButton } from "../../ui/IconButton";
import { PencilIcon } from "../../ui/icons";
import { useAgents } from "../../ui/use-agents";
import { useSelectionContextMenu } from "../../ui/use-selection-context-menu";
import { openTrackedSession, sendChatToAgent } from "../editor-tab";
import { trackedAgentEntries } from "../tracked/TrackedBar";
import { useTrackedSessions } from "../tracked/use-tracked-sessions";
import { ChatBubble } from "./ChatBubble";
import { askContactName, ChatSide } from "./ChatSide";
import { withDays } from "./chat-words";
import { useChatMessages } from "./use-chat-messages";
import { contactOf, useContacts } from "./use-contacts";

/** How close to the top, in px, a scroll reads older messages. */
const OLDER_AT = 80;
/** How close to the end, in px, the chat counts as following it: a new message keeps it there. */
const FOLLOW_WITHIN = 40;

/**
 * A contact's chat in its tab, as WhatsApp keeps it on the phone: a bar with its name, the messages
 * oldest first, each day named, and beside them what TET keeps of the contact (`ChatSide`). It opens
 * at the newest message and reads older ones as it is scrolled up. While on screen, the chat counts
 * as read. A message of the contact goes to an agent from its bubble, as an issue does from its row:
 * once the contact has a session in the project, the bubble opens that instead.
 */
export function ChatView({ at, contactId, onScreen }: { at: ProjectRef; contactId: number; onScreen: boolean }) {
  const contact = contactOf(useContacts(), contactId);
  const { messages, more, loadOlder } = useChatMessages(contactId);
  const session = useTrackedSessions("chat", at.projectId)[contactId];
  const agents = useAgents();
  const agentMenu = useContextMenu<ChatMessage>();
  const selectionMenu = useSelectionContextMenu();
  const scroller = useRef<HTMLDivElement>(null);
  /** Where the chat was scrolled before the last change: at its end, or this far from it. */
  const fromEnd = useRef<number | null>(null);

  // At the end when it was there (a new message, the first read), else where it was from the end, so
  // older messages read in front leave the shown ones in place.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) {
      return;
    }
    const offset = fromEnd.current;
    element.scrollTop =
      offset === null || offset <= FOLLOW_WITHIN ? element.scrollHeight : element.scrollHeight - element.clientHeight - offset;
  }, [messages]);

  const onScroll = (): void => {
    const element = scroller.current;
    if (!element) {
      return;
    }
    fromEnd.current = element.scrollHeight - element.clientHeight - element.scrollTop;
    if (more && element.scrollTop < OLDER_AT) {
      loadOlder();
    }
  };

  const newest = messages.at(-1)?.at;
  const unread = contact?.unread === true;
  useEffect(() => {
    if (onScreen && unread && newest !== undefined) {
      window.tet.whatsapp.markRead(contactId, newest);
    }
  }, [onScreen, unread, newest, contactId]);

  if (!contact) {
    return <div className="placeholder">The contact is not known.</div>;
  }
  const name = contactName(contact);
  return (
    <>
      <div className="editor-bar chat-bar">
        <div className="toolbar editor-bar-actions">
          {session && (
            <IconButton title="Open Session" onClick={() => void openTrackedSession(session)}>
              <AgentIcon agentId={session.agentId} className="line-icon" />
            </IconButton>
          )}
          <IconButton title="Rename Contact..." onClick={() => void askContactName(contact)}>
            <PencilIcon />
          </IconButton>
        </div>
        <span className="editor-bar-title" title={name}>
          {name}
        </span>
      </div>
      <div className="chat-view">
        <div className="chat-messages" ref={scroller} onScroll={onScroll} onContextMenu={selectionMenu.onContextMenu}>
          {messages.length === 0 && <div className="placeholder">No messages.</div>}
          {withDays(messages).map((item) =>
            "day" in item ? (
              <div key={`day${item.at}`} className="chat-day">
                {item.day}
              </div>
            ) : (
              <ChatBubble key={item.message.id} contactId={contactId} message={item.message} session={session} onSend={agentMenu.open} />
            ),
          )}
        </div>
        <div className="chat-side">
          <ChatSide contact={contact} session={session} />
        </div>
      </div>
      {/* Beside the view, not in it: its fade mask would reach the menu. */}
      {selectionMenu.menu}
      {agentMenu.render((message) => {
        const offered = trackedAgentEntries(agents, (agentId) => void sendChatToAgent(at, contactId, message.id, agentId));
        return offered.length > 0 ? offered : [{ label: "No agent installed" }];
      })}
    </>
  );
}
