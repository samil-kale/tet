import {
  CHANNELS,
  contactName,
  reaches,
  type Channel,
  type Contact,
  type ContactChange,
  type MessageCursor,
} from "../../shared/types/contacts";
import type { AgentId } from "../../shared/types/agents";
import type { Project, ProjectRef } from "../../shared/types/project";
import type { HandoverResult } from "../../shared/types/terminals";
import { linkVerbs } from "./ctl-tracked-verbs";
import {
  bringToFront,
  ControlError,
  count,
  oneOf,
  onOff,
  openableAgent,
  optionalText,
  positiveIntegerArg,
  refusable,
  text,
  type Caller,
  type ControlDeps,
  type HandlersOf,
  type OwnedTab,
  type RefFrom,
} from "./ctl-verb";

/** `contacts-read`'s page without `--limit`. */
const READ_LIMIT = 50;

function channelArg(args: Record<string, unknown>): Channel | undefined {
  return args.channel === undefined ? undefined : oneOf(args, "channel", "channel", CHANNELS);
}

/** Where `contacts-read`'s page ends, as its `older` spelled it: the oldest message's time and id. */
function cursorOf(message: { at: number; id: string }): string {
  return `${message.at}:${message.id}`;
}

function cursorArg(args: Record<string, unknown>): MessageCursor | undefined {
  if (args.before === undefined) {
    return undefined;
  }
  const typed = text(args, "before", "cursor");
  const split = typed.indexOf(":");
  const at = Number(typed.slice(0, split));
  if (split <= 0 || !Number.isInteger(at) || split === typed.length - 1) {
    throw new ControlError("bad_args", `not a cursor contacts-read answered as older: ${typed}`);
  }
  return { at, id: typed.slice(split + 1) };
}

/**
 * The contact verbs. A contact is no project's, so those of a contact alone reach any from this machine
 * and a sandbox's own project's contacts alone (`CallerSide.reachesAllContacts`); those of its session
 * or its tab act in the repository or worktree `refFrom` finds, a session, Send to Agent and Create
 * Issue only for a contact assigned to its project, as the contact's tab offers them.
 */
export function contactVerbs(deps: ControlDeps, refFrom: RefFrom, ownedTab: OwnedTab): HandlersOf<"contacts-"> {
  const contactId = (args: Record<string, unknown>): number => positiveIntegerArg(args, "contact", "contact id");
  const shared = linkVerbs("contact", contactId, deps, refFrom, ownedTab);

  const contactById = async (id: number): Promise<Contact> => {
    const contact = await deps.contacts.get(id);
    if (!contact) {
      throw new ControlError("not_found", `unknown contact: ${id} (see contacts-list)`);
    }
    return contact;
  };

  /** The contact the arguments name, one the caller reaches: from a sandbox, one of its own project, any
   *  other being unknown to it. */
  const reached = async (args: Record<string, unknown>, caller: Caller): Promise<Contact> => {
    const id = contactId(args);
    const projectId = caller.side.reachesAllContacts ? undefined : refFrom(args, caller).project.id;
    const contact = await contactById(id);
    if (projectId !== undefined && !contact.projects.includes(projectId)) {
      throw new ControlError("not_found", `unknown contact: ${id} (see contacts-list)`);
    }
    return contact;
  };

  /** The same, assigned to the project of the repository or worktree `refFrom` finds. */
  const inProject = async (
    args: Record<string, unknown>,
    caller: Caller,
  ): Promise<{ contact: Contact; project: Project; ref: ProjectRef }> => {
    const { project, ref } = refFrom(args, caller);
    const contact = await reached(args, caller);
    if (!contact.projects.includes(project.id)) {
      throw new ControlError("bad_args", `contact ${contact.id} is not in ${project.name}: contacts-add-to-project assigns it`);
    }
    return { contact, project, ref };
  };

  const changeContact = (contact: Contact, change: ContactChange): Promise<void> =>
    refusable(() => deps.contacts.update(contact.id, change));

  const messageIdArg = (args: Record<string, unknown>): string => text(args, "messageId", "message id (see contacts-read)");

  /** A tab of the agent `--agent` names, opened by `open` on the project's contact and brought to the
   *  front unless `--background`. */
  const contactToAgent = async (
    args: Record<string, unknown>,
    caller: Caller,
    open: (ref: ProjectRef, contactId: number, agentId: AgentId, sandboxOnly: boolean) => Promise<HandoverResult>,
  ) => {
    const { contact, ref } = await inProject(args, caller);
    const agent = openableAgent(deps, args, caller);
    if (!agent.terminal) {
      throw new ControlError("bad_args", `a ${agent.id} tab takes no contact`);
    }
    const opened = await open(ref, contact.id, agent.id, caller.side.holdsTabs);
    if (!opened.ok) {
      throw new ControlError("bad_args", opened.error);
    }
    bringToFront(deps, args, ref, opened.tab.tabId);
    return { result: opened.tab };
  };

  return {
    "contacts-status": () => {
      const { whatsapp, mail } = deps.contacts.status();
      // The code the phone scans links whichever phone scans it to this TET: the window's alone.
      const shown = whatsapp.state === "linking" ? { state: whatsapp.state, ...(whatsapp.expired && { expired: true }) } : whatsapp;
      return { result: { whatsapp: shown, mail } };
    },

    "contacts-list": async (args, caller) => {
      const channel = channelArg(args);
      const all = args.all === true;
      if (all && !caller.side.reachesAllContacts) {
        throw new ControlError(
          "unauthorized",
          "contacts-list --all answers on this machine alone: a sandbox reaches its own project's contacts",
        );
      }
      const projectId = all ? undefined : refFrom(args, caller).project.id;
      const contacts = await deps.contacts.list();
      return {
        result: contacts.filter(
          (contact) =>
            (projectId === undefined || contact.projects.includes(projectId)) && (channel === undefined || reaches(contact, channel)),
        ),
      };
    },

    "contacts-unread": async (args, caller) => {
      const { project } = refFrom(args, caller);
      const contacts = await deps.contacts.list();
      return {
        result: contacts
          .filter((contact) => contact.unread && contact.projects.includes(project.id))
          .map((contact) => ({ id: contact.id, name: contactName(contact), ...(contact.last && { last: contact.last }) })),
      };
    },

    "contacts-read": async (args, caller) => {
      const contact = await reached(args, caller);
      const limit = count(args, "limit", READ_LIMIT);
      const before = cursorArg(args);
      const { messages, more } = await deps.contacts.messages(contact.id, before, limit, channelArg(args));
      const oldest = messages[0];
      return { result: { contact, messages, ...(more && oldest && { older: cursorOf(oldest) }) } };
    },

    "contacts-mark-read": async (args, caller) => {
      const contact = await reached(args, caller);
      // As its tab marks it: until its newest message.
      if (contact.last) {
        const { at } = contact.last;
        await refusable(() => deps.contacts.markRead(contact.id, at));
      }
      return { result: { read: contact.id } };
    },

    "contacts-set-done": async (args, caller) => {
      const contact = await reached(args, caller);
      const messageId = messageIdArg(args);
      const done = onOff(args, "value");
      await refusable(() => deps.contacts.setDone(contact.id, messageId, done));
      return { result: { messageId, done } };
    },

    "contacts-add-note": async (args, caller) => {
      const contact = await reached(args, caller);
      const body = text(args, "text", "note text");
      return { result: { messageId: await refusable(() => deps.contacts.addNote(contact.id, body)) } };
    },

    "contacts-create": async (args, caller) => {
      const { project } = refFrom(args, caller);
      const typed = (name: string): string => optionalText(args, name) ?? "";
      const created = await refusable(() =>
        deps.contacts.create({ name: typed("name"), email: typed("email"), phone: typed("phone"), projects: [project.id] }),
      );
      return { result: { created } };
    },

    "contacts-update": async (args, caller) => {
      const contact = await reached(args, caller);
      // Empty is a text too: it empties its own, a name giving back the channel's.
      const change: ContactChange = {
        ...(typeof args.name === "string" && { name: args.name }),
        ...(typeof args.company === "string" && { company: args.company }),
        ...(typeof args.notes === "string" && { notes: args.notes }),
      };
      if (Object.keys(change).length === 0) {
        throw new ControlError("bad_args", "nothing to change: pass --name, --company or --notes");
      }
      await changeContact(contact, change);
      return { result: { updated: contact.id } };
    },

    "contacts-set-field": async (args, caller) => {
      const contact = await reached(args, caller);
      const typed = { key: text(args, "field", "field name").trim(), value: text(args, "value", "value").trim() };
      const at = contact.fields.findIndex((field) => field.key.toLowerCase() === typed.key.toLowerCase());
      const fields = at === -1 ? [...contact.fields, typed] : contact.fields.map((field, index) => (index === at ? typed : field));
      await changeContact(contact, { fields });
      return { result: { set: typed.key, value: typed.value } };
    },

    "contacts-remove-field": async (args, caller) => {
      const contact = await reached(args, caller);
      const key = text(args, "field", "field name").trim();
      const fields = contact.fields.filter((field) => field.key.toLowerCase() !== key.toLowerCase());
      if (fields.length === contact.fields.length) {
        throw new ControlError("bad_args", `contact ${contact.id} has no field ${key} (see contacts-read)`);
      }
      await changeContact(contact, { fields });
      return { result: { removed: key } };
    },

    "contacts-add-to-project": async (args, caller) => {
      const { project } = refFrom(args, caller);
      const contact = await reached(args, caller);
      if (!contact.projects.includes(project.id)) {
        await changeContact(contact, { projects: [...contact.projects, project.id] });
      }
      return { result: { added: contact.id, projectId: project.id } };
    },

    "contacts-remove-from-project": async (args, caller) => {
      const { project } = refFrom(args, caller);
      const contact = await reached(args, caller);
      if (contact.projects.includes(project.id)) {
        await changeContact(contact, { projects: contact.projects.filter((id) => id !== project.id) });
      }
      return { result: { removed: contact.id, projectId: project.id } };
    },

    "contacts-merge": async (args, caller) => {
      const contact = await reached(args, caller);
      const into = positiveIntegerArg(args, "into", "contact id");
      if (into === contact.id) {
        throw new ControlError("bad_args", "a contact cannot be merged into itself");
      }
      await contactById(into);
      await refusable(() => deps.contacts.merge(contact.id, into));
      return { result: { merged: contact.id, into } };
    },

    "contacts-detach": async (args, caller) => {
      const contact = await reached(args, caller);
      const addressId = positiveIntegerArg(args, "addressId", "address id");
      const detached = await refusable(() => deps.contacts.detach(contact.id, addressId));
      return { result: { detached: addressId, contact: detached } };
    },

    "contacts-add-mail-address": async (args, caller) => {
      const contact = await reached(args, caller);
      const email = text(args, "email", "email address").trim();
      const { merged } = await refusable(() => deps.contacts.addMailAddress(contact.id, email));
      return { result: { added: email, ...(merged !== undefined && { merged }) } };
    },

    "contacts-open": async (args, caller) => {
      const { ref } = refFrom(args, caller);
      const contact = await reached(args, caller);
      const keep = args.keep === true;
      deps.openContact(ref, contact.id, keep, args.background === true);
      return { result: { opened: contact.id, keep } };
    },

    "contacts-send-to-agent": (args, caller) => {
      const messageId = optionalText(args, "messageId");
      return contactToAgent(args, caller, (ref, contactId, agentId, sandboxOnly) =>
        deps.sendContactToAgent(ref, contactId, messageId, agentId, sandboxOnly),
      );
    },

    "contacts-create-issue": (args, caller) => {
      const messageId = messageIdArg(args);
      return contactToAgent(args, caller, (ref, contactId, agentId, sandboxOnly) =>
        deps.createContactIssue(ref, contactId, messageId, agentId, sandboxOnly),
      );
    },

    "contacts-link-session": async (args, caller) => {
      await inProject(args, caller);
      return shared["link-session"](args, caller);
    },
    "contacts-unlink-session": shared["unlink-session"],
    "contacts-session": shared.session,
  };
}
