import * as assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  addMailAddress,
  contactMarkdown,
  contactMessageMarkdown,
  createContact,
  createContactIssue,
  saveContactEdit,
  mergeContacts,
  sendContactToAgent,
  sendContactToSession,
  updateContact,
  type ContactDeps,
} from "../../src/main/contact-sessions";
import type { AgentMessage } from "../../src/main/contacts/protocol";
import type { FetchedContent } from "../../src/main/terminals/tab-state";
import type { AgentId } from "../../src/shared/types/agents";
import type { Contact, ContactChange, ContactEdit, MailMessage, NewContact, WhatsAppMessage } from "../../src/shared/types/contacts";
import type { Project, ProjectRef } from "../../src/shared/types/project";
import { PROMPT_IDS, type PromptTexts } from "../../src/shared/types/settings";
import type { LinkRef, TabDescriptor } from "../../src/shared/types/terminals";

/** contact-sessions.ts with the contacts, the store and the tab managers faked: what an agent is handed
 *  of a contact's message, and which session a contact keeps in a project. */

const PROJECT: Project = { id: "p1", path: "/repo", name: "repo", worktrees: [], sandboxed: false, envProfile: "standard" };
const REF: ProjectRef = { projectId: "p1" };

const CONTACT: Contact = {
  id: 7,
  name: "Mira",
  company: "Acme",
  notes: "Prefers short answers.",
  fields: [{ key: "userId", value: "u-4711" }],
  projects: ["p1"],
  addresses: [
    { id: 1, channel: "whatsapp", phone: "4915112345678", label: "Mira K." },
    { id: 2, channel: "mail", email: "mira@acme.example", label: "Mira Kovač" },
  ],
  unread: false,
};

function whatsapp(id: string, hour: number, fields: Partial<WhatsAppMessage> = {}): WhatsAppMessage {
  return {
    channel: "whatsapp",
    id,
    addressId: 1,
    at: new Date(2026, 9, 1, hour, 5).getTime(),
    fromMe: false,
    text: `text of ${id}`,
    ...fields,
  };
}

function mail(id: string, hour: number, fields: Partial<MailMessage> = {}): MailMessage {
  return {
    channel: "mail",
    id,
    addressId: 2,
    at: new Date(2026, 9, 1, hour, 5).getTime(),
    fromMe: false,
    text: `text of ${id}`,
    subject: "Login fails",
    from: { name: "Mira Kovač", email: "mira@acme.example" },
    to: [{ name: "", email: "me@example.com" }],
    cc: [],
    attachments: [],
    ...fields,
  };
}

const CHAT: AgentMessage = {
  channel: "whatsapp",
  contact: CONTACT,
  messages: [
    whatsapp("a", 9),
    whatsapp("b", 10, { fromMe: true, text: "We look into it" }),
    whatsapp("c", 11, { media: { kind: "image" } }),
  ],
};

const THREAD: AgentMessage = {
  channel: "mail",
  contact: CONTACT,
  messages: [
    mail("m1", 9),
    mail("m2", 10, { fromMe: true, from: { name: "Me", email: "me@example.com" }, text: "Which browser?" }),
    mail("m3", 11, { subject: "Re: Login fails", attachments: [{ part: "2", fileName: "screen.png" }] }),
  ],
};

const CHAT_FILES = ["/data/contacts/media/1/c.jpg"];
const THREAD_FILES = ["/data/contacts/media/2/m3/2/screen.png"];

interface Made {
  agentId: AgentId;
  file: { name: string; content: () => Promise<FetchedContent>; prompt: string };
}

/** One repository with `tabs` open and `archived` in its archive; the contacts answer `agent`
 *  and keep `contacts`. */
function depsWith(
  agent: AgentMessage,
  tabs: TabDescriptor[] = [],
  contacts: Contact[] = [CONTACT],
  archived: TabDescriptor[] = [],
): {
  deps: ContactDeps;
  made: Made[];
  links: LinkRef[];
  forgotten: { projectId: string; link: LinkRef }[];
  moved: string[];
  updates: ContactChange[];
  created: NewContact[];
  edited: ContactEdit[];
  /** What happened to existing tabs, in order: reopened and typed into. */
  acted: string[];
  typed: Made["file"][];
  /** The channel of each fetch of a message's files. */
  fetches: string[];
} {
  const fetches: string[] = [];
  const acted: string[] = [];
  const typed: Made["file"][] = [];
  const made: Made[] = [];
  const links: LinkRef[] = [];
  const forgotten: { projectId: string; link: LinkRef }[] = [];
  const moved: string[] = [];
  const updates: ContactChange[] = [];
  const created: NewContact[] = [];
  const edited: ContactEdit[] = [];
  const manager = {
    at: { ref: REF },
    snapshot: () => tabs,
    archivedSnapshot: () => archived,
    createTabOnFile: (agentId: AgentId, file: Made["file"]) => {
      made.push({ agentId, file });
      return { tabId: "new", agentId, title: "", status: "running" };
    },
    link: (_tabId: string, link: LinkRef) => links.push(link),
    reopenArchived: async (tabId: string) => {
      acted.push(`reopened ${tabId}`);
      return { ok: true };
    },
    typeFile: (tabId: string, file: Made["file"]) => {
      acted.push(`typed into ${tabId}`);
      typed.push(file);
      return { ok: true };
    },
  };
  const texts = Object.fromEntries(PROMPT_IDS.map((id) => [id, ""])) as PromptTexts;
  const deps = {
    settings: { get: () => ({ prompts: { texts } }) },
    store: { get: (id: string) => (id === PROJECT.id ? PROJECT : undefined) },
    tabManagers: {
      get: () => manager,
      forProject: () => [manager],
      forgetLink: (projectId: string, link: LinkRef) => forgotten.push({ projectId, link }),
      moveLink: (projectId: string, { kind, number }: LinkRef, to: number) => moved.push(`${projectId} ${kind} ${number}->${to}`),
    },
    contacts: {
      agentMessage: async () => agent,
      agentFiles: async () => {
        fetches.push(agent.channel);
        return agent.channel === "whatsapp" ? CHAT_FILES : THREAD_FILES;
      },
      contacts: async () => contacts,
      contact: async (id: number) => contacts.find((contact) => contact.id === id),
      updateContact: async (_id: number, change: ContactChange) => {
        updates.push(change);
      },
      merge: async () => undefined,
      addMailAddress: async () => ({ merged: 9 }),
      createContact: async (contact: NewContact) => {
        created.push(contact);
        return { ok: true, contactId: 11 };
      },
      saveContactEdit: async (_id: number, edit: ContactEdit) => {
        edited.push(edit);
        return { ok: true };
      },
    },
  } as unknown as ContactDeps;
  return { deps, made, links, forgotten, moved, updates, created, edited, acted, typed, fetches };
}

describe("contactMessageMarkdown", () => {
  it("says who the contact is, then the day up to the WhatsApp message sent, marked, without an address", () => {
    const text = contactMessageMarkdown(CHAT, true);
    assert.match(text, /^# Contact: Mira/);
    assert.match(text, /Company: Acme/);
    assert.match(text, /Channel: WhatsApp/);
    assert.match(text, /## Metadata\n\n- userId: u-4711/);
    assert.match(text, /## Notes\n\nPrefers short answers\./);
    assert.match(text, /\*\*Mira\*\*, 09:05:\n> text of a/);
    assert.match(text, /\*\*You\*\*, 10:05:\n> We look into it/);
    assert.match(text, /\*\*Mira\*\*, 11:05 — the message sent to you:\n> \[Image\] \(attached\)\n> text of c/);
    assert.doesNotMatch(text, /4915112345678|acme\.example/);
  });

  it("says nothing attached where no file could be fetched", () => {
    assert.doesNotMatch(contactMessageMarkdown(CHAT, false), /\(attached\)/);
    assert.doesNotMatch(contactMessageMarkdown(THREAD, false), /\(attached\)/);
  });

  it("hands a mail with its thread, the one sent marked with its attachments, without an address", () => {
    const text = contactMessageMarkdown(THREAD, true);
    assert.match(text, /Channel: Email/);
    assert.match(text, /## Email thread: Re: Login fails/);
    assert.match(text, /\*\*Mira Kovač\*\*, 2026-10-01 09:05:\nSubject: Login fails\n> text of m1/);
    assert.match(text, /\*\*You\*\*, 2026-10-01 10:05:\nSubject: Login fails\n> Which browser\?/);
    assert.match(text, /— the mail sent to you:\nSubject: Re: Login fails\nAttachments: screen\.png \(attached\)\n> text of m3/);
    assert.doesNotMatch(text, /acme\.example|me@example\.com|4915112345678/);
  });
});

describe("contactMessageMarkdown of a note", () => {
  it("hands the note alone, said to be internal, with its files", () => {
    const at = new Date(2026, 9, 1, 12, 5).getTime();
    const attachments = [{ part: "1", fileName: "plan.pdf" }];
    const note = { channel: "note", id: "note:n1", at, fromMe: true, text: "Wants a refund", attachments } as const;
    const text = contactMessageMarkdown({ channel: "note", contact: CONTACT, messages: [{ ...note, attachments }] }, true);
    assert.match(text, /Channel: Internal note/);
    assert.match(
      text,
      /## Note\n\n\*\*Internal note\*\*, 2026-10-01 12:05 — the note sent to you, which the contact never saw:\nFiles: plan\.pdf \(attached\)\n> Wants a refund$/,
    );
  });
});

describe("sendContactToAgent", () => {
  it("opens a tab on the message's file with its media attached, and links the contact", async () => {
    const { deps, made, links, fetches } = depsWith(CHAT);
    const result = await sendContactToAgent(deps, REF, 7, "1:c", "claude");
    assert.equal(result.ok, true);
    assert.equal(made.length, 1);
    assert.equal(made[0].file.name, "contact-7.md");
    assert.deepEqual(fetches, [], "the tab is there before its files are fetched");
    assert.deepEqual(await made[0].file.content(), { text: contactMessageMarkdown(CHAT, true), attachments: CHAT_FILES });
    assert.match(made[0].file.prompt, /ask the user whether to mark the message done/);
    assert.match(made[0].file.prompt, /`tet-ctl contacts-set-done 7 <message-id> on`, its id quoted for your shell: 1:c\n\nThe file:$/);
    assert.deepEqual(links, [{ kind: "contact", number: 7 }]);
  });

  it("hands a mail's attachments along", async () => {
    const { deps, made } = depsWith(THREAD);
    await sendContactToAgent(deps, REF, 7, "2:m3", "claude");
    assert.deepEqual((await made[0].file.content()).attachments, THREAD_FILES);
  });

  it("refuses a contact not in the project", async () => {
    const { deps, made } = depsWith({ ...CHAT, contact: { ...CONTACT, projects: ["p2"] } });
    const result = await sendContactToAgent(deps, REF, 7, "1:c", "claude");
    assert.deepEqual(result, { ok: false, error: "The contact is not in this project" });
    assert.equal(made.length, 0);
  });

  it("refuses a contact with a session in the project", async () => {
    const linked: TabDescriptor = { tabId: "t1", agentId: "claude", title: "", status: "running", linked: { contact: 7 } };
    const { deps, made } = depsWith(CHAT, [linked]);
    const result = await sendContactToAgent(deps, REF, 7, "1:c", "claude");
    assert.deepEqual(result, { ok: false, error: "The contact has a session already" });
    assert.equal(made.length, 0);
  });
});

describe("sendContactToAgent without a message", () => {
  it("opens a tab on what is known of the contact, without an address, and links the contact", async () => {
    const { deps, made, links, fetches } = depsWith(CHAT);
    assert.equal((await sendContactToAgent(deps, REF, 7, undefined, "claude")).ok, true);
    assert.equal(made[0].file.name, "contact-7.md");
    assert.equal(
      made[0].file.content,
      "# Contact: Mira\n\nCompany: Acme\n\n## Metadata\n\n- userId: u-4711\n\n## Notes\n\nPrefers short answers.",
    );
    assert.match(made[0].file.prompt, /`tet-ctl contacts-read 7`\.\n\nThe file:$/);
    assert.deepEqual(fetches, []);
    assert.deepEqual(links, [{ kind: "contact", number: 7 }]);
  });

  it("says the name alone of a contact nothing else is known of", () => {
    assert.equal(contactMarkdown({ ...CONTACT, company: "", notes: "", fields: [] }), "# Contact: Mira");
  });

  it("refuses a contact not in the project, or with a session there", async () => {
    const outside = depsWith(CHAT, [], [{ ...CONTACT, projects: ["p2"] }]);
    assert.deepEqual(await sendContactToAgent(outside.deps, REF, 7, undefined, "claude"), {
      ok: false,
      error: "The contact is not in this project",
    });
    const linked: TabDescriptor = { tabId: "t1", agentId: "claude", title: "", status: "running", linked: { contact: 7 } };
    const taken = depsWith(CHAT, [linked]);
    assert.deepEqual(await sendContactToAgent(taken.deps, REF, 7, undefined, "claude"), {
      ok: false,
      error: "The contact has a session already",
    });
    assert.deepEqual([outside.made, taken.made], [[], []]);
  });
});

describe("sendContactToSession", () => {
  const linked: TabDescriptor = { tabId: "t1", agentId: "claude", title: "", status: "running", linked: { contact: 7 } };

  it("types the message's file into the contact's session, its media attached, linking nothing", async () => {
    const { deps, acted, typed, made, links } = depsWith(CHAT, [linked]);
    assert.deepEqual(await sendContactToSession(deps, "p1", 7, "1:c"), { ok: true });
    assert.deepEqual(acted, ["typed into t1"]);
    assert.equal(typed[0].name, "contact-7.md");
    assert.deepEqual(await typed[0].content(), { text: contactMessageMarkdown(CHAT, true), attachments: CHAT_FILES });
    assert.match(typed[0].prompt, /`tet-ctl contacts-set-done 7 <message-id> on`, its id quoted for your shell: 1:c\n\nThe file:$/);
    assert.equal(made.length, 0);
    assert.deepEqual(links, []);
  });

  it("reopens an archived session first", async () => {
    const { deps, acted } = depsWith(CHAT, [], [CONTACT], [linked]);
    assert.deepEqual(await sendContactToSession(deps, "p1", 7, "1:c"), { ok: true });
    assert.deepEqual(acted, ["reopened t1", "typed into t1"]);
  });

  it("refuses a contact without a session in the project", async () => {
    const { deps, acted } = depsWith(CHAT);
    assert.deepEqual(await sendContactToSession(deps, "p1", 7, "1:c"), { ok: false, error: "The contact has no session" });
    assert.deepEqual(acted, []);
  });

  it("refuses a contact not in the project", async () => {
    const { deps, acted } = depsWith({ ...CHAT, contact: { ...CONTACT, projects: ["p2"] } }, [linked]);
    assert.deepEqual(await sendContactToSession(deps, "p1", 7, "1:c"), { ok: false, error: "The contact is not in this project" });
    assert.deepEqual(acted, []);
  });
});

describe("createContactIssue", () => {
  it("opens a tab on the message's file that makes an issue of it, linking nothing to the contact", async () => {
    const { deps, made, links } = depsWith(CHAT);
    const result = await createContactIssue(deps, REF, 7, "1:c", "claude");
    assert.equal(result.ok, true);
    assert.equal(made.length, 1);
    assert.equal(made[0].file.name, "contact-7.md");
    assert.deepEqual(await made[0].file.content(), { text: contactMessageMarkdown(CHAT, true), attachments: CHAT_FILES });
    assert.match(made[0].file.prompt, /^Read the customer's message .* Create an issue on the project's tracker/);
    assert.match(made[0].file.prompt, /`tet-ctl issues-create <title> <description>`/);
    assert.match(
      made[0].file.prompt,
      /`tet-ctl issues-link-session <number> <tab-id>`, your tab's id in the environment variable TET_TAB_ID/,
    );
    assert.match(made[0].file.prompt, /`tet-ctl contacts-set-done 7 <message-id> on`, its id quoted for your shell: 1:c\n\nThe file:$/);
    assert.deepEqual(links, []);
  });

  it("opens one beside the contact's session", async () => {
    const linked: TabDescriptor = { tabId: "t1", agentId: "claude", title: "", status: "running", linked: { contact: 7 } };
    const { deps, made } = depsWith(CHAT, [linked]);
    assert.equal((await createContactIssue(deps, REF, 7, "1:c", "claude")).ok, true);
    assert.equal(made.length, 1);
  });

  it("refuses a contact not in the project", async () => {
    const { deps, made } = depsWith({ ...CHAT, contact: { ...CONTACT, projects: ["p2"] } });
    const result = await createContactIssue(deps, REF, 7, "1:c", "claude");
    assert.deepEqual(result, { ok: false, error: "The contact is not in this project" });
    assert.equal(made.length, 0);
  });
});

describe("updateContact", () => {
  it("takes the contact's session off a project it leaves, and only there", async () => {
    const { deps, forgotten, updates } = depsWith(CHAT, [], [{ ...CONTACT, projects: ["p1", "p2"] }]);
    await updateContact(deps, 7, { projects: ["p2", "p3"] });
    assert.deepEqual(updates, [{ projects: ["p2", "p3"] }]);
    assert.deepEqual(forgotten, [{ projectId: "p1", link: { kind: "contact", number: 7 } }]);
  });

  it("forgets nothing for a change that leaves the projects", async () => {
    const { deps, forgotten } = depsWith(CHAT);
    await updateContact(deps, 7, { notes: "New" });
    assert.deepEqual(forgotten, []);
  });
});

describe("merging contacts", () => {
  const other: Contact = { ...CONTACT, id: 9, projects: ["p1", "p2"] };

  it("moves the merged contact's session in each of its projects", async () => {
    const { deps, moved } = depsWith(CHAT, [], [CONTACT, other]);
    await mergeContacts(deps, 9, 7);
    assert.deepEqual(moved, ["p1 contact 9->7", "p2 contact 9->7"]);
  });

  it("moves them too where adding an address merged its contact in", async () => {
    const { deps, moved } = depsWith(CHAT, [], [CONTACT, other]);
    assert.deepEqual(await addMailAddress(deps, 7, " mira@other.example "), { merged: 9 });
    assert.deepEqual(moved, ["p1 contact 9->7", "p2 contact 9->7"]);
  });

  it("refuses what is no mail address", async () => {
    const { deps } = depsWith(CHAT);
    await assert.rejects(addMailAddress(deps, 7, "mira"), /^Error: Enter an email address\.$/);
  });
});

describe("creating a contact", () => {
  const typed = (fields: Partial<NewContact>): NewContact => ({ name: "", email: "", phone: "", projects: ["p1"], ...fields });

  it("hands over the name and the mail address trimmed, the number as its digits", async () => {
    const { deps, created } = depsWith(CHAT);
    assert.deepEqual(await createContact(deps, typed({ name: " Ole ", email: " ole@shop.example ", phone: "+49 (151) 234-5678" })), {
      ok: true,
      contactId: 11,
    });
    await createContact(deps, typed({ phone: "0049 151 2345678" }));
    assert.deepEqual(created, [
      { name: "Ole", email: "ole@shop.example", phone: "491512345678", projects: ["p1"] },
      { name: "", email: "", phone: "491512345678", projects: ["p1"] },
    ]);
  });

  it("refuses at the field whose text is no mail address or no number with its country code, or with neither", async () => {
    const { deps, created } = depsWith(CHAT);
    assert.deepEqual(await createContact(deps, typed({ name: "Ole" })), {
      ok: false,
      error: "Enter an email address or a WhatsApp number.",
    });
    assert.deepEqual(await createContact(deps, typed({ email: "ole", phone: "+491512345678" })), {
      ok: false,
      field: "email",
      error: "Enter an email address.",
    });
    for (const phone of ["0151 2345678", "+0151 2345678", "+49 151", "+49 151 2345 6789 0123", "+49 151 call me"]) {
      assert.deepEqual(
        await createContact(deps, typed({ phone })),
        { ok: false, field: "phone", error: "Enter the number with its country code, after a + or 00." },
        phone,
      );
    }
    assert.deepEqual(created, []);
  });
});

describe("editing a contact", () => {
  const edit = (...addresses: ContactEdit["addresses"]): ContactEdit => ({ name: " Mira ", company: " Acme ", notes: "", addresses });

  it("hands over the texts trimmed, a number as its digits, with the address each was typed over", async () => {
    const { deps, edited } = depsWith(CHAT);
    const typed = edit({ id: 1, channel: "whatsapp", text: "+49 (151) 234-5678" }, { channel: "mail", text: " mira@home.example " });
    assert.deepEqual(await saveContactEdit(deps, 7, typed), { ok: true });
    assert.deepEqual(edited, [
      {
        name: "Mira",
        company: "Acme",
        notes: "",
        addresses: [
          { id: 1, channel: "whatsapp", text: "491512345678" },
          { id: undefined, channel: "mail", text: "mira@home.example" },
        ],
      },
    ]);
  });

  it("refuses at the address that is none, emptied, or typed twice", async () => {
    const { deps, edited } = depsWith(CHAT);
    const mail = { id: 2, channel: "mail" as const, text: "mira@home.example" };
    for (const [addresses, address, error] of [
      [[mail, { id: 1, channel: "whatsapp", text: "0151 2345678" }], 1, "Enter the number with its country code, after a + or 00."],
      [[{ ...mail, text: " " }], 0, "Enter an email address."],
      [[mail, { ...mail, id: 3, text: "Mira@home.example" }], 1, "The address is typed twice."],
    ] as [ContactEdit["addresses"], number, string][]) {
      assert.deepEqual(await saveContactEdit(deps, 7, edit(...addresses)), { ok: false, address, error });
    }
    assert.deepEqual(edited, []);
  });
});
