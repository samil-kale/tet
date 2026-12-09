import { memo, useMemo, useRef, useState } from "react";
import type { ChatContact } from "../../../shared/types/chats";
import type { Project, ProjectRef } from "../../../shared/types/project";
import { initialsOf } from "../../editor/chat/chat-words";
import { askContactName } from "../../editor/chat/ChatSide";
import { useContacts } from "../../editor/chat/use-contacts";
import { chatGone, openChatTab, openTrackedSession, type OpenEditor } from "../../editor/editor-tab";
import { trackedSessionsOf, useTrackedSessions } from "../../editor/tracked/use-tracked-sessions";
import type { ResolvedRef } from "../../resolved-ref";
import { ActionLink } from "../../ui/ActionLink";
import { SEPARATOR, useContextMenu, type ContextMenuEntry } from "../../ui/ContextMenu";
import { FilterField } from "../../ui/FilterField";
import { IconButton } from "../../ui/IconButton";
import { AddToProjectIcon, ChatsIcon, ContactsIcon, RemoveFromProjectIcon } from "../../ui/icons";
import { useStoredChoice } from "../../ui/layout-storage";
import { notify } from "../../ui/Notices";
import { Section } from "../../ui/Section";
import { RowSpacer, TWO_LINE_ROW_HEIGHT, useWindowedRows } from "../../ui/use-windowed-rows";
import { CONTACT_VIEWS, contactRows, withProject, type ContactRow, type ContactView } from "./contact-rows";

/** Assigns the contact to the active project or takes it off; a notice when main refuses. Taken off,
 *  its chat's tabs in the project close, as its session there is no longer linked to it. */
async function assign(contact: ChatContact, projectId: string, assigned: boolean): Promise<void> {
  const result = await window.tet.whatsapp.updateContact(contact.id, { projects: withProject(contact, projectId, assigned) });
  if (!result.ok) {
    notify("error", result.error);
  } else if (!assigned) {
    chatGone(projectId, contact.id);
  }
}

function ContactRowView({
  row,
  view,
  active,
  onOpen,
  onMenu,
  onAssign,
}: {
  row: ContactRow;
  view: ContactView;
  /** Its chat, or its session, is the focused pane's active tab. */
  active: boolean;
  onOpen: (how: OpenEditor) => void;
  onMenu: (event: React.MouseEvent) => void;
  onAssign: (assigned: boolean) => void;
}) {
  const { contact } = row;
  // All Contacts only assigns: a chat opens from the project's own list.
  const opens = view === "contacts";
  return (
    <div
      className={`list-row tracked-row two-line contact-row${active ? " active" : ""}${opens ? "" : " assigns"}`}
      title={row.tooltip}
      onClick={opens ? () => onOpen({}) : undefined}
      onDoubleClick={opens ? () => onOpen({ keep: true }) : undefined}
      onContextMenu={onMenu}
    >
      <span className="contact-initials">{initialsOf(row.name)}</span>
      <span className="list-main">
        <span className="contact-name-line">
          <span className="list-label">{row.name}</span>
          {view === "all" && row.projectNames && <span className="list-extra">{row.projectNames}</span>}
        </span>
        <span className="tracked-detail-line">
          <span className="list-detail">{row.detail}</span>
          {contact.unread && <span className="row-dot" />}
        </span>
      </span>
      {view === "all" && (
        <IconButton title={row.inProject ? "Remove from Project" : "Add to Project"} isolated onClick={() => onAssign(!row.inProject)}>
          {row.inProject ? <RemoveFromProjectIcon /> : <AddToProjectIcon />}
        </IconButton>
      )}
    </div>
  );
}

/**
 * The WhatsApp contacts: those assigned to the active project ("Contacts"), whose chats open here as
 * a file does — a click in the preview tab, a double click kept — or every one ("All Contacts"),
 * only to assign them. A contact can be in several projects; its session is the project's own. While
 * WhatsApp hands over the chats after linking, the bar runs.
 */
export const ContactList = memo(function ContactList({
  resolved,
  shown,
  projects,
  loading,
  openChat,
  activeTabId,
  onOpenFile,
}: {
  resolved: ResolvedRef;
  shown: boolean;
  projects: readonly Project[];
  /** WhatsApp is handing over the chats. */
  loading: boolean;
  /** The contact of the focused pane's active tab — its row is marked. */
  openChat: number | null;
  /** The focused pane's active tab: the row of the contact its session is linked to is marked too. */
  activeTabId: string | undefined;
  onOpenFile: (ref: ProjectRef, path: string, how?: OpenEditor) => void;
}) {
  const { projectId } = resolved.ref;
  const contacts = useContacts();
  const [view, setView] = useStoredChoice<ContactView>("chats-view", CONTACT_VIEWS, "contacts");
  const [filter, setFilter] = useState("");
  const projectNames = useMemo(() => new Map(projects.map((project) => [project.id, project.name])), [projects]);
  const rows = useMemo(
    () => contactRows(contacts, view, projectId, projectNames, filter),
    [contacts, view, projectId, projectNames, filter],
  );
  const sessions = useTrackedSessions("chat", projectId);
  const scroller = useRef<HTMLDivElement>(null);
  const windowing = useWindowedRows(scroller, rows.length, "--two-line-row-height", TWO_LINE_ROW_HEIGHT);
  const menu = useContextMenu<ContactRow>();

  const open = (contact: ChatContact, how: OpenEditor = {}): void => {
    openChatTab(onOpenFile, resolved.ref, contact.id, how);
  };

  const menuEntries = ({ contact, inProject }: ContactRow): ContextMenuEntry[] => {
    if (view === "all") {
      return [
        inProject
          ? { label: "Remove from Project", run: () => void assign(contact, projectId, false) }
          : { label: "Add to Project", run: () => void assign(contact, projectId, true) },
        SEPARATOR,
        { label: "Rename...", run: () => void askContactName(contact) },
      ];
    }
    const session = trackedSessionsOf("chat", projectId)[contact.id];
    return [
      { label: "Open", run: () => open(contact, { keep: true }) },
      ...(session ? [{ label: "Open Session", run: () => void openTrackedSession(session) }] : []),
      SEPARATOR,
      { label: "Rename...", run: () => void askContactName(contact) },
      { label: "Remove from Project", run: () => void assign(contact, projectId, false) },
    ];
  };

  const other: ContactView = view === "contacts" ? "all" : "contacts";
  return (
    <div className={`lane-content${shown ? "" : " hidden"}`}>
      <Section
        title={view === "contacts" ? "Contacts" : "All Contacts"}
        count={rows.length}
        busy={loading}
        actions={
          <IconButton title={other === "all" ? "All Contacts" : "Contacts"} onClick={() => setView(other)}>
            {other === "all" ? <ContactsIcon /> : <ChatsIcon />}
          </IconButton>
        }
      >
        <div className="filter-list">
          <FilterField placeholder="Filter contacts..." value={filter} onChange={setFilter} />
          <div className="tree" ref={scroller}>
            {rows.length === 0 && filter === "" && (
              <div className="chats-empty">
                {view === "contacts" ? (
                  <>
                    <span>No contacts in this project yet.</span>
                    <ActionLink onClick={() => setView("all")}>Add them from All Contacts</ActionLink>
                  </>
                ) : (
                  <span>{loading ? "Loading your chats..." : "No chats yet."}</span>
                )}
              </div>
            )}
            <RowSpacer height={windowing.before} />
            {rows.slice(windowing.start, windowing.end).map((row) => (
              <ContactRowView
                key={row.contact.id}
                row={row}
                view={view}
                active={row.contact.id === openChat || (activeTabId !== undefined && sessions[row.contact.id]?.tabId === activeTabId)}
                onOpen={(how) => open(row.contact, how)}
                onMenu={(event) => menu.open(event, row)}
                onAssign={(assigned) => void assign(row.contact, projectId, assigned)}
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
