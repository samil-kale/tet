// What the demo shows: only made-up projects, people and addresses, never the user's.
import { EMPTY_REPOSITORY_STATE, type GraphCommit, type RepositoryState } from "../../src/shared/types/git";
import type { Project, ProjectCommand } from "../../src/shared/types/project";
import type { ChangeRequestDetail, TrackedDetail, TrackedField } from "../../src/shared/types/providers";
import type { Contact, ContactMessage } from "../../src/shared/types/contacts";
import type { TabDescriptor } from "../../src/shared/types/terminals";
import type { EnvProfile } from "../../src/shared/types/environment";
import { SHOP_CHANGES } from "./files";
import type { Session } from "./tui";

export const NOW = Date.now();
export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;
export const iso = (ago: number): string => new Date(NOW - ago).toISOString();
export const sha = (seed: string): string => {
  let out = "";
  let h = 2166136261;
  for (let i = 0; out.length < 40; i++) {
    for (const c of seed + i) {
      h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
    }
    out += h.toString(16).padStart(8, "0");
  }
  return out.slice(0, 40);
};

const ROOT = "C:\\Users\\alex\\Projects";
const project = (id: string, extra: Partial<Project> = {}): Project => ({
  id,
  name: id,
  path: `${ROOT}\\${id}`,
  worktrees: [],
  sandboxed: false,
  envProfile: "default",
  ...extra,
});
const tree = (id: string, key: string): string => `C:\\Users\\alex\\.tet\\projects\\${id}\\worktrees\\${key}`;

export const PROJECTS: Project[] = [
  project("acme-shop", {
    worktrees: [
      { path: tree("acme-shop", "gift-cards"), branch: "feature/gift-cards", key: "gift-cards" },
      { path: tree("acme-shop", "search"), branch: "feature/search-suggestions", key: "search" },
    ],
  }),
  project("acme-api", { sandboxed: true }),
  project("weather-station"),
  project("recipe-box"),
  project("pixel-garden"),
];

const url = (name: string): string => `https://github.com/acme-demo/${name}.git`;
function state(id: string, head: string, more: Partial<RepositoryState> = {}): RepositoryState {
  const found = PROJECTS.find((entry) => entry.id === id)!;
  return {
    ...EMPTY_REPOSITORY_STATE,
    head,
    headCommit: sha(id + head),
    upstream: { name: head, remote: "origin" },
    localBranches: [head],
    branchUpstreams: { [head]: { remote: "origin", branch: head } },
    remotes: [{ name: "origin", branches: ["main"], mergedBranches: [], url: url(id) }],
    defaultBranch: { name: "main" },
    worktrees: [{ path: found.path, branch: head, isRepository: true, current: true }],
    ...more,
  };
}
const shopTrees = (current: string): RepositoryState["worktrees"] => [
  { path: PROJECTS[0].path, branch: "main", isRepository: true, current: current === "" },
  ...PROJECTS[0].worktrees.map((worktree) => ({ ...worktree, base: "main", isRepository: false, current: worktree.key === current })),
];
const shopRefs: Partial<RepositoryState> = {
  localBranches: ["main", "chore/update-deps", "feature/gift-cards", "feature/search-suggestions", "fix/empty-cart"],
  mergedBranches: ["fix/empty-cart"],
  branchTrack: { "chore/update-deps": { ahead: 0, behind: 3 }, "feature/gift-cards": { ahead: 2, behind: 0 } },
  branchUpstreams: Object.fromEntries(
    ["main", "chore/update-deps", "feature/gift-cards"].map((branch) => [branch, { remote: "origin", branch }]),
  ),
  remotes: [
    {
      name: "origin",
      branches: ["main", "chore/update-deps", "feature/gift-cards", "feature/wishlist"],
      mergedBranches: [],
      url: url("acme-shop"),
    },
  ],
  tags: ["v2.4.0", "v2.3.1", "v2.3.0"],
  stashes: [{ ref: "stash@{0}", sha: sha("stash"), message: "On main: checkout animation, not ready" }],
};
/** Set by the worktrees scene alone: elsewhere they would only mark the project's row. */
export const GIFT_CHANGES: RepositoryState["changes"] = [
  { path: "src/checkout/GiftCardField.tsx", status: "untracked" },
  { path: "src/checkout/PaymentForm.tsx", status: "modified" },
  { path: "src/lib/api.ts", status: "modified" },
];
export const STATES: Record<string, RepositoryState> = {
  "acme-shop": state("acme-shop", "main", { ...shopRefs, ahead: 1, worktrees: shopTrees(""), changes: SHOP_CHANGES }),
  "acme-shop-gift-cards": state("acme-shop", "feature/gift-cards", {
    ...shopRefs,
    ahead: 2,
    worktrees: shopTrees("gift-cards"),
  }),
  "acme-shop-search": state("acme-shop", "feature/search-suggestions", {
    ...shopRefs,
    upstream: undefined,
    worktrees: shopTrees("search"),
  }),
  "acme-api": state("acme-api", "main", { localBranches: ["main", "feature/webhooks"] }),
  "weather-station": state("weather-station", "main", { behind: 2 }),
  "recipe-box": state("recipe-box", "main"),
  "pixel-garden": state("pixel-garden", "main"),
};

const log: [string, string, string, number, string[], GraphCommit["refs"]?][] = [
  ["c20", "cart: show free shipping as such", "alex", 2 * HOUR, ["c19"], [{ name: "main", kind: "local" }]],
  [
    "c19",
    "Merge pull request #87 from acme-demo/fix/empty-cart",
    "mira",
    5 * HOUR,
    ["c17", "c18"],
    [{ name: "origin/main", kind: "remote" }],
  ],
  ["c18", "cart: empty state links back to the products", "jonas", 8 * HOUR, ["c16"], [{ name: "fix/empty-cart", kind: "local" }]],
  ["c17", "products: lazy load the images of the grid", "mira", DAY, ["c16"]],
  ["c16", "release 2.4.0", "alex", 2 * DAY, ["c15"], [{ name: "v2.4.0", kind: "tag" }]],
  ["c15", "Merge pull request #84 from acme-demo/feature/express-checkout", "alex", 2 * DAY + 3 * HOUR, ["c12", "c14"]],
  ["c14", "checkout: remember the last address", "lena", 3 * DAY, ["c13"]],
  ["c13", "checkout: one page instead of three steps", "lena", 4 * DAY, ["c11"]],
  ["c12", "i18n: prices formatted by the visitor's locale", "jonas", 4 * DAY + HOUR, ["c11"]],
  ["c11", "ci: run the tests on every push", "alex", 6 * DAY, ["c10"]],
  ["c10", "products: search ignores case and spaces", "mira", 7 * DAY, ["c9"]],
  ["c9", "release 2.3.1", "alex", 9 * DAY, ["c8"], [{ name: "v2.3.1", kind: "tag" }]],
  ["c8", "store: carts survive a reload", "jonas", 10 * DAY, ["c7"]],
  ["c7", "styles: dark mode", "lena", 12 * DAY, ["c6"]],
  ["c6", "release 2.3.0", "alex", 15 * DAY, [], [{ name: "v2.3.0", kind: "tag" }]],
];
export const COMMITS: GraphCommit[] = log.map(([id, subject, author, ago, parents, refs], index) => ({
  sha: sha(id),
  parents: parents.map(sha),
  subject,
  author,
  date: Math.floor((NOW - ago) / 1000),
  refs: refs ?? [],
  ...(index === 0 ? { head: true as const } : {}),
}));

export const COMMANDS: Record<string, ProjectCommand[]> = {
  "acme-shop": [
    { command: "npm run dev", name: "Dev server", color: "green" },
    { command: "npm test", name: "Tests", color: "yellow" },
    { command: "npm run test:e2e", name: "End-to-end tests", color: "yellow" },
    { command: "npm run lint" },
    { command: "npm run build", name: "Production build", color: "blue" },
    { command: "docker compose up", name: "Local services", color: "cyan" },
    { command: "npm run deploy:staging", name: "Deploy to staging", color: "magenta" },
    { command: "npm run db:reset", name: "Reset the database", color: "red" },
  ],
};
export const PROFILES: EnvProfile[] = [
  {
    id: "default",
    name: "Default",
    isDefault: true,
    projects: ["acme-shop", "weather-station", "recipe-box", "pixel-garden"],
    variables: [{ name: "NPM_TOKEN", overridesMachine: false }],
  },
];

const tab = (tabId: string, agentId: string, title: string, ago: number, more: Partial<TabDescriptor> = {}): TabDescriptor => ({
  tabId,
  agentId,
  title,
  status: "running",
  ...(agentId === "shell" ? {} : { sessionId: tabId, updatedAt: NOW - ago, createdAt: NOW - ago - HOUR }),
  ...more,
});
export const TABS: Record<string, TabDescriptor[]> = {
  "acme-shop": [
    tab("s-rounding", "claude", "Fix cart rounding", 0, { linked: { issue: 91, "change-request": 93 } }),
    tab("s-review", "codex", "Review checkout flow", 12 * MIN),
    tab("s-images", "pi", "Speed up product images", 40 * MIN),
    tab("sh-dev", "shell", "Dev server", 0, { savedCommand: true, command: "npm run dev" }),
  ],
  "acme-shop-gift-cards": [
    tab("s-gift", "claude", "Gift cards at checkout", 3 * MIN, { linked: { issue: 88 } }),
    tab("s-gift-tests", "codex", "Tests for gift cards", 9 * MIN),
  ],
  "acme-shop-search": [tab("s-search", "claude", "Search suggestions", 5 * MIN)],
  "acme-api": [
    tab("s-hooks", "claude", "Order webhooks", 2 * MIN, { sandboxed: true }),
    tab("s-limits", "codex", "Rate limits", HOUR, { sandboxed: true }),
  ],
  "weather-station": [tab("s-sensor", "claude", "Calibrate the sensor", 4 * MIN)],
  "recipe-box": [tab("s-import", "pi", "Import from Markdown", 20 * MIN)],
  "pixel-garden": [tab("s-sprites", "codex", "Animate the sprites", 7 * MIN)],
};
export const ARCHIVE: Record<string, TabDescriptor[]> = {
  "acme-shop": [
    tab("a-1", "claude", "Dark mode for the shop", 12 * DAY, { linked: { issue: 71 } }),
    tab("a-2", "codex", "Migrate to Vite", 15 * DAY),
    tab("a-3", "claude", "One page checkout", 4 * DAY, { linked: { "change-request": 84 } }),
    tab("a-4", "pi", "Locale-aware prices", 5 * DAY),
    tab("a-5", "claude", "Release 2.4.0", 2 * DAY),
    tab("a-6", "codex", "Find the slow query", 8 * DAY),
  ],
};

const P = "~\\Projects\\";
export const SESSIONS: Record<string, Session> = {
  "s-rounding": {
    agent: "claude",
    path: `${P}acme-shop`,
    branch: "main",
    input: "",
    ctx: 18,
    items: [
      { t: "user", text: "The cart total is off by a cent for some orders. Find out why, fix it and add a test. See #91." },
      { t: "text", text: "I'll look at how the totals are added up first." },
      { t: "tool", name: "Read", arg: "src/cart/totals.ts", out: ["Read 25 lines"] },
      {
        t: "tool",
        name: "Bash",
        arg: "npm test -- totals",
        out: ["✗ adds up prices without float dust", "  expected 0.30000000000000004 to be 0.3"],
      },
      {
        t: "text",
        text: "Found it: prices are added up as floats, so `0.1 + 0.2` never becomes `0.3`. I'll sum whole cents and convert once at the end.",
      },
      {
        t: "diff",
        file: "src/cart/totals.ts",
        note: "Added 9 lines, removed 6 lines",
        lines: [
          [9, " ", "export function cartTotals(lines: CartLine[], discounts: Discount[] = []): Totals {"],
          [10, "-", "  const subtotal = lines.reduce((sum, line) => sum + line.price * line.quantity, 0);"],
          [10, "+", "  const subtotal = lines.reduce((sum, line) => sum + toCents(line.price) * line.quantity, 0);"],
          [11, "+", "  const discount = discounts.reduce((sum, entry) => sum + Math.round(subtotal * entry.percent), 0);"],
          [12, "+", "  const shipping = subtotal >= FREE_SHIPPING_FROM ? 0 : SHIPPING;"],
        ],
      },
      { t: "tool", name: "Bash", arg: "npm test", out: ["✓ src/cart/totals.test.ts (2 tests) 4ms", "Test Files  14 passed (14)"] },
      {
        t: "text",
        text: "The totals are exact now, and all 14 test files pass.\n\n- `money.ts` converts between euros and cents\n- `totals.ts` adds up whole cents only\n- Free shipping starts **at** 50.00, as the terms say, not above it",
      },
    ],
  },
  "s-review": {
    agent: "codex",
    path: `${P}acme-shop`,
    branch: "main",
    input: "",
    ctx: 24,
    items: [
      { t: "user", text: "Review the checkout flow. Anything that breaks on slow connections?" },
      { t: "tool", name: "Explored", arg: "src/checkout", out: ["Read CheckoutPage.tsx, PaymentForm.tsx, AddressForm.tsx"] },
      {
        t: "text",
        text: "Two things stand out:\n\n1. `PaymentForm` stays clickable while a payment is sent, so a double click pays twice.\n2. The address is lost when the request times out.\n\nI'd fix the first one right away. Shall I?",
      },
    ],
  },
  "s-images": {
    agent: "pi",
    path: `${P}acme-shop`,
    branch: "main",
    input: "",
    ctx: 9,
    items: [
      { t: "user", text: "Product images load too slowly on the grid." },
      { t: "tool", name: "read", arg: "src/products/ProductGrid.tsx" },
      { t: "tool", name: "bash", arg: "npm run build", out: ["dist/assets/index.js  182 kB │ gzip: 58 kB", "✓ built in 1.94s"] },
      { t: "text", text: "Images below the fold are lazy now, and each one is requested at the size it is shown in." },
    ],
  },
  "s-gift": {
    agent: "claude",
    path: "~\\.tet\\projects\\acme-shop\\worktrees\\gift-cards",
    branch: "feature/gift-cards",
    input: "",
    ctx: 31,
    items: [
      { t: "user", text: "Let customers pay with a gift card at checkout, also for a part of the total." },
      { t: "tool", name: "Read", arg: "src/checkout/PaymentForm.tsx", out: ["Read 48 lines"] },
      { t: "tool", name: "Write", arg: "src/checkout/GiftCardField.tsx", out: ["Wrote 36 lines"] },
      { t: "text", text: "The field is in place. Next I connect it to the API and take the balance off the total." },
    ],
    working: { verb: "Wiring", since: NOW - 47_000 },
  },
  "s-gift-tests": {
    agent: "codex",
    path: "~\\.tet\\projects\\acme-shop\\worktrees\\gift-cards",
    branch: "feature/gift-cards",
    input: "",
    ctx: 12,
    items: [
      { t: "user", text: "Write tests for gift cards that cover less than the total." },
      { t: "tool", name: "Ran", arg: "npm test -- gift", out: ["✓ pays the rest by card", "✓ refuses an empty gift card"] },
    ],
    working: { verb: "Working", since: NOW - 21_000 },
  },
  "s-search": {
    agent: "claude",
    path: "~\\.tet\\projects\\acme-shop\\worktrees\\search",
    branch: "feature/search-suggestions",
    input: "",
    ctx: 14,
    items: [
      { t: "user", text: "Suggest products while typing in the search." },
      { t: "tool", name: "Read", arg: "src/products/search.ts", out: ["Read 3 lines"] },
      { t: "text", text: "Suggestions need a request per keystroke, so I want to debounce them." },
    ],
    question: {
      title: "Bash command",
      lines: ["npm install use-debounce", dimmed("Add the debounce hook")],
      ask: "Do you want to proceed?",
      options: ["Yes", "Yes, and don't ask again for npm install", "No"],
    },
  },
  "s-hooks": {
    agent: "claude",
    path: "/home/agent/acme-api",
    branch: "main",
    input: "",
    ctx: 22,
    sandboxed: true,
    items: [
      { t: "user", text: "Send a webhook for every new order." },
      { t: "tool", name: "Read", arg: "src/routes/orders.ts", out: ["Read 112 lines"] },
      { t: "tool", name: "Bash", arg: "npm test -- webhooks", out: ["✓ signs the payload", "✓ retries three times"] },
      { t: "text", text: "Every new order now sends a signed `order.created` webhook, retried up to three times." },
    ],
  },
  "s-limits": {
    agent: "codex",
    path: "/home/agent/acme-api",
    branch: "main",
    input: "",
    ctx: 8,
    items: [
      { t: "user", text: "Limit the public endpoints to 60 requests a minute." },
      { t: "text", text: "Done. Requests past the limit get a `429` with `Retry-After`." },
    ],
  },
  "s-sensor": {
    agent: "claude",
    path: `${P}weather-station`,
    branch: "main",
    input: "",
    ctx: 11,
    items: [
      { t: "user", text: "The humidity reads 4% too high. Add a calibration offset." },
      { t: "tool", name: "Update", arg: "firmware/sensor.py", out: ["Added 6 lines"] },
    ],
    working: { verb: "Calibrating", since: NOW - 12_000 },
  },
  "s-import": {
    agent: "pi",
    path: `${P}recipe-box`,
    branch: "main",
    input: "",
    ctx: 6,
    items: [
      { t: "user", text: "Import recipes from Markdown files." },
      { t: "text", text: "Recipes import from Markdown now, front matter included." },
    ],
  },
  "s-sprites": {
    agent: "codex",
    path: `${P}pixel-garden`,
    branch: "main",
    input: "",
    ctx: 19,
    items: [
      { t: "user", text: "Animate the flowers in the wind." },
      { t: "tool", name: "Edited", arg: "src/garden.ts (+42 -8)" },
      { t: "text", text: "The flowers sway now, each at its own pace." },
    ],
  },
};
function dimmed(text: string): string {
  return `\x1b[38;2;125;133;144m${text}\x1b[39m`;
}

export const PEOPLE = ["alex", "mira", "jonas", "lena"];
const FACE: Record<string, [string, string]> = {
  alex: ["#1f6feb", "A"],
  mira: ["#a371f7", "M"],
  jonas: ["#2da44e", "J"],
  lena: ["#db6d28", "L"],
};
export function face(name: string): string {
  const [color, letter] = FACE[name] ?? ["#6e7681", name.charAt(0).toUpperCase()];
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" fill="${color}"/><text x="20" y="27" font-family="Inter,sans-serif" font-size="20" font-weight="600" fill="#fff" text-anchor="middle">${letter}</text></svg>`)}`;
}
export const AVATARS = Object.fromEntries(PEOPLE.map((name) => [name, `avatar:${name}`]));

const pick = (
  id: string,
  name: string,
  value: string[],
  shown: "text" | "people" | "labels" | "issues",
  several = false,
  editable = true,
): TrackedField => ({ id, name, editable, kind: "pick", value, several, shown });
function issue(
  number: number,
  title: string,
  author: string,
  assignee: string | undefined,
  labels: string[],
  updated: number,
  body = "",
  more: Partial<TrackedDetail> = {},
): TrackedDetail {
  return {
    number,
    title,
    url: `https://github.com/acme-demo/acme-shop/issues/${number}`,
    open: true,
    author,
    assignee,
    labels,
    avatars: AVATARS,
    createdAt: iso(updated + 2 * DAY),
    updatedAt: iso(updated),
    provider: "github",
    description: body,
    comments: [],
    events: [],
    viewer: "alex",
    fields: [
      pick("assignees", "Assignees", assignee ? [assignee] : [], "people", true),
      pick("labels", "Labels", labels, "labels", true),
      pick("type", "Type", [labels.includes("bug") ? "Bug" : "Feature"], "text"),
      pick("milestone", "Milestone", ["2.5"], "text"),
      pick("participants", "Participants", [...new Set([author, ...(assignee ? [assignee] : [])])], "people", true, false),
    ],
    ...more,
  };
}
export const ISSUES: TrackedDetail[] = [
  issue(
    91,
    "Cart total is off by a cent",
    "mira",
    "alex",
    ["bug", "cart"],
    2 * HOUR,
    "Some orders are charged **one cent** more than the cart shows.\n\n### Steps to reproduce\n\n1. Put three mugs for 0.10 € into the cart\n2. Open the checkout\n\n| | Expected | Shown |\n| --- | --- | --- |\n| Subtotal | 0.30 € | 0.30000000000000004 € |\n\n### To do\n\n- [x] Find out where it is added up\n- [ ] Add up whole cents in `cart/totals.ts`\n- [ ] Cover it with a test",
    {
      comments: [
        { id: "n1", author: "jonas", createdAt: iso(26 * HOUR), body: "Seen in two orders this week. Both had a discount code." },
        {
          id: "n2",
          author: "alex",
          createdAt: iso(2 * HOUR),
          body: "It is the float addition in `cartTotals`. An agent is on it, a pull request follows.",
        },
      ],
      events: [
        { kind: "labeled", actor: "mira", createdAt: iso(2 * DAY + HOUR), label: "bug" },
        { kind: "assigned", actor: "mira", createdAt: iso(27 * HOUR), login: "alex" },
        { kind: "milestoned", actor: "alex", createdAt: iso(3 * HOUR), milestone: "2.5" },
      ],
    },
  ),
  issue(90, "Suggest products while typing", "lena", "mira", ["feature", "search"], 6 * HOUR, "Start suggesting after the second letter."),
  issue(88, "Pay with a gift card", "jonas", "alex", ["feature", "checkout"], 9 * HOUR, "A gift card may cover only a part of the total."),
  issue(
    86,
    "Double click pays twice",
    "lena",
    undefined,
    ["bug", "checkout"],
    20 * HOUR,
    "The pay button stays clickable while the payment is sent.",
  ),
  issue(82, "Wishlist for signed-in customers", "mira", "lena", ["feature"], 3 * DAY),
  issue(79, "Product images are too large on phones", "jonas", "jonas", ["performance"], 4 * DAY),
  issue(75, "Update the shipping terms", "lena", undefined, ["docs"], 6 * DAY),
];

export const PULL = { noun: "pull request", prefix: "#", checks: "checks", selfApproval: false, deletesSourceBranch: false };
type Checks = ChangeRequestDetail["checks"];
function pull(
  number: number,
  title: string,
  author: string,
  head: string,
  checks: Checks,
  updated: number,
  more: Partial<ChangeRequestDetail> = {},
  status: Partial<ChangeRequestDetail["status"]> = {},
): ChangeRequestDetail {
  return {
    ...issue(number, title, author, author, [], updated),
    url: `https://github.com/acme-demo/acme-shop/pull/${number}`,
    fields: [
      pick("reviewers", "Reviewers", ["mira"], "people", true),
      pick("assignees", "Assignees", [author], "people", true),
      pick("labels", "Labels", [], "labels", true),
      pick("milestone", "Milestone", ["2.5"], "text"),
    ],
    state: "open",
    draft: false,
    checks,
    headSha: sha(head),
    kind: PULL,
    ownIssues: true,
    reviewThreads: [],
    status: {
      checks: [],
      blockers: [],
      conflicts: false,
      autoMerge: false,
      autoMergeable: false,
      reviewers: [],
      head,
      base: "main",
      commits: 2,
      additions: 40,
      deletions: 8,
      ...status,
    },
    ...more,
  };
}
export const PULLS: ChangeRequestDetail[] = [
  pull(
    93,
    "Add up the cart in whole cents",
    "alex",
    "fix/cart-rounding",
    "passed",
    HOUR,
    {
      labels: ["bug", "cart"],
      description:
        "Prices were added up as floats, so some totals were off by a cent. They are summed in whole cents now and converted once at the end.\n\n- `money.ts` converts between euros and cents\n- Free shipping starts at 50.00, as the terms say\n\nCloses #91",
      fields: [
        pick("reviewers", "Reviewers", ["mira", "jonas"], "people", true),
        pick("assignees", "Assignees", ["alex"], "people", true),
        pick("labels", "Labels", ["bug", "cart"], "labels", true),
        pick("milestone", "Milestone", ["2.5"], "text"),
        pick("issues", "Linked issues", ["#91 Cart total is off by a cent"], "issues", true),
      ],
      comments: [{ id: "p1", author: "mira", createdAt: iso(50 * MIN), body: "Nice, and the test covers the very order from the issue." }],
      events: [
        { kind: "review-requested", actor: "alex", createdAt: iso(70 * MIN), login: "mira" },
        { kind: "reviewed", actor: "mira", createdAt: iso(52 * MIN), review: "approved" },
        { kind: "pushed", actor: "alex", createdAt: iso(45 * MIN), commits: 1 },
      ],
      reviewThreads: [
        {
          id: "t1",
          path: "src/cart/totals.ts",
          line: 13,
          resolved: false,
          comments: [
            {
              id: "t1a",
              author: "jonas",
              createdAt: iso(48 * MIN),
              body: "Could `FREE_SHIPPING_FROM` come from the shop's settings one day?",
            },
            { id: "t1b", author: "alex", createdAt: iso(44 * MIN), body: "Good idea, I'll open an issue for it." },
          ],
        },
      ],
    },
    {
      checks: [
        { name: "test", state: "passed", detail: "14 files, 86 tests", required: true },
        { name: "lint", state: "passed", required: true },
        { name: "build", state: "passed", detail: "1.9 s", required: true },
        { name: "e2e", state: "passed", detail: "chromium, firefox" },
      ],
      reviewers: [
        { login: "mira", state: "approved" },
        { login: "jonas", state: "requested" },
      ],
      commits: 3,
      additions: 48,
      deletions: 14,
    },
  ),
  pull(92, "Suggest products while typing", "mira", "feature/search-suggestions", "running", 3 * HOUR, {
    draft: true,
    labels: ["feature"],
  }),
  pull(89, "Update the dependencies", "jonas", "chore/update-deps", "failed", 7 * HOUR, { labels: ["chore"] }),
  pull(85, "Wishlist", "lena", "feature/wishlist", "passed", 2 * DAY, { labels: ["feature"] }),
];

const shop = ["acme-shop"];
const wa = (id: number, phone: string, label: string) => ({ id, channel: "whatsapp" as const, phone, label, picture: NOW });
const mail = (id: number, email: string, label: string) => ({ id, channel: "mail" as const, email, label });
export const CONTACTS: Contact[] = [
  {
    id: 1,
    name: "Nora Lindqvist",
    company: "Lindqvist Ceramics",
    notes: "Sells her mugs through the shop. Prefers WhatsApp.",
    fields: [
      { key: "Customer", value: "C-1042" },
      { key: "Plan", value: "Seller" },
    ],
    projects: shop,
    addresses: [wa(11, "15550100142", "Nora"), mail(12, "nora@example.com", "Nora Lindqvist")],
    last: { channel: "whatsapp", at: NOW - 9 * MIN, fromMe: false, text: "The total says 24.31, but it should be 24.30" },
    unread: true,
    openNotes: 1,
  },
  {
    id: 2,
    name: "Ben Okafor",
    company: "Okafor Coffee",
    notes: "",
    fields: [],
    projects: shop,
    addresses: [mail(21, "ben@example.com", "Ben Okafor")],
    last: { channel: "mail", at: NOW - 2 * HOUR, fromMe: false, text: "Invoice for November" },
    unread: true,
  },
  {
    id: 3,
    name: "Yuki Tanaka",
    company: "",
    notes: "",
    fields: [],
    projects: shop,
    addresses: [wa(31, "15550100177", "Yuki")],
    last: { channel: "whatsapp", at: NOW - 5 * HOUR, fromMe: true, text: "It's live, have a look!" },
    unread: false,
  },
  {
    id: 4,
    name: "Clara Weiss",
    company: "Weiss Design",
    notes: "",
    fields: [],
    projects: shop,
    addresses: [mail(41, "clara@example.com", "Clara Weiss")],
    last: { channel: "mail", at: NOW - 26 * HOUR, fromMe: false, text: "New icons for the shop" },
    unread: false,
  },
  {
    id: 5,
    name: "Mateo Rojas",
    company: "",
    notes: "",
    fields: [],
    projects: shop,
    addresses: [wa(51, "15550100163", "Mateo")],
    last: { channel: "whatsapp", at: NOW - 3 * DAY, fromMe: false, text: "", media: "voice" },
    unread: false,
  },
];
const receipt = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="360" height="220" font-family="Inter,sans-serif"><rect width="360" height="220" fill="#fff"/><text x="24" y="40" font-size="18" font-weight="700" fill="#1f2328">Your cart</text><g font-size="14" fill="#1f2328"><text x="24" y="78">3 × Mug, speckled</text><text x="336" y="78" text-anchor="end">19.40 €</text><text x="24" y="106">Shipping</text><text x="336" y="106" text-anchor="end">4.90 €</text></g><path d="M24 128h312" stroke="#d0d7de"/><text x="24" y="160" font-size="16" font-weight="700" fill="#1f2328">Total</text><rect x="262" y="140" width="82" height="30" rx="6" fill="none" stroke="#cf222e" stroke-width="3"/><text x="336" y="160" font-size="16" font-weight="700" fill="#1f2328" text-anchor="end">24.31 €</text></svg>')}`;
export const MEDIA: Record<string, string> = { "11:m4": receipt };
export const MESSAGES: Record<number, ContactMessage[]> = {
  1: [
    {
      id: "12:m1",
      at: NOW - 27 * HOUR,
      fromMe: false,
      channel: "mail",
      addressId: 12,
      subject: "New mugs for the shop",
      from: { name: "Nora Lindqvist", email: "nora@example.com" },
      to: [{ name: "Alex", email: "alex@example.com" }],
      cc: [],
      text: "Hi Alex,\n\nthe speckled mugs are out of the kiln. Pictures and prices are attached.\nCould you put them online this week?\n\nBest,\nNora",
      attachments: [{ part: "2", fileName: "mugs-2026.pdf", mimetype: "application/pdf", size: 1_840_000 }],
      done: true,
    },
    {
      id: "11:m2",
      at: NOW - 25 * HOUR,
      fromMe: true,
      channel: "whatsapp",
      addressId: 11,
      text: "They are online, and they look great!",
      reactions: { contact: "❤️" },
    },
    { id: "11:m3", at: NOW - 11 * MIN, fromMe: false, channel: "whatsapp", addressId: 11, text: "Hi Alex, a customer just sent me this" },
    {
      id: "11:m4",
      at: NOW - 10 * MIN,
      fromMe: false,
      channel: "whatsapp",
      addressId: 11,
      text: "",
      media: { kind: "image", mimetype: "image/png", size: 84_000 },
    },
    {
      id: "11:m5",
      at: NOW - 9 * MIN,
      fromMe: false,
      channel: "whatsapp",
      addressId: 11,
      text: "The total says 24.31, but it should be 24.30",
    },
    { id: "note:1", at: NOW - 6 * MIN, fromMe: true, channel: "note", text: "Same as #91. Tell her once the fix is out.", attachments: [] },
  ],
};
