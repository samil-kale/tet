import { useEffect, useState } from "react";
import { contactName, type ChatContact, type ChatContactChange } from "../../../shared/types/chats";
import type { Project } from "../../../shared/types/project";
import type { TrackedSession } from "../../../shared/types/terminals";
import { prompt, refusal, singleField } from "../../ui/Dialog";
import { TextAreaField, TextField } from "../../ui/Field";
import { IconButton } from "../../ui/IconButton";
import { GearIcon } from "../../ui/icons";
import { SessionSection, SideSection } from "../tracked/SideColumn";

/** Takes a change of the contact; answers what refused it. */
async function changeContact(contactId: number, change: ChatContactChange): Promise<string | undefined> {
  return refusal(await window.tet.whatsapp.updateContact(contactId, change));
}

/** The question renaming a contact asks, wherever it is offered: empty gives WhatsApp's name back. */
export async function askContactName(contact: ChatContact): Promise<void> {
  await prompt({
    title: "Rename contact",
    detail: "Leave empty to show the name WhatsApp gives.",
    confirmLabel: "Rename",
    value: contact.name,
    ready: () => true,
    render: singleField("Name"),
    submit: (typed) => (typed.trim() === contact.name ? Promise.resolve(undefined) : changeContact(contact.id, { name: typed.trim() })),
  });
}

interface ContactFields {
  name: string;
  company: string;
  notes: string;
}

/** The question changing what TET keeps of a contact: its name, company and notes. */
async function askContactFields(contact: ChatContact): Promise<void> {
  await prompt<ContactFields>({
    title: "Edit contact",
    confirmLabel: "Save",
    value: { name: contact.name, company: contact.company, notes: contact.notes },
    ready: () => true,
    render: ({ value, onChange, error, busy, field }) => (
      <>
        <TextField
          label="Name in TET"
          placeholder={contact.whatsappName}
          value={value.name}
          onChange={(name) => onChange((current) => ({ ...current, name }))}
          disabled={busy}
          ref={field}
          error={error}
        />
        <TextField
          label="Company"
          value={value.company}
          onChange={(company) => onChange((current) => ({ ...current, company }))}
          disabled={busy}
        />
        <TextAreaField
          label="Notes"
          value={value.notes}
          onChange={(notes) => onChange((current) => ({ ...current, notes }))}
          disabled={busy}
          sizeKey="contact-notes-height"
        />
      </>
    ),
    submit: ({ name, company, notes }) => changeContact(contact.id, { name: name.trim(), company: company.trim(), notes: notes.trim() }),
  });
}

/** The projects by id, as main last listed them, for naming a contact's. */
function useProjectNames(): ReadonlyMap<string, string> {
  const [projects, setProjects] = useState<readonly Project[]>([]);
  useEffect(() => {
    void window.tet.projects.list().then(setProjects);
    return window.tet.projects.onChanged(({ projects: changed }) => setProjects(changed));
  }, []);
  return new Map(projects.map((project) => [project.id, project.name]));
}

/**
 * A chat's side column, as an issue's: the session linked to the contact in this project, then what
 * TET keeps of the contact and what WhatsApp says of it, then the notes, which go to the agent with
 * every message sent to one.
 */
export function ChatSide({ contact, session }: { contact: ChatContact; session: TrackedSession | undefined }) {
  const projectNames = useProjectNames();
  const projects = contact.projects.flatMap((id) => projectNames.get(id) ?? []);
  const rows: [string, string][] = [
    ["Name in TET", contact.name],
    ["WhatsApp", contact.whatsappName],
    ["Phone", contact.phone ? `+${contact.phone}` : ""],
    ["Company", contact.company],
    ["Projects", projects.join(", ")],
  ];
  return (
    <div className="tracked-side">
      <SessionSection session={session} link={{ kind: "chat", number: contact.id }} noun="Contact" />
      <SideSection
        title="Contact"
        action={
          <IconButton title={`Edit ${contactName(contact)}...`} onClick={() => void askContactFields(contact)}>
            <GearIcon />
          </IconButton>
        }
      >
        {rows.map(([name, value]) => (
          <div key={name} className="tracked-side-row">
            <span className="tracked-side-name">{name}</span>
            <span className={value ? undefined : "tracked-none"}>{value || "None"}</span>
          </div>
        ))}
      </SideSection>
      <SideSection title="Notes">
        <span className={contact.notes ? "chat-notes" : "tracked-none"}>{contact.notes || "None"}</span>
        <span className="tracked-none">Sent to the agent with every message.</span>
      </SideSection>
    </div>
  );
}
