import { memo, useMemo, useRef, useState } from "react";
import type { Channel, Contact } from "../../../shared/types/contacts";
import type { Project, ProjectRef } from "../../../shared/types/project";
import { askContactName, askMergeContact } from "../../editor/contact/ContactSide";
import { useContacts } from "../../editor/contact/use-contacts";
import { contactGone, openContactTab, openTrackedSession, type OpenEditor } from "../../editor/editor-tab";
import { trackedSessionsOf, useTrackedSessions } from "../../editor/tracked/use-tracked-sessions";
import type { ResolvedRef } from "../../resolved-ref";
import { ActionLink } from "../../ui/ActionLink";
import { SEPARATOR, useContextMenu, type ContextMenuEntry } from "../../ui/ContextMenu";
import { StateFilter } from "../../ui/FilterControl";
import { FilterField } from "../../ui/FilterField";
import { IconButton } from "../../ui/IconButton";
import { AddToProjectIcon, AllContactsIcon, ContactsIcon, MailIcon, MergeIcon, RemoveFromProjectIcon, WhatsAppIcon } from "../../ui/icons";
import { useStoredChoice } from "../../ui/layout-storage";
import { notify } from "../../ui/Notices";
import { Section } from "../../ui/Section";
import { RowSpacer, TWO_LINE_ROW_HEIGHT, useWindowedRows } from "../../ui/use-windowed-rows";
import { ContactAvatar } from "./ContactAvatar";
import { CHANNEL_NAMES, CONTACT_LIST_VIEWS, contactRows, withProject, type ContactListView, type ContactRow } from "./contact-rows";

/** Assigns the contact to the active project or takes it off; a notice when main refuses. Taken off,
 *  its tabs in the project close, as its session there is no longer linked to it. */
async function assign(contact: Contact, projectId: string, assigned: boolean): Promise<void> {
  const result = await window.tet.contacts.update(contact.id, { projects: withProject(contact, projectId, assigned) });
  if (!result.ok) {
    notify("error", result.error);
  } else if (!assigned) {
    contactGone(contact.id, projectId);
  }
}

function ContactRowView({
  row,
  view,
  active,
  online,
  onOpen,
  onMenu,
  onAssign,
  onMerge,
}: {
  row: ContactRow;
  view: ContactListView;
  /** Its tab, or its session, is the focused pane's active tab. */
  active: boolean;
  /** WhatsApp is connected: a profile picture not kept yet can be asked for. */
  online: boolean;
  onOpen: (how: OpenEditor) => void;
  onMenu: (event: React.MouseEvent) => void;
  onAssign: (assigned: boolean) => void;
  onMerge: () => void;
}) {
  const { contact } = row;
  // All Contacts only assigns and merges: a contact opens from the project's own list.
  const opens = view === "contacts";
  return (
    <div
      className={`list-row tracked-row two-line contact-row${active ? " active" : ""}${opens ? "" : " assigns"}`}
      title={row.tooltip}
      onClick={opens ? () => onOpen({}) : undefined}
      onDoubleClick={opens ? () => onOpen({ keep: true }) : undefined}
      onContextMenu={onMenu}
    >
      <span className="list-main">
        <span className="contact-name-line">
          <span className="list-label">{row.name}</span>
          {view === "all" && row.projectNames && <span className="list-extra">{row.projectNames}</span>}
        </span>
        <span className="tracked-detail-line">
          {row.channels.map((channel) =>
            channel === "mail" ? <MailIcon key={channel} className="line-icon" /> : <WhatsAppIcon key={channel} className="line-icon" />,
          )}
          <span className="list-detail">{row.detail}</span>
          {contact.unread && <span className="row-dot" />}
        </span>
      </span>
      {view === "all" && (
        <>
          <IconButton title="Merge Into..." className="contact-merge" isolated onClick={onMerge}>
            <MergeIcon />
          </IconButton>
          <IconButton title={row.inProject ? "Remove from Project" : "Add to Project"} isolated onClick={() => onAssign(!row.inProject)}>
            {row.inProject ? <RemoveFromProjectIcon /> : <AddToProjectIcon />}
          </IconButton>
        </>
      )}
      <ContactAvatar contact={contact} name={row.name} online={online} />
    </div>
  );
}

/**
 * The contacts, of every channel: those assigned to the active project ("Contacts"), which open here as
 * a file does — a click in the preview tab, a double click kept — or every one ("All Contacts"), to
 * assign them and merge one into another, narrowed to a channel where one is picked. A contact can be
 * in several projects; its session is the project's own. While WhatsApp hands over the chats after
 * linking, the bar runs.
 */
export const ContactList = memo(function ContactList({
  resolved,
  shown,
  projects,
  loading,
  whatsappOnline,
  openContact,
  activeTabId,
  onOpenFile,
}: {
  resolved: ResolvedRef;
  shown: boolean;
  projects: readonly Project[];
  /** WhatsApp is handing over the chats. */
  loading: boolean;
  /** WhatsApp is connected: the rows shown ask for the profile pictures not kept yet. */
  whatsappOnline: boolean;
  /** The contact of the focused pane's active tab — its row is marked. */
  openContact: number | null;
  /** The focused pane's active tab: the row of the contact its session is linked to is marked too. */
  activeTabId: string | undefined;
  onOpenFile: (ref: ProjectRef, path: string, how?: OpenEditor) => void;
}) {
  const { projectId } = resolved.ref;
  const contacts = useContacts();
  const [view, setView] = useStoredChoice<ContactListView>("contacts-view", CONTACT_LIST_VIEWS, "contacts");
  const [filter, setFilter] = useState("");
  const [channel, setChannel] = useState<Channel | undefined>(undefined);
  const projectNames = useMemo(() => new Map(projects.map((project) => [project.id, project.name])), [projects]);
  const shownChannel = view === "all" ? channel : undefined;
  const rows = useMemo(
    () => contactRows(contacts, view, projectId, projectNames, filter, shownChannel),
    [contacts, view, projectId, projectNames, filter, shownChannel],
  );
  const sessions = useTrackedSessions("contact", projectId);
  const scroller = useRef<HTMLDivElement>(null);
  const windowing = useWindowedRows(scroller, rows.length, "--two-line-row-height", TWO_LINE_ROW_HEIGHT);
  const menu = useContextMenu<ContactRow>();

  const open = (contact: Contact, how: OpenEditor = {}): void => {
    openContactTab(onOpenFile, resolved.ref, contact.id, how);
  };

  const menuEntries = ({ contact, inProject }: ContactRow): ContextMenuEntry[] => {
    if (view === "all") {
      return [
        inProject
          ? { label: "Remove from Project", run: () => void assign(contact, projectId, false) }
          : { label: "Add to Project", run: () => void assign(contact, projectId, true) },
        { label: "Merge Into...", run: () => void askMergeContact(contact, contacts) },
        SEPARATOR,
        { label: "Rename...", run: () => void askContactName(contact) },
      ];
    }
    const session = trackedSessionsOf("contact", projectId)[contact.id];
    return [
      { label: "Open", run: () => open(contact, { keep: true }) },
      ...(session ? [{ label: "Open Session", run: () => void openTrackedSession(session) }] : []),
      SEPARATOR,
      { label: "Rename...", run: () => void askContactName(contact) },
      { label: "Remove from Project", run: () => void assign(contact, projectId, false) },
    ];
  };

  const other: ContactListView = view === "contacts" ? "all" : "contacts";
  return (
    <div className={`lane-content${shown ? "" : " hidden"}`}>
      <Section
        title={view === "contacts" ? "Contacts" : "All Contacts"}
        count={rows.length}
        busy={loading}
        actions={
          <IconButton title={other === "all" ? "All Contacts" : "Contacts"} onClick={() => setView(other)}>
            {other === "all" ? <AllContactsIcon /> : <ContactsIcon />}
          </IconButton>
        }
      >
        <div className="filter-list">
          <FilterField placeholder="Filter contacts..." value={filter} onChange={setFilter} />
          {view === "all" && (
            <div className="filter-bar">
              <StateFilter title="Channel" states={CHANNEL_NAMES} value={channel} onChange={setChannel} />
            </div>
          )}
          <div className="tree" ref={scroller}>
            {rows.length === 0 && filter === "" && shownChannel === undefined && (
              <div className="contacts-empty">
                {view === "contacts" ? (
                  <>
                    <span>No contacts in this project yet.</span>
                    <ActionLink onClick={() => setView("all")}>Add them from All Contacts</ActionLink>
                  </>
                ) : (
                  <span>{loading ? "Loading your chats..." : "No contacts yet."}</span>
                )}
              </div>
            )}
            <RowSpacer height={windowing.before} />
            {rows.slice(windowing.start, windowing.end).map((row) => (
              <ContactRowView
                key={row.contact.id}
                row={row}
                view={view}
                active={row.contact.id === openContact || (activeTabId !== undefined && sessions[row.contact.id]?.tabId === activeTabId)}
                online={whatsappOnline}
                onOpen={(how) => open(row.contact, how)}
                onMenu={(event) => menu.open(event, row)}
                onAssign={(assigned) => void assign(row.contact, projectId, assigned)}
                onMerge={() => void askMergeContact(row.contact, contacts)}
              />
            ))}
            <RowSpacer height={windowing.after} />
          </div>
        </div>
        {menu.render(menuEntries)}
      </Section>
    </div>
  );
});
