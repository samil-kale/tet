import { useEffect, useState } from "react";
import {
  addressWords,
  contactName,
  type Contact,
  type ContactAddress,
  type ContactChange,
  type ContactEdit,
  type ContactField,
} from "../../../shared/types/contacts";
import type { Project } from "../../../shared/types/project";
import type { LinkedSession } from "../../../shared/types/terminals";
import { prompt, refusal, singleField, type PromptFields } from "../../ui/dialog/Dialog";
import { Dropdown } from "../../ui/Dropdown";
import { Field, TextAreaField, TextField } from "../../ui/dialog/Field";
import { IconButton } from "../../ui/IconButton";
import { ChannelIcon, CloseIcon, GearIcon, PencilIcon, PlusIcon } from "../../ui/icons";
import { notify } from "../../ui/Notices";
import { contactGone } from "../editor-tab";
import { SessionSection, SideSection } from "../tracked/SideColumn";
import { addressEdits, shownName, withProject } from "./contact-words";
import { currentShownBy, useShownBy } from "./use-contacts";

/** Assigns the contact to the active project or takes it off; a notice when main refuses. Taken off,
 *  its tabs in the project close and its session there is no longer linked to it. */
export async function assignContact(contact: Contact, projectId: string, assigned: boolean): Promise<void> {
  const result = await window.tet.contacts.update(contact.id, { projects: withProject(contact, projectId, assigned) });
  if (!result.ok) {
    notify("error", result.error);
  } else if (!assigned) {
    contactGone(contact.id, projectId);
  }
}

/** Answers what refused the change. */
async function changeContact(contactId: number, change: ContactChange): Promise<string | undefined> {
  return refusal(await window.tet.contacts.update(contactId, change));
}

/** The name a contact shows without one of TET's: the one its channels give, or an address. */
function channelName(contact: Contact): string {
  return contactName({ name: "", addresses: contact.addresses });
}

/** The question editing a contact: its name, empty for its channel's, its company, its addresses
 *  and its notes. Only the addresses typed anew are handed over. */
export async function askContactEdits(contact: Contact): Promise<void> {
  const shown = addressEdits(contact);
  // The address main blamed, for the refusal to stand under it; the name's where none is.
  let refusedAt: number | undefined;
  const blamed = (at: number | undefined, fields: PromptFields<ContactEdit>) =>
    at === refusedAt ? { ref: fields.field, error: fields.error } : {};
  await prompt<ContactEdit>({
    title: "Edit Contact",
    confirmLabel: "Save",
    value: { name: contact.name, company: contact.company, notes: contact.notes, addresses: shown },
    ready: () => true,
    render: (fields) => {
      const { value, onChange, busy } = fields;
      return (
        <>
          <TextField
            label="Name"
            placeholder={channelName(contact)}
            value={value.name}
            onChange={(name) => onChange((current) => ({ ...current, name }))}
            disabled={busy}
            {...blamed(undefined, fields)}
          />
          <TextField
            label="Company"
            value={value.company}
            onChange={(company) => onChange((current) => ({ ...current, company }))}
            disabled={busy}
          />
          {value.addresses.map((address, at) => (
            <TextField
              key={at}
              label={address.channel === "mail" ? "Email address" : "WhatsApp number"}
              placeholder={address.channel === "mail" ? undefined : "+ country code and number"}
              value={address.text}
              onChange={(text) =>
                onChange((current) => ({
                  ...current,
                  addresses: current.addresses.map((other, index) => (index === at ? { ...other, text } : other)),
                }))
              }
              disabled={busy}
              {...blamed(at, fields)}
            />
          ))}
          <TextAreaField
            label="Notes"
            value={value.notes}
            onChange={(notes) => onChange((current) => ({ ...current, notes }))}
            disabled={busy}
            sizeKey="contact-notes-height"
          />
        </>
      );
    },
    submit: async ({ name, company, notes, addresses }) => {
      const typed = addresses.flatMap((address, at) => (address.text.trim() === shown[at].text ? [] : [at]));
      const result = await window.tet.contacts.saveEdit(contact.id, {
        name,
        company,
        notes: notes.trim(),
        addresses: typed.map((at) => addresses[at]),
      });
      if (result.ok) {
        return undefined;
      }
      refusedAt = result.address === undefined ? undefined : typed[result.address];
      return result.error;
    },
  });
}

/** The question merging a contact into another, picked from `contacts`, none picked at first. The one
 *  merged is gone after: its tabs close everywhere. */
export async function askMergeContact(contact: Contact, contacts: readonly Contact[]): Promise<void> {
  const others = contacts
    .filter((other) => other.id !== contact.id)
    .map((other) => ({ value: String(other.id), label: shownName(other, currentShownBy()) }))
    .sort((a, b) => a.label.localeCompare(b.label));
  await prompt<string>({
    title: "Merge Contact",
    detail: `${shownName(contact, currentShownBy())} joins the contact picked: its addresses, messages, projects and fields move there. Name, company and notes stay the picked contact's, unless it has none. Detach in the contact's tab splits an address off again.`,
    confirmLabel: "Merge",
    value: "",
    ready: (value) => value !== "",
    render: ({ value, onChange, error, busy }) => (
      <Field label="Into" error={error}>
        <Dropdown value={value} options={others} onChange={onChange} disabled={busy} />
      </Field>
    ),
    submit: async (into) => {
      const refused = refusal(await window.tet.contacts.merge(contact.id, Number(into)));
      if (refused === undefined) {
        contactGone(contact.id);
      }
      return refused;
    },
  });
}

/** The question adding a mail address to the contact. An address another contact has merges that one
 *  in, its tabs closing everywhere. */
async function askMailAddress(contact: Contact): Promise<void> {
  await prompt<string>({
    title: "Add Email Address",
    detail: `TET reads the mails from and to this address and shows them in ${shownName(contact, currentShownBy())}'s tab. A contact with this address already joins this one.`,
    confirmLabel: "Add",
    value: "",
    ready: (value) => value.trim() !== "",
    render: singleField("Email address"),
    submit: async (email) => {
      const result = await window.tet.contacts.addMailAddress(contact.id, email.trim());
      if (result.ok && result.merged !== undefined) {
        contactGone(result.merged);
      }
      return refusal(result);
    },
  });
}

/** The question adding a field to the contact, or changing the one at `index`. A name another field
 *  has is refused in the dialog, whatever its case. */
async function askField(contact: Contact, index?: number): Promise<void> {
  const current = index === undefined ? undefined : contact.fields[index];
  await prompt<ContactField>({
    title: current ? "Edit Field" : "Add Field",
    detail:
      "Kept in TET with the contact, like its notes, and handed to the agent with every message. Filter contacts finds a contact by it.",
    confirmLabel: current ? "Save" : "Add",
    value: current ?? { key: "", value: "" },
    ready: (value) => value.key.trim() !== "" && value.value.trim() !== "",
    render: ({ value, onChange, error, busy, field }) => (
      <>
        <TextField
          label="Name"
          value={value.key}
          onChange={(key) => onChange((typed) => ({ ...typed, key }))}
          disabled={busy}
          ref={field}
          error={error}
        />
        <TextField
          label="Value"
          value={value.value}
          onChange={(text) => onChange((typed) => ({ ...typed, value: text }))}
          disabled={busy}
        />
      </>
    ),
    submit: ({ key, value }) => {
      const typed = { key: key.trim(), value: value.trim() };
      const taken = contact.fields.some((other, at) => at !== index && other.key.toLowerCase() === typed.key.toLowerCase());
      if (taken) {
        return Promise.resolve(`The contact has a field ${typed.key} already.`);
      }
      const fields = index === undefined ? [...contact.fields, typed] : contact.fields.map((other, at) => (at === index ? typed : other));
      return changeContact(contact.id, { fields });
    },
  });
}

/** Takes the field at `index` off the contact; a notice when main refuses. */
async function removeField(contact: Contact, index: number): Promise<void> {
  const refused = await changeContact(contact.id, { fields: contact.fields.filter((_field, at) => at !== index) });
  if (refused !== undefined) {
    notify("error", refused);
  }
}

/** The address taken off the contact into one of its own; a notice when main refuses. */
async function detach(contact: Contact, address: ContactAddress): Promise<void> {
  const refused = refusal(await window.tet.contacts.detach(contact.id, address.id));
  if (refused !== undefined) {
    notify("error", refused);
  }
}

/** The projects by id, for naming a contact's. */
function useProjectNames(): ReadonlyMap<string, string> {
  const [projects, setProjects] = useState<readonly Project[]>([]);
  useEffect(() => {
    void window.tet.projects.list().then(setProjects);
    return window.tet.projects.onChanged(({ projects: changed }) => setProjects(changed));
  }, []);
  return new Map(projects.map((project) => [project.id, project.name]));
}

/**
 * A contact's side column, as an issue's: the session linked to the contact in this project, what
 * TET keeps of it, its addresses, fields and notes. The fields and notes go to the agent with every
 * message sent to one.
 */
export function ContactSide({ contact, session }: { contact: Contact; session: LinkedSession | undefined }) {
  const projectNames = useProjectNames();
  const shownBy = useShownBy();
  const projects = contact.projects.flatMap((id) => projectNames.get(id) ?? []);
  const rows: [string, string][] = [
    ["Name", contact.name],
    ["Company", contact.company],
    ["Projects", projects.join(", ")],
  ];
  const detachable = contact.addresses.length > 1;
  return (
    <div className="tracked-side">
      <SessionSection session={session} link={{ kind: "contact", number: contact.id }} noun="Contact" />
      <SideSection
        title="Contact"
        action={
          <IconButton title={`Edit ${shownName(contact, shownBy)}...`} onClick={() => void askContactEdits(contact)}>
            <GearIcon />
          </IconButton>
        }
      >
        {rows.map(([name, value]) => (
          <div key={name} className="tracked-side-row">
            <span className="tracked-side-name">{name}:</span>
            <span className={value ? undefined : "tracked-none"}>{value || "None"}</span>
          </div>
        ))}
      </SideSection>
      <SideSection
        title="Addresses"
        action={
          <IconButton title="Add Email Address..." onClick={() => void askMailAddress(contact)}>
            <PlusIcon />
          </IconButton>
        }
      >
        {contact.addresses.map((address) => (
          <div key={address.id} className="tracked-side-row" title={address.label || undefined}>
            <ChannelIcon channel={address.channel} className="line-icon" />
            <span className="tracked-side-value">{addressWords(address)}</span>
            {detachable && (
              <IconButton title="Detach" onClick={() => void detach(contact, address)}>
                <CloseIcon />
              </IconButton>
            )}
          </div>
        ))}
      </SideSection>
      <SideSection
        title="Metadata"
        action={
          <IconButton title="Add Field..." onClick={() => void askField(contact)}>
            <PlusIcon />
          </IconButton>
        }
      >
        {contact.fields.length === 0 && <span className="tracked-none">None</span>}
        {contact.fields.map((field, index) => (
          <div key={field.key} className="tracked-side-row">
            <span className="tracked-side-name">{field.key}:</span>
            <span className="tracked-side-value">{field.value}</span>
            <IconButton title="Edit Field..." onClick={() => void askField(contact, index)}>
              <PencilIcon />
            </IconButton>
            <IconButton title="Remove Field" onClick={() => void removeField(contact, index)}>
              <CloseIcon />
            </IconButton>
          </div>
        ))}
      </SideSection>
      <SideSection title="Notes">
        <span className={contact.notes ? "contact-notes" : "tracked-none"}>{contact.notes || "None"}</span>
      </SideSection>
    </div>
  );
}
