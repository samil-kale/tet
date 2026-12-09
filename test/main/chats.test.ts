import * as assert from "node:assert/strict";
import { describe, it } from "node:test";
import { chatMessageMarkdown, sendChatToAgent, updateChatContact, type ChatDeps } from "../../src/main/chats";
import type { AgentChat } from "../../src/main/whatsapp/protocol";
import type { AgentId } from "../../src/shared/types/agents";
import type { ChatContact, ChatContactChange, ChatMessage } from "../../src/shared/types/chats";
import type { Project, ProjectRef } from "../../src/shared/types/project";
import { PROMPT_IDS, type PromptTexts } from "../../src/shared/types/settings";
import type { LinkRef, TabDescriptor } from "../../src/shared/types/terminals";

/** chats.ts with WhatsApp, the store and the tab managers faked: what an agent is handed of a contact's
 *  message, and which session a contact keeps in a project. */

const PROJECT: Project = { id: "p1", path: "/repo", name: "repo", worktrees: [], sandboxed: false, envProfile: "standard" };
const REF: ProjectRef = { projectId: "p1" };

const CONTACT: ChatContact = {
  id: 7,
  name: "Mira",
  whatsappName: "Mira K.",
  phone: "4915112345678",
  company: "Acme",
  notes: "Prefers short answers.",
  projects: ["p1"],
  unread: false,
};

function message(id: string, hour: number, fields: Partial<ChatMessage> = {}): ChatMessage {
  return { id, at: new Date(2026, 9, 1, hour, 5).getTime(), fromMe: false, text: `text of ${id}`, ...fields };
}

const CHAT: AgentChat = {
  contact: CONTACT,
  messages: [message("a", 9), message("b", 10, { fromMe: true, text: "We look into it" }), message("c", 11, { media: { kind: "image" } })],
  mediaPath: "/data/whatsapp/media/7/c.jpg",
};

interface Made {
  agentId: AgentId;
  file: { name: string; content: string; prompt: string; attachments?: string[] };
}

/** One repository with `tabs` on its strip; WhatsApp answers `chat` and keeps `contacts`. */
function depsWith(
  chat: AgentChat,
  tabs: TabDescriptor[] = [],
  contacts: ChatContact[] = [CONTACT],
): {
  deps: ChatDeps;
  made: Made[];
  links: LinkRef[];
  forgotten: { projectId: string; link: LinkRef }[];
  updates: ChatContactChange[];
} {
  const made: Made[] = [];
  const links: LinkRef[] = [];
  const forgotten: { projectId: string; link: LinkRef }[] = [];
  const updates: ChatContactChange[] = [];
  const manager = {
    at: { ref: REF },
    snapshot: () => tabs,
    archivedSnapshot: () => [],
    createTabOnFile: (agentId: AgentId, file: Made["file"]) => {
      made.push({ agentId, file });
      return { tabId: "new", agentId, title: "", status: "running" };
    },
    link: (_tabId: string, link: LinkRef) => links.push(link),
  };
  const texts = Object.fromEntries(PROMPT_IDS.map((id) => [id, ""])) as PromptTexts;
  const deps = {
    settings: { get: () => ({ prompts: { texts } }) },
    store: { get: (id: string) => (id === PROJECT.id ? PROJECT : undefined) },
    tabManagers: {
      get: () => manager,
      forProject: () => [manager],
      forgetLink: (projectId: string, link: LinkRef) => forgotten.push({ projectId, link }),
    },
    whatsapp: {
      agentChat: async () => chat,
      contacts: async () => contacts,
      updateContact: async (_id: number, change: ChatContactChange) => {
        updates.push(change);
      },
    },
  } as unknown as ChatDeps;
  return { deps, made, links, forgotten, updates };
}

describe("chatMessageMarkdown", () => {
  it("says who the contact is, then the day up to the message sent, which is marked, without the number", () => {
    const text = chatMessageMarkdown(CHAT);
    assert.match(text, /^# WhatsApp: Mira/);
    assert.match(text, /WhatsApp name: Mira K\./);
    assert.match(text, /Company: Acme/);
    assert.match(text, /## Notes\n\nPrefers short answers\./);
    assert.match(text, /\*\*Mira\*\*, 09:05:\n> text of a/);
    assert.match(text, /\*\*You\*\*, 10:05:\n> We look into it/);
    assert.match(text, /\*\*Mira\*\*, 11:05 — the message sent to you:\n> \[Image\] \(attached\)\n> text of c/);
    assert.doesNotMatch(text, /4915112345678/);
  });
});

describe("sendChatToAgent", () => {
  it("opens a tab on the message's file with its media attached, and links the contact", async () => {
    const { deps, made, links } = depsWith(CHAT);
    const result = await sendChatToAgent(deps, REF, 7, "c", "claude");
    assert.equal(result.ok, true);
    assert.equal(made.length, 1);
    assert.equal(made[0].file.name, "chat-7.md");
    assert.deepEqual(made[0].file.attachments, [CHAT.mediaPath]);
    assert.match(made[0].file.prompt, /The file:$/);
    assert.deepEqual(links, [{ kind: "chat", number: 7 }]);
  });

  it("refuses a contact not in the project", async () => {
    const { deps, made } = depsWith({ ...CHAT, contact: { ...CONTACT, projects: ["p2"] } });
    const result = await sendChatToAgent(deps, REF, 7, "c", "claude");
    assert.deepEqual(result, { ok: false, error: "The contact is not in this project" });
    assert.equal(made.length, 0);
  });

  it("refuses a contact with a session in the project", async () => {
    const linked: TabDescriptor = { tabId: "t1", agentId: "claude", title: "", status: "running", linked: { chat: 7 } };
    const { deps, made } = depsWith(CHAT, [linked]);
    const result = await sendChatToAgent(deps, REF, 7, "c", "claude");
    assert.deepEqual(result, { ok: false, error: "The contact has a session already" });
    assert.equal(made.length, 0);
  });
});

describe("updateChatContact", () => {
  it("takes the contact's session off a project it leaves, and only there", async () => {
    const { deps, forgotten, updates } = depsWith(CHAT, [], [{ ...CONTACT, projects: ["p1", "p2"] }]);
    await updateChatContact(deps, 7, { projects: ["p2", "p3"] });
    assert.deepEqual(updates, [{ projects: ["p2", "p3"] }]);
    assert.deepEqual(forgotten, [{ projectId: "p1", link: { kind: "chat", number: 7 } }]);
  });

  it("forgets nothing for a change that leaves the projects", async () => {
    const { deps, forgotten } = depsWith(CHAT);
    await updateChatContact(deps, 7, { notes: "New" });
    assert.deepEqual(forgotten, []);
  });
});
