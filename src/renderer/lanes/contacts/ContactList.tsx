import { memo, useMemo, useRef, useState } from "react";
import type { Channel, Contact, NewContact, NewContactField } from "../../../shared/types/contacts";
import type { Project, ProjectRef } from "../../../shared/types/project";
import { askContactEdits, askMergeContact } from "../../editor/contact/ContactSide";
import { setShownBy, useContacts, useListedContacts, useShownBy } from "../../editor/contact/use-contacts";
import { useTrackedRows } from "../../editor/tracked/use-tracked-rows";
import { contactGone, openContactTab, openLinkedSession, type OpenEditor } from "../../editor/editor-tab";
import { linkedSessionsOf, useLinkedSessions } from "../../editor/tracked/use-linked-sessions";
import type { ResolvedRef } from "../../resolved-ref";
import { ActionLink } from "../../ui/ActionLink";
import { SEPARATOR, useContextMenu, type ContextMenuEntry } from "../../ui/ContextMenu";
import { filled, prompt, type PromptFields } from "../../ui/Dialog";
import { TextField } from "../../ui/Field";
import { StateFilter } from "../../ui/FilterControl";
import { FilterField } from "../../ui/FilterField";
import { IconButton } from "../../ui/IconButton";
import {
  AddToProjectIcon,
  AllContactsIcon,
  ChannelIcon,
  CompanyIcon,
  MergeIcon,
  PlusIcon,
  ProjectsIcon,
  RemoveFromProjectIcon,
  UserIcon,
} from "../../ui/icons";
import { useStoredChoice } from "../../ui/layout-storage";
import { notify } from "../../ui/Notices";
import { Section } from "../../ui/Section";
import { RowSpacer, TWO_LINE_ROW_HEIGHT, useWindowedRows } from "../../ui/use-windowed-rows";
import { ContactAvatar, LargePicture, type PictureHover } from "./ContactAvatar";
import {
  CHANNEL_NAMES,
  CONTACT_LIST_VIEWS,
  contactIdOf,
  contactRows,
  withProject,
  type ContactListView,
  type ContactRow,
} from "./contact-rows";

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
  onPictureHover,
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
  onPictureHover: (hover: PictureHover | undefined) => void;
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
          {row.channels.map((channel) => (
            <ChannelIcon key={channel} channel={channel} className="line-icon" />
          ))}
          <span className="list-detail">{row.detail}</span>
          {contact.openNotes !== undefined && <span className="row-dot open-note" />}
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
      <ContactAvatar contact={contact} name={row.name} online={online} onHover={onPictureHover} />
    </div>
  );
}

/**
 * The contacts, of every channel: those assigned to the active project ("Contacts"), which open here as
 * a file does — a click in the preview tab, a double click kept — or every one ("All Contacts"), to
 * assign them and merge one into another, narrowed to a channel where one is picked. A contact can be
 * in several projects; its session is the project's own. A row shows a dot of its own colour while a note
 * of the contact is not marked done, beside the unread one. While WhatsApp hands over the chats after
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
  const listed = useListedContacts();
  const [view, setView] = useStoredChoice<ContactListView>("contacts-view", CONTACT_LIST_VIEWS, "contacts");
  const [filter, setFilter] = useState("");
  const [channel, setChannel] = useState<Channel | undefined>(undefined);
  const projectNames = useMemo(() => new Map(projects.map((project) => [project.id, project.name])), [projects]);
  const shownChannel = view === "all" ? channel : undefined;
  const shownBy = useShownBy();
  const rows = useMemo(
    () => contactRows(contacts, view, projectId, projectNames, filter, shownChannel, shownBy),
    [contacts, view, projectId, projectNames, filter, shownChannel, shownBy],
  );
  // Unfolding and folding away as an issue's: a new sender, a contact added to the project or taken off.
  const shownRows = useTrackedRows(listed === undefined ? undefined : rows, { view, projectId, filter, shownChannel }, contactIdOf);
  const sessions = useLinkedSessions("contact", projectId);
  const scroller = useRef<HTMLDivElement>(null);
  // Not while a row unfolds or folds away: it is then no fixed height.
  const windowing = useWindowedRows(
    scroller,
    shownRows.length,
    "--two-line-row-height",
    TWO_LINE_ROW_HEIGHT,
    !shownRows.some((row) => row.entering || row.leaving),
  );
  const menu = useContextMenu<ContactRow>();
  // Drawn outside the rows' scroller, whose fade would cut it off, as the menu is.
  const [pictureHover, setPictureHover] = useState<PictureHover>();

  const open = (contact: Contact, how: OpenEditor = {}): void => {
    openContactTab(onOpenFile, resolved.ref, contact.id, how);
  };

  /** The question creating a contact who has not written yet: in the project's list it joins the
   *  project and opens, in All Contacts it joins none. */
  const askNewContact = async (): Promise<void> => {
    const inProject = view === "contacts";
    let created: number | undefined;
    // The field main blamed, for the refusal to stand under it; the name's where none is.
    let refusedAt: NewContactField | undefined;
    const blamed = (field: NewContactField | undefined, fields: PromptFields<NewContact>) =>
      field === refusedAt ? { ref: fields.field, error: fields.error } : {};
    await prompt<NewContact>({
      title: "New Contact",
      detail: `TET reads the mails from and to the address and the WhatsApp chat of the number, and shows them in the contact's tab.${inProject ? " The contact joins this project." : ""}`,
      confirmLabel: "Create",
      value: { name: "", email: "", phone: "", projects: inProject ? [projectId] : [] },
      ready: (value) => filled(value.email) || filled(value.phone),
      render: (fields) => {
        const { value, onChange, busy } = fields;
        return (
          <>
            <TextField
              label="Name"
              value={value.name}
              onChange={(name) => onChange((typed) => ({ ...typed, name }))}
              disabled={busy}
              {...blamed(undefined, fields)}
            />
            <TextField
              label="Email address"
              value={value.email}
              onChange={(email) => onChange((typed) => ({ ...typed, email }))}
              disabled={busy}
              {...blamed("email", fields)}
            />
            <TextField
              label="WhatsApp number"
              placeholder="+ country code and number"
              value={value.phone}
              onChange={(phone) => onChange((typed) => ({ ...typed, phone }))}
              disabled={busy}
              {...blamed("phone", fields)}
            />
          </>
        );
      },
      submit: async (typed) => {
        const result = await window.tet.contacts.create(typed);
        if (result.ok) {
          created = result.contactId;
          return undefined;
        }
        refusedAt = result.field;
        return result.error;
      },
    });
    if (created !== undefined && inProject) {
      openContactTab(onOpenFile, resolved.ref, created, { keep: true });
    }
  };

  const menuEntries = ({ contact, inProject }: ContactRow): ContextMenuEntry[] => {
    if (view === "all") {
      return [
        inProject
          ? { label: "Remove from Project", run: () => void assign(contact, projectId, false) }
          : { label: "Add to Project", run: () => void assign(contact, projectId, true) },
        { label: "Merge Into...", run: () => void askMergeContact(contact, contacts) },
        SEPARATOR,
        { label: "Edit...", run: () => void askContactEdits(contact) },
      ];
    }
    const session = linkedSessionsOf("contact", projectId)[contact.id];
    return [
      { label: "Open", run: () => open(contact, { keep: true }) },
      ...(session ? [{ label: "Open Session", run: () => void openLinkedSession(session) }] : []),
      SEPARATOR,
      { label: "Edit...", run: () => void askContactEdits(contact) },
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
          <>
            <IconButton
              title={shownBy === "name" ? "Show Companies" : "Show Names"}
              onClick={() => setShownBy(shownBy === "name" ? "company" : "name")}
            >
              {shownBy === "name" ? <CompanyIcon /> : <UserIcon />}
            </IconButton>
            <IconButton title={other === "all" ? "All Contacts" : "Contacts"} onClick={() => setView(other)}>
              {other === "all" ? <AllContactsIcon /> : <ProjectsIcon />}
            </IconButton>
            <IconButton title="New Contact..." onClick={() => void askNewContact()}>
              <PlusIcon />
            </IconButton>
          </>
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
              <div className="placeholder">
                {view === "contacts" ? (
                  <>
                    <div>No contacts in this project yet.</div>
                    <ActionLink onClick={() => setView("all")}>Add them from All Contacts</ActionLink>
                  </>
                ) : (
                  <div>{loading ? "Loading your chats..." : "No contacts yet."}</div>
                )}
              </div>
            )}
            <RowSpacer height={windowing.before} />
            {shownRows.slice(windowing.start, windowing.end).map(({ item: row, entering, leaving }) => (
              <div key={row.contact.id} className={`tracked-item${entering ? " entering" : ""}${leaving ? " leaving" : ""}`}>
                <ContactRowView
                  row={row}
                  view={view}
                  active={row.contact.id === openContact || (activeTabId !== undefined && sessions[row.contact.id]?.tabId === activeTabId)}
                  online={whatsappOnline}
                  onOpen={(how) => open(row.contact, how)}
                  onMenu={(event) => menu.open(event, row)}
                  onAssign={(assigned) => void assign(row.contact, projectId, assigned)}
                  onMerge={() => void askMergeContact(row.contact, contacts)}
                  onPictureHover={setPictureHover}
                />
              </div>
            ))}
            <RowSpacer height={windowing.after} />
          </div>
        </div>
        {menu.render(menuEntries)}
        {shown && pictureHover && <LargePicture hover={pictureHover} />}
      </Section>
    </div>
  );
});
