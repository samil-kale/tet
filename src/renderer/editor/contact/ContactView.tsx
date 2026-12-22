import { useEffect, useLayoutEffect, useRef } from "react";
import type { ProjectRef } from "../../../shared/types/project";
import { AgentIcon } from "../../ui/agent-icons";
import { useContextMenu } from "../../ui/ContextMenu";
import { IconButton } from "../../ui/IconButton";
import { PencilIcon } from "../../ui/icons";
import { useAgents } from "../../ui/use-agents";
import { useSelectionContextMenu } from "../../ui/use-selection-context-menu";
import { openLinkedSession } from "../editor-tab";
import { useLinkedSessions } from "../tracked/use-linked-sessions";
import { channelRefusals, shownName, withDays } from "./contact-words";
import { askContactEdits, ContactSide } from "./ContactSide";
import { MailCard } from "./MailCard";
import { MessageBox } from "./MessageBox";
import { NoteCard } from "./NoteCard";
import { openMedia, saveMedia, type MediaRef } from "./MessageCard";
import { WhatsAppCard } from "./WhatsAppCard";
import { useMailStatus, useWhatsAppStatus } from "./use-channel-status";
import { useContactMessages } from "./use-contact-messages";
import { contactOf, useContacts, useShownBy } from "./use-contacts";
import { useHasIssueTracker } from "./use-issue-tracker";

/** How close to the top, in px, a scroll reads older messages. */
const OLDER_AT = 80;
/** How close to the end, in px, the timeline counts as following it: a new message keeps it there. */
const FOLLOW_WITHIN = 40;

/**
 * A contact in its tab: a bar with its name, the messages of every channel
 * oldest first, the user's notes among them (`NoteCard`), each day named, and beside them what TET keeps
 * of the contact (`ContactSide`). It opens at the newest message and reads older ones as it is
 * scrolled up. While on screen, the contact counts as read. A message of the contact goes to an agent
 * from its row, as an issue does from its own: once the contact has a session in the project, the row
 * opens that instead. Where the project has an issue tracker, it goes to an agent making an issue of
 * it too. A message's media and a mail's attachment open in the system's own app or are saved where
 * the user picks, from their menu. The messages end in the box the user writes to the contact in
 * (`MessageBox`).
 */
export function ContactView({ at, tabId, contactId, onScreen }: { at: ProjectRef; tabId: string; contactId: number; onScreen: boolean }) {
  const contact = contactOf(useContacts(), contactId);
  const shownBy = useShownBy();
  const { messages, more, loadOlder } = useContactMessages(contactId);
  const session = useLinkedSessions("contact", at.projectId)[contactId];
  const agents = useAgents();
  const hasTracker = useHasIssueTracker(at.projectId, onScreen);
  const mediaMenu = useContextMenu<MediaRef>();
  const selectionMenu = useSelectionContextMenu();
  const whatsapp = useWhatsAppStatus();
  const mail = useMailStatus();
  const scroller = useRef<HTMLDivElement>(null);
  /** Where the timeline was scrolled before the last change: at its end, or this far from it. */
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

  // Never a note's: a message sent before it may still arrive after.
  const newest = messages.filter((message) => message.channel !== "note").at(-1)?.at;
  const unread = contact?.unread === true;
  useEffect(() => {
    if (onScreen && unread && newest !== undefined) {
      window.tet.contacts.markRead(contactId, newest);
    }
  }, [onScreen, unread, newest, contactId]);

  if (!contact) {
    return <div className="placeholder">The contact is not known.</div>;
  }
  const name = shownName(contact, shownBy);
  const refusals = channelRefusals(contact, whatsapp, mail);
  return (
    <>
      <div className="editor-bar contact-bar">
        <div className="toolbar editor-bar-actions">
          {session && (
            <IconButton title="Open Session" onClick={() => void openLinkedSession(session)}>
              <AgentIcon agentId={session.agentId} className="line-icon" />
            </IconButton>
          )}
          <IconButton title="Edit Contact..." onClick={() => void askContactEdits(contact)}>
            <PencilIcon />
          </IconButton>
        </div>
        <span className="editor-bar-title" title={name}>
          {name}
        </span>
      </div>
      {/* An issue's tab's layout (`TrackedView`): one scroller, the side column under the messages in a
          narrow pane. */}
      <div className="tracked-view" ref={scroller} onScroll={onScroll} onContextMenu={selectionMenu.onContextMenu}>
        <div className="tracked-columns">
          <div className="tracked-main">
            {messages.length === 0 && <div className="placeholder">No messages.</div>}
            {withDays(messages).map((item) =>
              "day" in item ? (
                <div key={`day${item.at}`} className="message-day">
                  {item.day}
                </div>
              ) : item.message.channel === "mail" ? (
                <MailCard
                  key={item.message.id}
                  at={at}
                  contactId={contactId}
                  message={item.message}
                  session={session}
                  agents={agents}
                  hasTracker={hasTracker}
                  onMediaMenu={mediaMenu.open}
                />
              ) : item.message.channel === "note" ? (
                <NoteCard
                  key={item.message.id}
                  at={at}
                  tabId={tabId}
                  contactId={contactId}
                  message={item.message}
                  session={session}
                  agents={agents}
                  hasTracker={hasTracker}
                  onMediaMenu={mediaMenu.open}
                />
              ) : (
                <WhatsAppCard
                  key={item.message.id}
                  at={at}
                  contactId={contactId}
                  message={item.message}
                  session={session}
                  agents={agents}
                  hasTracker={hasTracker}
                  onMediaMenu={mediaMenu.open}
                />
              ),
            )}
            <MessageBox tabId={tabId} contact={contact} messages={messages} refusals={refusals} />
          </div>
          <ContactSide contact={contact} session={session} />
        </div>
      </div>
      {/* Beside the view, not in it: its fade mask would reach the menu. */}
      {selectionMenu.menu}
      {mediaMenu.render(({ messageId, part }) => [
        { label: "Open", run: () => void openMedia(contactId, messageId, part) },
        { label: "Download...", run: () => void saveMedia(contactId, messageId, part) },
      ])}
    </>
  );
}
