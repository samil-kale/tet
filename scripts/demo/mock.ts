// The demo's made-up `TETApi`: a change of `TETApi` is made here too.
import type { TETApi } from "../../src/shared/api";
import type { AgentInfo } from "../../src/shared/types/agents";
import { refKeyOf, type ProjectRef } from "../../src/shared/types/project";
import type { FileSearchFile, FileSearchMatch } from "../../src/shared/types/files";
import type { LinkedSession, LinkKind, TabDescriptor } from "../../src/shared/types/terminals";
import { withSettings, type AppSettings } from "../../src/shared/types/settings";
import type { RepositoryState } from "../../src/shared/types/git";
import { resolveTheme } from "../../src/shared/themes";
import { claudeIcon } from "../../src/main/agents/claude/icon";
import { codexIcon } from "../../src/main/agents/codex/icon";
import { piIcon } from "../../src/main/agents/pi/icon";
import { shellIcon } from "../../src/main/agents/shell/icon";
import * as data from "./data";
import { FILES } from "./files";
import { draw, type Item, type Session } from "./tui";

type Listener = (payload: never) => void;
const listeners = new Map<string, Set<Listener>>();
function on(channel: string) {
  return (listener: (payload: never) => void) => {
    const set = listeners.get(channel) ?? new Set();
    listeners.set(channel, set.add(listener));
    return () => void set.delete(listener);
  };
}
export function emit(channel: string, payload: unknown): void {
  listeners.get(channel)?.forEach((listener) => listener(payload as never));
}
export const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const done = { ok: true as const };

const agent = (id: string, icon: AgentInfo["icon"], isAgent: boolean): AgentInfo => ({
  id,
  displayName: id,
  icon,
  hasSessions: isAgent,
  takesPrompt: isAgent,
  shiftEnter: isAgent ? "\x1b\r" : undefined,
  labelsDrops: isAgent,
  clearable: !isAgent,
  sandboxed: isAgent,
});
const AGENTS = [
  agent("claude", claudeIcon, true),
  agent("codex", codexIcon, true),
  agent("pi", piIcon, true),
  agent("shell", shellIcon, false),
];

let settings: AppSettings = {
  general: { colorScheme: "dark", darkTheme: "dark-github", lightTheme: "light-github", backgroundGradient: true, keepAwake: true },
  notifications: { finished: true, waiting: true, idleReminder: false, changeRequestOpened: true, changeRequestFailed: true },
  files: { editorKeybindingPreset: "vscode", excludeGitIgnore: false, compactFolders: true, sortOrder: "default" },
  git: {
    checkNewChanges: true,
    pushOnCommit: false,
    renameBranchOnRemote: false,
    deleteBranchOnRemote: false,
    deleteTagOnRemote: false,
    deleteWorktreeOnRemote: false,
    approveChangeRequest: false,
    autoMergeChangeRequest: false,
    squashChangeRequest: false,
    draftChangeRequest: false,
    deleteSourceBranchChangeRequest: false,
  },
  prompts: {
    texts: {
      commitMessage: "",
      handover: "",
      conflicts: "",
      issue: "",
      changeRequest: "",
      changeRequestTab: "",
      contact: "",
      contactMessage: "",
      contactIssue: "",
    },
    commitSuggesters: [],
  },
  environment: { encryptValues: true },
  contacts: { newSenderDays: 30 },
};

// Tabs and their terminals ------------------------------------------------------------------

interface Term {
  ref: ProjectRef;
  tabId: string;
  cols: number;
  rows: number;
  session?: Session;
  shell?: { lines: string[]; input: string; busy?: boolean };
}
const terms = new Map<string, Term>();
const termKey = (ref: ProjectRef, tabId: string): string => `${refKeyOf(ref)} ${tabId}`;
const tabsOf = (ref: ProjectRef): TabDescriptor[] => (data.TABS[refKeyOf(ref)] ??= []);
const PROMPT = "\x1b[38;2;63;185;80m~\\Projects\\acme-shop\x1b[0m \x1b[38;2;88;166;255mmain\x1b[0m ❯ ";
const DEV = [
  "",
  "\x1b[2m> acme-shop@2.4.0 dev\x1b[0m",
  "\x1b[2m> vite\x1b[0m",
  "",
  "  \x1b[1;32mVITE\x1b[0m \x1b[32mv8.0.3\x1b[0m  \x1b[2mready in\x1b[0m \x1b[1m214\x1b[0m ms",
  "",
  "  \x1b[32m➜\x1b[0m  \x1b[1mLocal\x1b[0m:   \x1b[36mhttp://localhost:\x1b[1m5173\x1b[22m/\x1b[0m",
  "  \x1b[32m➜\x1b[0m  \x1b[2mNetwork: use --host to expose\x1b[0m",
  "",
  "\x1b[2m10:24:07\x1b[0m \x1b[36m[vite]\x1b[0m \x1b[32mhmr update\x1b[0m \x1b[2m/src/cart/CartSummary.tsx\x1b[0m",
  "\x1b[2m10:24:31\x1b[0m \x1b[36m[vite]\x1b[0m \x1b[32mhmr update\x1b[0m \x1b[2m/src/cart/totals.ts\x1b[0m",
  "\x1b[2m10:26:02\x1b[0m \x1b[36m[vite]\x1b[0m \x1b[32mhmr update\x1b[0m \x1b[2m/src/styles/cart.css\x1b[0m",
];
const TESTS = [
  "",
  "\x1b[2m> acme-shop@2.4.0 test\x1b[0m",
  "\x1b[2m> vitest run\x1b[0m",
  "",
  " \x1b[1;30;46m RUN \x1b[0m \x1b[36mv4.1.2\x1b[0m",
  "",
  " \x1b[32m✓\x1b[0m src/cart/totals.test.ts \x1b[2m(2 tests)\x1b[0m \x1b[32m4ms\x1b[0m",
  " \x1b[32m✓\x1b[0m src/checkout/PaymentForm.test.tsx \x1b[2m(9 tests)\x1b[0m \x1b[32m31ms\x1b[0m",
  " \x1b[32m✓\x1b[0m src/products/search.test.ts \x1b[2m(12 tests)\x1b[0m \x1b[32m6ms\x1b[0m",
  "",
  "\x1b[2m Test Files \x1b[0m \x1b[1;32m14 passed\x1b[0m\x1b[2m (14)\x1b[0m",
  "\x1b[2m      Tests \x1b[0m \x1b[1;32m86 passed\x1b[0m\x1b[2m (86)\x1b[0m",
  "\x1b[2m   Duration \x1b[0m 1.42s",
  "",
];

let tick = 0;
function paint(term: Term): void {
  if (term.cols === 0) {
    return;
  }
  if (term.session) {
    emit("output", [{ ref: term.ref, tabId: term.tabId, data: draw(term.session, term.cols, term.rows, tick) }]);
  } else if (term.shell) {
    const { lines, input, busy } = term.shell;
    emit("output", [
      {
        ref: term.ref,
        tabId: term.tabId,
        data: `\x1b[2J\x1b[H${lines.slice(-term.rows + 1).join("\r\n")}\r\n${busy ? "" : PROMPT + input}`,
      },
    ]);
  }
}
setInterval(() => {
  tick++;
  for (const term of terms.values()) {
    if (term.session?.working) {
      paint(term);
    }
  }
}, 160);

function pushTabs(ref: ProjectRef): void {
  emit("tabs", { ref, tabs: tabsOf(ref).map((tab) => ({ ...tab })) });
}
export function patchTab(ref: ProjectRef, tabId: string, change: Partial<TabDescriptor>): void {
  data.TABS[refKeyOf(ref)] = tabsOf(ref).map((tab) => (tab.tabId === tabId ? { ...tab, ...change } : tab));
  pushTabs(ref);
}
function termOf(ref: ProjectRef, tabId: string): Term {
  const key = termKey(ref, tabId);
  let term = terms.get(key);
  if (!term) {
    const tab = tabsOf(ref).find((entry) => entry.tabId === tabId);
    term = { ref, tabId, cols: 0, rows: 0 };
    if (tab?.agentId === "shell") {
      const dev = tab.command === "npm run dev";
      term.shell = { lines: dev ? DEV : [], input: "", busy: dev };
    } else {
      data.SESSIONS[tabId] ??= {
        agent: (tab?.agentId ?? "claude") as Session["agent"],
        path: `~\\Projects\\${ref.projectId}`,
        branch: data.STATES[refKeyOf(ref)]?.head ?? "main",
        items: [],
        input: "",
        ctx: 2,
      };
      term.session = data.SESSIONS[tabId];
    }
    terms.set(key, term);
  }
  return term;
}
export function repaint(ref: ProjectRef, tabId: string): void {
  paint(termOf(ref, tabId));
}

/** One step of a played turn; a text streams in word by word. */
export type Step = Item | { t: "wait"; ms: number };
export async function play(
  ref: ProjectRef,
  tabId: string,
  prompt: string,
  steps: Step[],
  how: { verb?: string; typed?: boolean; after?: Partial<TabDescriptor> } = {},
): Promise<void> {
  const term = termOf(ref, tabId);
  const session = term.session!;
  const show = (): void => paint(term);
  if (how.typed !== false) {
    for (const letter of prompt) {
      session.input += letter;
      show();
      await wait(28);
    }
    await wait(350);
  }
  session.input = "";
  session.items.push({ t: "user", text: prompt });
  session.working = { verb: how.verb ?? (session.agent === "claude" ? "Simmering" : "Working"), since: Date.now() };
  patchTab(ref, tabId, { inTurn: true, finishedAt: undefined, waitingAt: undefined, updatedAt: Date.now() });
  show();
  for (const step of steps) {
    if (step.t === "wait") {
      await wait(step.ms);
    } else if (step.t === "text") {
      const item: Item = { t: "text", text: "" };
      session.items.push(item);
      for (const word of step.text.split(/(?<= )/)) {
        item.text += word;
        show();
        await wait(34);
      }
    } else {
      session.items.push(step);
      show();
      await wait(700);
    }
  }
  session.working = undefined;
  session.ctx += 3;
  show();
  patchTab(ref, tabId, { inTurn: false, finishedAt: Date.now(), ...how.after });
}

const REPLIES: Step[] = [
  { t: "wait", ms: 900 },
  { t: "tool", name: "Read", arg: "src/checkout/PaymentForm.tsx", out: ["Read 5 lines"] },
  { t: "wait", ms: 700 },
  { t: "tool", name: "Bash", arg: "npm test", out: ["✓ 14 files, 86 tests"] },
  { t: "wait", ms: 500 },
  { t: "text", text: "Done. The change is small, the tests pass, and nothing else in the checkout depends on it." },
];

function type(ref: ProjectRef, tabId: string, keys: string): void {
  const term = termOf(ref, tabId);
  if (keys.startsWith("\x1b[") || keys.startsWith("\x1bO")) {
    return;
  }
  const field = term.session ?? term.shell!;
  if (term.session?.working || term.shell?.busy) {
    return;
  }
  if (term.session?.question && keys === "\r") {
    term.session.question = undefined;
    patchTab(ref, tabId, { waitingAt: undefined });
    void play(ref, tabId, "Yes", REPLIES, { typed: false });
    return;
  }
  for (const key of keys.replaceAll("\x1b[200~", "").replaceAll("\x1b[201~", "")) {
    if (key === "\r") {
      const text = field.input.trim();
      field.input = "";
      if (text === "") {
        continue;
      }
      if (term.session) {
        void play(ref, tabId, text, REPLIES, { typed: false });
        return;
      }
      term.shell!.lines = [...term.shell!.lines, PROMPT + text, ...(text === "npm test" ? TESTS : text === "clear" ? [] : [""])];
      if (text === "clear") {
        term.shell!.lines = [];
      }
    } else if (key === "\x7f") {
      field.input = field.input.slice(0, -1);
    } else if (key >= " ") {
      field.input += key;
    }
  }
  paint(term);
}

let nextTab = 1;
function addTab(ref: ProjectRef, agentId: string, title: string, more: Partial<TabDescriptor> = {}): TabDescriptor {
  const tabId = `new-${nextTab++}`;
  const tab: TabDescriptor = {
    tabId,
    agentId,
    title,
    status: "running",
    ...(agentId === "shell" ? {} : { sessionId: tabId, updatedAt: Date.now(), createdAt: Date.now() }),
    ...more,
  };
  data.TABS[refKeyOf(ref)] = [...tabsOf(ref), tab];
  pushTabs(ref);
  return tab;
}
function sendToAgent(ref: ProjectRef, agentId: string, title: string, prompt: string, linked: TabDescriptor["linked"]) {
  const tab = addTab(ref, agentId, title, { linked });
  emit("sessions", ref.projectId);
  void wait(500).then(() => play(ref, tab.tabId, prompt, REPLIES, { typed: false }));
  return Promise.resolve({ ...done, tab });
}
function linkedSessions(projectId: string, kind: LinkKind): Record<number, LinkedSession> {
  const found: Record<number, LinkedSession> = {};
  const project = data.PROJECTS.find((entry) => entry.id === projectId);
  for (const [lists, archived] of [
    [data.TABS, false],
    [data.ARCHIVE, true],
  ] as const) {
    for (const [refKey, tabs] of Object.entries(lists)) {
      if (refKey !== projectId && !refKey.startsWith(`${projectId}-`)) {
        continue;
      }
      const worktree = project?.worktrees.find((entry) => `${projectId}-${entry.key}` === refKey);
      for (const tab of tabs) {
        const number = tab.linked?.[kind];
        if (number !== undefined) {
          found[number] = {
            ref: worktree ? { projectId, worktree: worktree.key } : { projectId },
            worktree: worktree?.branch,
            tabId: tab.tabId,
            agentId: tab.agentId,
            title: tab.title,
            archived,
          };
        }
      }
    }
  }
  return found;
}

// Git ---------------------------------------------------------------------------------------

function git(change: (state: RepositoryState, ...args: never[]) => Partial<RepositoryState> | void, ms = 500) {
  return async (ref: ProjectRef, ...args: unknown[]) => {
    await wait(ms);
    const key = refKeyOf(ref);
    const before = data.STATES[key];
    data.STATES[key] = { ...before, ...change(before, ...(args as never[])) };
    emit("state", { ref, state: data.STATES[key] });
    return done;
  };
}
function commit(state: RepositoryState, message: string, paths?: string[]): Partial<RepositoryState> {
  const id = data.sha(message + Date.now());
  const [head, ...rest] = data.COMMITS;
  data.COMMITS.splice(
    0,
    data.COMMITS.length,
    {
      sha: id,
      parents: [head.sha],
      subject: message.split("\n")[0],
      author: "alex",
      date: Math.floor(Date.now() / 1000),
      refs: [{ name: state.head, kind: "local" }],
      head: true,
    },
    { ...head, head: undefined, refs: head.refs.filter((ref) => ref.kind !== "local") },
    ...rest,
  );
  return { ahead: state.ahead + 1, headCommit: id, changes: paths ? state.changes.filter((entry) => !paths.includes(entry.path)) : [] };
}

function search(query: { text: string; matchCase: boolean; wholeWord: boolean; regex: boolean }): FileSearchFile[] {
  const source = query.regex ? query.text : query.text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(query.wholeWord ? `\\b${source}\\b` : source, query.matchCase ? "g" : "gi");
  return Object.entries(FILES)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .flatMap(([path, file]) => {
      const matches: FileSearchMatch[] = file.now.split("\n").flatMap((line, index) => {
        const indent = line.length - line.trimStart().length;
        return [...line.matchAll(pattern)]
          .filter((match) => match[0] !== "")
          .map((match) => ({
            line: index + 1,
            column: match.index + 1,
            length: match[0].length,
            text: line.trimStart(),
            textColumn: match.index - indent,
          }));
      });
      return matches.length > 0 ? [{ path, matches }] : [];
    });
}
const extra: Record<string, string> = {
  "src/checkout/GiftCardField.tsx": `import { useState } from "react";\nimport { redeem } from "../lib/api";\n\nexport function GiftCardField({ onRedeem }: { onRedeem: (balance: number) => void }) {\n  const [code, setCode] = useState("");\n  return (\n    <form onSubmit={async () => onRedeem(await redeem(code))}>\n      <input value={code} onChange={(event) => setCode(event.target.value)} placeholder="Gift card" />\n      <button>Redeem</button>\n    </form>\n  );\n}\n`,
};
function readFile(ref: ProjectRef, path: string) {
  const file = FILES[path];
  const now = file?.now ?? extra[path] ?? `// ${path}\n`;
  const changed = data.STATES[refKeyOf(ref)].changes.find((entry) => entry.path === path);
  const untracked = changed?.status === "untracked";
  return {
    path,
    content: now,
    mtimeMs: data.NOW,
    binary: false,
    tooLarge: false,
    ...(changed && { head: { content: untracked ? "" : (file?.head ?? now), binary: false, missing: untracked } }),
  };
}

const tracked = (kind: string, number: number) => (kind === "issue" ? data.ISSUES : data.PULLS).find((entry) => entry.number === number);
const matching = <T extends { open: boolean; labels: string[]; title: string; author: string; assignee?: string }>(
  rows: T[],
  filter: { state?: string; labels: string[]; text?: string; author?: string; assignee?: string },
): T[] =>
  rows.filter(
    (row) =>
      (filter.state === undefined || (filter.state === "open") === row.open) &&
      filter.labels.every((label) => row.labels.includes(label)) &&
      row.title.toLowerCase().includes((filter.text ?? "").toLowerCase()) &&
      (!filter.author || row.author === filter.author) &&
      (!filter.assignee || row.assignee === filter.assignee),
  );
const isShop = (projectId: string): boolean => projectId === "acme-shop";
const latestOf = (total: number) => ({ total, updatedAt: data.iso(data.HOUR), checks: "" });
const seen = (shown: number[]) => ({
  since: data.iso(30 * data.DAY),
  shown: Object.fromEntries(shown.map((number) => [number, data.iso(0)])),
  failed: [89],
});
const LABELS = ["bug", "cart", "checkout", "docs", "feature", "performance", "search"];

function pushContacts(id: number): void {
  emit("contacts", { contacts: data.CONTACTS.map((contact) => ({ ...contact })), messages: [id] });
}
function patchContact(id: number, change: object): void {
  const at = data.CONTACTS.findIndex((contact) => contact.id === id);
  data.CONTACTS[at] = { ...data.CONTACTS[at], ...change };
  pushContacts(id);
}

const api = {
  startup: {
    check: async () => ({
      met: true,
      git: { name: "Git", command: "git", installed: true },
      agents: [],
      sbx: { name: "sbx", command: "sbx", installed: true },
      worktrees: true,
    }),
    anyAgentInstalled: async () => true,
    quit: () => {},
  },
  app: {
    info: async () => ({ version: "0.32.0", electron: "45.0.0", chromium: "152", node: "24", os: "win32 x64" }),
    reportNotice: () => {},
    restart: () => location.reload(),
    drawn: () => {},
  },
  sbx: {
    status: async () => ({ installed: true, signedIn: true, policyInitialized: true, blockers: [] }),
    signedInUser: async () => "acme-demo",
    accounts: async () => [{ id: "docker", user: "acme-demo" }],
    getSettings: async () => ({
      enabled: true,
      ports: [
        { host: "3000", container: "3000" },
        { host: "5433", container: "5432" },
      ],
      paths: [
        { path: "C:\\Users\\alex\\Projects\\acme-shared", access: "ro" },
        { path: "C:\\Users\\alex\\fixtures\\orders.json", access: "rw" },
      ],
      hosts: ["registry.npmjs.org", "*.example.com", "api.example.com:443"],
      environment: ["DATABASE_URL", "WEBHOOK_SECRET"],
      mcp: [],
      setup: ["apt-get update", "apt-get install -y postgresql-client"],
    }),
    stored: async () => ({
      environment: ["DATABASE_URL", "WEBHOOK_SECRET"],
      skills: { skills: "ro", instructions: "ro" },
      accountHost: undefined,
    }),
    projectAccountHost: async () => "github.com",
    skillsSources: async () => [
      {
        agentId: "claude",
        displayName: "claude",
        own: {
          skills: [{ host: "C:\\Users\\alex\\.claude\\skills", target: "/home/agent/.claude/skills" }],
          instructions: [{ host: "C:\\Users\\alex\\.claude\\CLAUDE.md", target: "/home/agent/.claude/CLAUDE.md" }],
        },
        skillsTargets: ["/home/agent/.claude/skills"],
      },
    ],
    mcpRegistered: async () => [],
    problems: async () => ({}),
    saveSettings: async () => ({ ...done, problems: {} }),
    cancelSetup: () => {},
    initPolicy: async () => true,
  },
  settings: {
    get: async () => settings,
    patch: async (edits: object) => {
      settings = withSettings(settings, edits);
      const dark = settings.general.colorScheme !== "light";
      emit("theme", resolveTheme(dark ? settings.general.darkTheme : settings.general.lightTheme).id);
      emit("gradient", settings.general.backgroundGradient);
    },
  },
  projects: {
    list: async () => data.PROJECTS,
    pickDirectory: async () => null,
    pickFile: async () => null,
    directoryToRemember: async (directory: string) => directory,
    addWorktree: async (projectId: string, branch: string) => {
      await wait(900);
      const index = data.PROJECTS.findIndex((entry) => entry.id === projectId);
      const project = data.PROJECTS[index];
      const key = branch.replace(/^.*\//, "").replace(/[^a-z0-9]+/gi, "-");
      const path = `C:\\Users\\alex\\.tet\\projects\\${projectId}\\worktrees\\${key}`;
      data.PROJECTS[index] = { ...project, worktrees: [...project.worktrees, { path, branch, key }] };
      const ref = { projectId, worktree: key };
      const base = data.STATES[projectId];
      const worktrees = [...base.worktrees, { path, branch, key, base: "main", isRepository: false, current: false }];
      data.STATES[refKeyOf(ref)] = {
        ...base,
        head: branch,
        upstream: undefined,
        ahead: 0,
        behind: 0,
        changes: [],
        worktrees: worktrees.map((entry) => ({ ...entry, current: entry.key === key })),
      };
      data.STATES[projectId] = { ...base, worktrees, localBranches: [...base.localBranches, branch] };
      emit("projects", { projects: [...data.PROJECTS], added: [ref], show: ref });
      emit("state", { ref, state: data.STATES[refKeyOf(ref)] });
      emit("state", { ref: { projectId }, state: data.STATES[projectId] });
      pushTabs(ref);
      return { ...done, project: data.PROJECTS[index], worktree: key };
    },
    onChanged: on("projects"),
  },
  providers: {
    accounts: async () => [{ id: "gh", provider: "github", host: "github.com", user: "alex" }],
    repositories: async () => ({
      repositories: ["acme-shop", "acme-api", "acme-docs", "weather-station"].map((name) => ({
        fullName: `acme-demo/${name}`,
        name,
        cloneUrl: `https://github.com/acme-demo/${name}.git`,
      })),
    }),
    cachedRepositories: async () => undefined,
  },
  issues: {
    list: async (projectId: string, filter: never) => ({
      items: isShop(projectId) ? matching(data.ISSUES, filter) : [],
      seen: seen([88, 82, 79, 75]),
      latest: latestOf(isShop(projectId) ? data.ISSUES.length : 0),
      tracker: { provider: "github", url: "https://github.com/acme-demo/acme-shop", confidentialIssues: false },
    }),
    latest: async (projectId: string) => ({ latest: latestOf(isShop(projectId) ? data.ISSUES.length : 0) }),
    filterOptions: async () => ({ labels: LABELS, people: data.PEOPLE.map((name) => ({ name })) }),
    hasTracker: async () => true,
    saveUpload: async () => ({ upload: false }),
  },
  changeRequests: {
    list: async (projectId: string, filter: never) => ({
      items: isShop(projectId) ? matching(data.PULLS, filter) : [],
      seen: seen([93, 85, 89]),
      latest: latestOf(isShop(projectId) ? data.PULLS.length : 0),
      kind: data.PULL,
    }),
    latest: async (projectId: string) => ({ latest: latestOf(isShop(projectId) ? data.PULLS.length : 0) }),
    filterOptions: async () => ({ labels: LABELS, people: data.PEOPLE.map((name) => ({ name })) }),
  },
  tracked: {
    offered: async () => ({ issue: true, "change-request": true }),
    read: async (_: string, ref: { kind: string; number: number }) => ({ detail: tracked(ref.kind, ref.number), markdown: "" }),
    image: async () => null,
    comment: async (_: string, ref: { kind: string; number: number }, body: string) => {
      const found = tracked(ref.kind, ref.number)!;
      found.comments = [...found.comments, { id: `c${Date.now()}`, author: "alex", createdAt: new Date().toISOString(), body }];
      return done;
    },
    fieldOptions: async (_: string, __: unknown, field: string) => ({
      options: (field === "labels" ? LABELS : field === "assignees" || field === "reviewers" ? data.PEOPLE : ["2.5", "2.6"]).map(
        (name) => ({ name }),
      ),
    }),
    markSeen: async () => {},
    markAllSeen: async () => ({ ...done, seen: { since: data.iso(0), shown: {}, failed: [] } }),
    sendToAgent: (ref: ProjectRef, what: { kind: "issue" | "change-request"; number: number }, agentId: string) => {
      const found = tracked(what.kind, what.number)!;
      return sendToAgent(
        ref,
        agentId,
        found.title,
        `Work on ${what.kind === "issue" ? "issue" : "pull request"} #${what.number}: ${found.title}`,
        { [what.kind]: what.number },
      );
    },
    sessions: async (projectId: string, kind: LinkKind) => ({ sessions: linkedSessions(projectId, kind) }),
    onSessionsChanged: on("sessions"),
  },
  env: { list: async () => data.PROFILES, onChanged: on("env"), onRequest: on("env-request"), onWithdrawn: on("env-withdrawn") },
  repository: {
    state: async (ref: ProjectRef) => data.STATES[refKeyOf(ref)],
    refresh: async () => {},
    checkout: git((_, target: { name: string }) => ({ head: target.name, ahead: 0 })),
    fetch: git(() => {}, 1400),
    pull: git(() => ({ behind: 0 }), 1400),
    push: git(() => ({ ahead: 0 }), 1600),
    createBranch: git((state, name: string) => ({ head: name, upstream: undefined, localBranches: [...state.localBranches, name] })),
    commitRefusal: async () => undefined,
    commitAll: git((state, message: string) => commit(state, message)),
    commitPaths: git((state, message: string, paths: string[]) => commit(state, message, paths)),
    suggestCommitMessage: async () => {
      await wait(1600);
      return { value: "cart: add up totals in whole cents" };
    },
    cancelSuggestion: () => {},
    changeRequestTarget: async () => ({ kind: data.PULL, into: "main", branches: ["main"] }),
    findChangeRequest: async () => done,
    changeRequestPeople: async () => ({ ...done, people: data.PEOPLE.map((name) => ({ name })), assignee: "alex", reviewer: "mira" }),
    suggestChangeRequest: async () => {
      await wait(1600);
      return { value: "Pay with a gift card\n\nA gift card can cover the whole order or a part of it; the rest is paid by card." };
    },
    createChangeRequest: async () => {
      await wait(1200);
      return { ...done, number: 94, url: "https://github.com/acme-demo/acme-shop/pull/94" };
    },
    stashPush: git((state, message: string) => ({
      changes: [],
      stashes: [{ ref: "stash@{0}", sha: data.sha(message), message: `On ${state.head}: ${message}` }, ...state.stashes],
    })),
    discard: git((state, paths: string[]) => ({ changes: state.changes.filter((entry) => !paths.includes(entry.path)) })),
    listExplorer: async (ref: ProjectRef) => ({
      files: ref.projectId === "acme-shop" ? Object.keys(FILES) : ["README.md", "package.json", "src/index.ts"],
      emptyDirs: [],
      compactFolders: true,
      sortOrder: "default",
    }),
    searchFiles: async (_: ProjectRef, query: never) => {
      try {
        return { files: search(query), truncated: false };
      } catch (error) {
        return { files: [], truncated: false, error: String(error) };
      }
    },
    readFile: async (ref: ProjectRef, path: string) => readFile(ref, path),
    log: async (_: ProjectRef, limit: number, query?: { text: string; field: string }, skip = 0) =>
      data.COMMITS.filter(
        (entry) => !query || (query.field === "author" ? entry.author : entry.subject).toLowerCase().includes(query.text.toLowerCase()),
      ).slice(skip, skip + limit),
    commitFiles: async () => [
      { path: "src/cart/CartSummary.tsx", status: "modified" },
      { path: "src/styles/cart.css", status: "modified" },
    ],
    readCommitFile: async (_: ProjectRef, __: string, ___: string, path: string) => ({
      original: { content: FILES[path]?.head ?? "", binary: false, missing: false },
      modified: { content: FILES[path]?.now ?? "", binary: false, missing: false },
    }),
    writeFile: async (_: ProjectRef, path: string, content: string) => {
      FILES[path] = { ...FILES[path], now: content };
      return { ...done, mtimeMs: Date.now() };
    },
    onState: on("state"),
    onFilesChanged: on("files"),
    watchFiles: async () => {},
    onFileChanged: on("file"),
    reportEditor: () => {},
    reportActiveEditor: () => {},
    onEditorContentRequest: on("editor-content"),
    onOpenEditor: on("editor"),
  },
  commands: {
    list: async (projectId: string) => data.COMMANDS[projectId] ?? [],
    save: async (projectId: string, commands: never[]) => {
      data.COMMANDS[projectId] = commands;
      emit("commands", { projectId, commands });
      return done;
    },
    run: async (ref: ProjectRef, command: { command: string; name?: string }) => {
      const open = tabsOf(ref).find((tab) => tab.command === command.command);
      if (open) {
        return open;
      }
      const tab = addTab(ref, "shell", command.name ?? command.command, { savedCommand: true, command: command.command });
      const { shell } = termOf(ref, tab.tabId);
      shell!.busy = true;
      const lines =
        command.command === "npm run dev"
          ? DEV
          : command.command === "npm test"
            ? TESTS
            : ["", `\x1b[2m> acme-shop@2.4.0 ${command.command.replace(/^npm (run )?/, "")}\x1b[0m`, "", "\x1b[32m✓\x1b[0m done", ""];
      void (async () => {
        for (const line of lines) {
          await wait(110);
          shell!.lines = [...shell!.lines, line];
          repaint(ref, tab.tabId);
        }
      })();
      return tab;
    },
    onChanged: on("commands"),
  },
  tabs: {
    list: async (ref: ProjectRef) => tabsOf(ref),
    create: async (ref: ProjectRef, agentId: string) => addTab(ref, agentId, ""),
    restore: () => {},
    close: async (ref: ProjectRef, ids: string[]) => {
      data.TABS[refKeyOf(ref)] = tabsOf(ref).filter((tab) => !ids.includes(tab.tabId));
      pushTabs(ref);
    },
    archive: async (ref: ProjectRef, ids: string[]) => {
      const key = refKeyOf(ref);
      data.ARCHIVE[key] = [...tabsOf(ref).filter((tab) => ids.includes(tab.tabId)), ...(data.ARCHIVE[key] ?? [])];
      data.TABS[key] = tabsOf(ref).filter((tab) => !ids.includes(tab.tabId));
      pushTabs(ref);
      emit("archive", { ref, tabs: data.ARCHIVE[key] });
      emit("sessions", ref.projectId);
    },
    rename: async (ref: ProjectRef, tabId: string, title: string) => {
      patchTab(ref, tabId, { title });
      return done;
    },
    handOver: (ref: ProjectRef, tabId: string, agentId: string) =>
      sendToAgent(
        ref,
        agentId,
        tabsOf(ref).find((tab) => tab.tabId === tabId)?.title ?? "",
        "Take over this session and go on where it stopped.",
        undefined,
      ),
    resolveConflicts: (ref: ProjectRef, agentId: string) =>
      sendToAgent(ref, agentId, "Resolve the conflicts", "Resolve the conflicts in this working tree.", undefined),
    restart: async () => {},
    seen: (ref: ProjectRef, tabId: string) => {
      const tab = tabsOf(ref).find((entry) => entry.tabId === tabId);
      if (tab?.finishedAt) {
        patchTab(ref, tabId, { finishedAt: undefined });
      }
    },
    reportOnScreen: () => {},
    input: type,
    ackOutput: () => {},
    resize: (ref: ProjectRef, tabId: string, cols: number, rows: number) => {
      const term = termOf(ref, tabId);
      term.cols = cols;
      term.rows = rows;
      setTimeout(() => paint(term));
    },
    onTabs: on("tabs"),
    onOutput: on("output"),
    onStatus: on("status"),
    onStartupProgress: on("starting"),
    onShow: on("show"),
    onTextRequest: on("text"),
    starting: async (ref: ProjectRef) => {
      setTimeout(() => emit("starting", { ref, show: false }), 700);
      return true;
    },
  },
  archive: {
    list: async (ref: ProjectRef) => data.ARCHIVE[refKeyOf(ref)] ?? [],
    reopen: async (ref: ProjectRef, tabId: string) => {
      const key = refKeyOf(ref);
      const tab = data.ARCHIVE[key].find((entry) => entry.tabId === tabId)!;
      data.ARCHIVE[key] = data.ARCHIVE[key].filter((entry) => entry !== tab);
      data.TABS[key] = [...tabsOf(ref), tab];
      pushTabs(ref);
      emit("archive", { ref, tabs: data.ARCHIVE[key] });
      return done;
    },
    delete: async (ref: ProjectRef, tabId: string) => {
      const key = refKeyOf(ref);
      data.ARCHIVE[key] = data.ARCHIVE[key].filter((entry) => entry.tabId !== tabId);
      emit("archive", { ref, tabs: data.ARCHIVE[key] });
      return done;
    },
    onChanged: on("archive"),
  },
  contacts: {
    list: async () => data.CONTACTS,
    onChanged: on("contacts"),
    messages: async (id: number) => ({ messages: data.MESSAGES[id] ?? [], more: false }),
    markSeen: (id: number) => {
      if (data.CONTACTS.find((contact) => contact.id === id)?.unread) {
        patchContact(id, { unread: false });
      }
    },
    setDone: async (id: number, messageId: string, value: boolean) => {
      data.MESSAGES[id] = data.MESSAGES[id].map((message) =>
        message.id === messageId ? { ...message, done: value || undefined } : message,
      );
      pushContacts(id);
      return done;
    },
    send: async (id: number, message: { channel: string; addressId: number; text: string; subject?: string }) => {
      const at = Date.now();
      const base = { id: `${message.addressId}:s${at}`, at, fromMe: true, text: message.text, addressId: message.addressId };
      data.MESSAGES[id] = [
        ...(data.MESSAGES[id] ?? []),
        message.channel === "whatsapp"
          ? { ...base, channel: "whatsapp" }
          : {
              ...base,
              channel: "mail",
              subject: message.subject ?? "",
              from: { name: "Alex", email: "alex@example.com" },
              to: [],
              cc: [],
              attachments: [],
            },
      ];
      patchContact(id, { last: { channel: message.channel, at, fromMe: true, text: message.text } });
      return done;
    },
    addNote: async (id: number, note: { text: string }) => {
      data.MESSAGES[id] = [
        ...(data.MESSAGES[id] ?? []),
        { id: `note:${Date.now()}`, at: Date.now(), fromMe: true, channel: "note", text: note.text, attachments: [] },
      ];
      patchContact(id, { openNotes: 1 });
      return done;
    },
    react: async (id: number, messageId: string, emoji: string) => {
      data.MESSAGES[id] = data.MESSAGES[id].map((message) =>
        message.id === messageId ? ({ ...message, reactions: { own: emoji || undefined } } as typeof message) : message,
      );
      pushContacts(id);
      return done;
    },
    sendToAgent: (ref: ProjectRef, id: number, _: string | undefined, agentId: string) =>
      sendToAgent(
        ref,
        agentId,
        `Answer ${data.CONTACTS.find((contact) => contact.id === id)!.name}`,
        "Read the conversation and find out what the customer needs.",
        { contact: id },
      ),
    createIssue: (ref: ProjectRef, _: number, __: string, agentId: string) =>
      sendToAgent(ref, agentId, "Create an issue", "Make an issue of this message.", undefined),
    media: async (_: number, messageId: string) =>
      data.MEDIA[messageId] ? { ...done, dataUrl: data.MEDIA[messageId] } : { ok: false, error: "gone" },
    picture: async (addressId: number) =>
      data.face(data.CONTACTS.find((contact) => contact.addresses.some((address) => address.id === addressId))?.name ?? "?"),
  },
  whatsapp: {
    status: async () => ({ state: "linked", connected: true, account: { phone: "15550100100", name: "Alex", device: "TET" } }),
    onStatus: on("whatsapp"),
    cancelLink: () => {},
  },
  mail: {
    status: async () => ({
      state: "signedIn",
      connected: true,
      folders: ["INBOX", "Sent"],
      account: { email: "alex@example.com", host: "imap.example.com", port: 993, smtpHost: "smtp.example.com", smtpPort: 465 },
    }),
    onStatus: on("mail"),
  },
  agents: {
    list: async () => AGENTS,
    askable: async () => ["claude", "codex", "pi"],
    askModels: async () => ({ models: [{ id: "haiku" }, { id: "sonnet" }, { id: "opus" }] }),
  },
  drops: {
    pathOf: (file: File) => file.name,
    writeDrop: async (_: ProjectRef, __: string, name: string) => name,
    clipboardImage: async () => null,
    handPaths: async (_: ProjectRef, __: string, paths: string[]) => paths,
  },
  shell: {
    openUrl: async () => {},
    fetchImage: async (url: string) => (url.startsWith("avatar:") ? data.face(url.slice(7)) : null),
    openFile: async () => null,
  },
  onNotice: on("notice"),
  onNoticeProgress: on("progress"),
  initialTheme: "dark-github",
  onTheme: on("theme"),
  waylandSession: false,
  initialBackgroundGradient: true,
  onBackgroundGradient: on("gradient"),
};

/** What a view asks that the demo has no story for is answered as done, after a moment. */
function withFallback<T extends object>(group: T, name: string): T {
  return new Proxy(group, {
    get: (target, key) => {
      if (key in target || typeof key === "symbol") {
        return Reflect.get(target, key) as unknown;
      }
      return async () => {
        console.info(`[demo] ${name}.${key}`);
        await wait(300);
        return { ok: true, problems: {}, homesToApply: [] };
      };
    },
  });
}
export function installApi(): void {
  const wrapped = Object.fromEntries(
    Object.entries(api).map(([name, group]) => [name, typeof group === "object" ? withFallback(group, name) : group]),
  );
  Object.assign(window, { tet: wrapped as unknown as TETApi });
}
