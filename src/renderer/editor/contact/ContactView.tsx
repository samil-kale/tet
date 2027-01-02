import { useEffect, useLayoutEffect, useRef } from "react";
import type { AgentInfo } from "../../../shared/types/agents";
import type { Contact } from "../../../shared/types/contacts";
import type { ProjectRef } from "../../../shared/types/project";
import { grouped, useContextMenu, type ContextMenuAction, type ContextMenuEntry } from "../../ui/ContextMenu";
import { IconButton } from "../../ui/IconButton";
import { BarCloseIcon, ContactsIcon, MergeIcon, PencilIcon, UserMinusIcon, UserPlusIcon } from "../../ui/icons";
import { useAgents } from "../../ui/use-agents";
import { useSelectionContextMenu } from "../../ui/use-selection-context-menu";
import { sendContactToAgent } from "../editor-tab";
import { PlainBar } from "../PlainBar";
import { trackedSessionEntry, useSessionButton } from "../tracked/TrackedBar";
import { linkedSessionsOf, useLinkedSessions } from "../tracked/use-linked-sessions";
import { agentRefusal, channelRefusals, shownName, withDays } from "./contact-words";
import { askContactEdits, askMergeContact, assignContact, ContactSide } from "./ContactSide";
import { MailCard } from "./MailCard";
import { MessageBox } from "./MessageBox";
import { NoteCard } from "./NoteCard";
import { openMedia, saveMedia, type MediaRef } from "./MessageCard";
import { WhatsAppCard } from "./WhatsAppCard";
import { useMailStatus, useWhatsAppStatus } from "./use-channel-status";
import { useContactMessages } from "./use-contact-messages";
import { contactLabel, contactOf, currentContacts, useContacts, useShownBy } from "./use-contacts";

/** Putting the contact into the project or taking it off, for its menu and its bar. */
function assignAction(contact: Contact, projectId: string): { label: string; assigned: boolean; run: () => void } {
  const assigned = contact.projects.includes(projectId);
  return {
    label: assigned ? "Remove from Project" : "Add to Project",
    assigned,
    run: () => void assignContact(contact, projectId, !assigned),
  };
}

/** Turning what `Contact.unread` says; off where the newest message is the user's own, or there is none. */
function readAction({ id, last, unread }: Contact): ContextMenuAction {
  if (unread && last) {
    return { label: "Mark as Read", run: () => window.tet.contacts.markSeen(id, last.at) };
  }
  return last && !last.fromMe
    ? { label: "Mark as Unread", run: () => window.tet.contacts.markUnread(id) }
    : { label: "Mark as Unread", title: last ? "The last message is your own" : "No messages yet" };
}

/** What the menu of a contact's row and of its tab's row offers, in the order of its tab's bar, which
 *  has no `readAction`. */
export function contactMenu(at: ProjectRef, contact: Contact, agents: readonly AgentInfo[]): ContextMenuEntry[] {
  const session = trackedSessionEntry(
    linkedSessionsOf("contact", at.projectId)[contact.id],
    agents,
    (agentId) => void sendContactToAgent(at, contact.id, undefined, agentId),
    agentRefusal(contact, at.projectId),
  );
  const { label, run } = assignAction(contact, at.projectId);
  return grouped(
    [{ label: "Edit...", run: () => void askContactEdits(contact) }],
    [session],
    [{ label: "Merge Into...", run: () => void askMergeContact(contact, currentContacts()) }],
    [readAction(contact), { label, run }],
  );
}

/** How close to the top, in px, a scroll reads older messages. */
const OLDER_AT = 80;
/** How close to the end, in px, the timeline counts as following it: a new message keeps it there. */
const FOLLOW_WITHIN = 40;

/**
 * A contact in its tab: a bar with its name, sending the contact to an agent or opening its session as
 * an issue's does (`useSessionButton`); the messages of every channel oldest first, the user's notes
 * among them (`NoteCard`), each day named; beside them what TET keeps of the contact (`ContactSide`);
 * at the end the box the user writes in (`MessageBox`). It opens at the newest message and reads older
 * ones as it is scrolled up. Shown, or its messages changing on screen, the contact counts as read. A
 * message goes to an agent from its row, or into the contact's session once it has one in the project; a contact not in the
 * project is sent to no agent until it is added (`agentRefusal`). A message's media and a mail's attachment
 * open in the system's own app or are saved where the user picks, from their menu.
 */
export function ContactView({
  at,
  tabId,
  contactId,
  onScreen,
  onClose,
}: {
  at: ProjectRef;
  tabId: string;
  contactId: number;
  onScreen: boolean;
  onClose: () => void;
}) {
  const contact = contactOf(useContacts(), contactId);
  const shownBy = useShownBy();
  const { messages, more, loadOlder } = useContactMessages(contactId);
  const session = useLinkedSessions("contact", at.projectId)[contactId];
  const agents = useAgents();
  const sendRefusal = contact && agentRefusal(contact, at.projectId);
  const sessionButton = useSessionButton(
    session,
    agents,
    (agentId) => void sendContactToAgent(at, contactId, undefined, agentId),
    sendRefusal,
  );
  const mediaMenu = useContextMenu<MediaRef>();
  const selectionMenu = useSelectionContextMenu();
  const whatsapp = useWhatsAppStatus();
  const mail = useMailStatus();
  const scroller = useRef<HTMLDivElement>(null);
  /** Where the timeline was last scrolled to: how far from its end, and the first message in view with
   *  its top there. */
  const scrolledTo = useRef<{ fromEnd: number; card: Element | undefined; top: number } | null>(null);
  /** The messages the timeline was last scrolled for. */
  const scrolledFor = useRef<typeof messages | null>(null);
  const known = contact !== undefined;

  // At the end when it was there (a new message, the first read), else the first message in view stays
  // in place, whatever comes before or after it; where that one is gone, the distance from the end.
  // Once for each change, and only with a layout to scroll: messages read before the contact is known,
  // or while its project is not shown (`.pane-hidden`), wait for `known` or `onScreen`.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element || element.clientHeight === 0 || scrolledFor.current === messages) {
      return;
    }
    scrolledFor.current = messages;
    const last = scrolledTo.current;
    if (last === null || last.fromEnd <= FOLLOW_WITHIN) {
      element.scrollTop = element.scrollHeight;
    } else if (last.card?.isConnected) {
      element.scrollTop += last.card.getBoundingClientRect().top - last.top;
    } else {
      element.scrollTop = element.scrollHeight - element.clientHeight - last.fromEnd;
    }
  }, [messages, known, onScreen]);

  const onScroll = (): void => {
    const element = scroller.current;
    // A scroll still tells of itself once its project is hidden, where there is nothing to measure.
    if (!element || element.clientHeight === 0) {
      return;
    }
    const { top } = element.getBoundingClientRect();
    const card = [...element.querySelectorAll(".message-card")].find((each) => each.getBoundingClientRect().bottom > top);
    scrolledTo.current = {
      fromEnd: element.scrollHeight - element.clientHeight - element.scrollTop,
      card,
      top: card?.getBoundingClientRect().top ?? 0,
    };
    if (more && element.scrollTop < OLDER_AT) {
      loadOlder();
    }
  };

  // Not on `Contact.unread` changing: a contact marked unread while on screen stays so.
  useEffect(() => {
    // Never a note's: a message sent before it may still arrive after.
    const newest = messages.filter((message) => message.channel !== "note").at(-1)?.at;
    if (onScreen && newest !== undefined) {
      window.tet.contacts.markSeen(contactId, newest);
    }
  }, [onScreen, messages, contactId]);

  if (!contact) {
    return (
      <>
        <PlainBar icon={<ContactsIcon className="line-icon" />} title={contactLabel(contactId)} onClose={onClose} />
        <div className="placeholder">The contact is not known.</div>
      </>
    );
  }
  const name = shownName(contact, shownBy);
  const refusals = channelRefusals(contact, whatsapp, mail);
  const assign = assignAction(contact, at.projectId);
  const card = { at, contactId, session, agents, sendRefusal, onMediaMenu: mediaMenu.open };
  return (
    <>
      <div className="editor-bar contact-bar" draggable>
        <span className="tab-icon-box">
          <ContactsIcon className="line-icon" />
        </span>
        <span className="editor-bar-title" title={name}>
          {name}
        </span>
        <div className="toolbar editor-bar-actions">
          <IconButton title="Edit Contact..." onClick={() => void askContactEdits(contact)}>
            <PencilIcon />
          </IconButton>
          {sessionButton.button}
          <IconButton title="Merge Into..." onClick={() => void askMergeContact(contact, currentContacts())}>
            <MergeIcon />
          </IconButton>
          <IconButton title={assign.label} onClick={assign.run}>
            {assign.assigned ? <UserMinusIcon /> : <UserPlusIcon />}
          </IconButton>
          <IconButton title="Close" onClick={onClose}>
            <BarCloseIcon />
          </IconButton>
        </div>
      </div>
      {sessionButton.menu}
      {/* As `TrackedView`: one scroller, the side column under the messages in a narrow pane. */}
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
                <MailCard key={item.message.id} message={item.message} {...card} />
              ) : item.message.channel === "note" ? (
                <NoteCard key={item.message.id} message={item.message} tabId={tabId} {...card} />
              ) : (
                <WhatsAppCard key={item.message.id} message={item.message} {...card} />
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
