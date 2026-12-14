import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { reaches, type Channel, type ContactMessage } from "../../../shared/types/contacts";
import type { ProjectRef } from "../../../shared/types/project";
import { AgentIcon } from "../../ui/agent-icons";
import { useContextMenu } from "../../ui/ContextMenu";
import { IconButton } from "../../ui/IconButton";
import { PencilIcon } from "../../ui/icons";
import { SwitchTabs, type SwitchTab } from "../../ui/SwitchTabs";
import { useAgents } from "../../ui/use-agents";
import { useSelectionContextMenu } from "../../ui/use-selection-context-menu";
import { openTrackedSession, sendContactToAgent } from "../editor-tab";
import { trackedAgentEntries } from "../tracked/TrackedBar";
import { useTrackedSessions } from "../tracked/use-tracked-sessions";
import { shownName, withDays } from "./contact-words";
import { askContactName, ContactSide } from "./ContactSide";
import { MailCard } from "./MailCard";
import { openMedia, saveMedia, WhatsAppCard, type MediaRef } from "./WhatsAppCard";
import { useContactMessages } from "./use-contact-messages";
import { contactOf, useContacts, useShownBy } from "./use-contacts";

/** How close to the top, in px, a scroll reads older messages. */
const OLDER_AT = 80;
/** How close to the end, in px, the timeline counts as following it: a new message keeps it there. */
const FOLLOW_WITHIN = 40;

/** What the timeline shows: every channel, or one. */
type Shown = "all" | Channel;

/**
 * A contact in its tab: a bar with its name and the channels to show, the messages of every channel
 * oldest first — WhatsApp's as bubbles, mails as cards — each day named, and beside them what TET keeps
 * of the contact (`ContactSide`). It opens at the newest message and reads older ones as it is
 * scrolled up. While on screen, the contact counts as read. A message of the contact goes to an agent
 * from its row, as an issue does from its own: once the contact has a session in the project, the row
 * opens that instead. A message's media and a mail's attachment open in the system's own app or are
 * saved where the user picks, from their menu.
 */
export function ContactView({ at, contactId, onScreen }: { at: ProjectRef; contactId: number; onScreen: boolean }) {
  const contact = contactOf(useContacts(), contactId);
  const shownBy = useShownBy();
  const [shown, setShown] = useState<Shown>("all");
  const { messages, more, loadOlder } = useContactMessages(contactId, shown === "all" ? undefined : shown);
  const session = useTrackedSessions("contact", at.projectId)[contactId];
  const agents = useAgents();
  const agentMenu = useContextMenu<ContactMessage>();
  const mediaMenu = useContextMenu<MediaRef>();
  const selectionMenu = useSelectionContextMenu();
  const scroller = useRef<HTMLDivElement>(null);
  /** Where the timeline was scrolled before the last change: at its end, or this far from it. */
  const fromEnd = useRef<number | null>(null);

  // A switch of channel shows the newest again.
  useEffect(() => {
    fromEnd.current = null;
  }, [shown]);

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
      window.tet.contacts.markRead(contactId, newest);
    }
  }, [onScreen, unread, newest, contactId]);

  if (!contact) {
    return <div className="placeholder">The contact is not known.</div>;
  }
  const name = shownName(contact, shownBy);
  const tabs: SwitchTab<Shown>[] = [
    { id: "all", label: "All" },
    { id: "whatsapp", label: "WhatsApp", ...(!reaches(contact, "whatsapp") && { disabled: "The contact has no WhatsApp number" }) },
    { id: "mail", label: "Email", ...(!reaches(contact, "mail") && { disabled: "The contact has no email address" }) },
  ];
  return (
    <>
      <div className="editor-bar contact-bar">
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
        <div className="contact-channel-tabs">
          <SwitchTabs tabs={tabs} active={shown} onSelect={setShown} />
        </div>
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
                  contactId={contactId}
                  message={item.message}
                  session={session}
                  onSend={agentMenu.open}
                  onMediaMenu={mediaMenu.open}
                />
              ) : (
                <WhatsAppCard
                  key={item.message.id}
                  contactId={contactId}
                  message={item.message}
                  session={session}
                  onSend={agentMenu.open}
                  onMediaMenu={mediaMenu.open}
                />
              ),
            )}
          </div>
          <ContactSide contact={contact} session={session} />
        </div>
      </div>
      {/* Beside the view, not in it: its fade mask would reach the menu. */}
      {selectionMenu.menu}
      {agentMenu.render((message) => {
        const offered = trackedAgentEntries(agents, (agentId) => void sendContactToAgent(at, contactId, message.id, agentId));
        return offered.length > 0 ? offered : [{ label: "No agent installed" }];
      })}
      {mediaMenu.render(({ messageId, part }) => [
        { label: "Open", run: () => void openMedia(contactId, messageId, part) },
        { label: "Download...", run: () => void saveMedia(contactId, messageId, part) },
      ])}
    </>
  );
}
