import { laneShare } from "../../src/renderer/lanes/use-lanes";
import type { ProjectRef } from "../../src/shared/types/project";
import * as data from "./data";
import { emit, patchTab, play, wait, type Step } from "./mock";

const SHOP: ProjectRef = { projectId: "acme-shop" };
type Pane = "a" | "b" | "c" | "d";
interface Editor {
  path: string;
  diff?: boolean;
  markdownPreview?: string;
  tracked?: { kind: string; number: number };
  contact?: number;
}
interface Layout {
  preset?: string;
  focused?: Pane;
  tabs: [id: string, pane?: Pane, editor?: Editor][];
  active: Partial<Record<Pane, string>>;
}
export interface Scene {
  active?: string;
  right?: string;
  rightWidth?: number;
  leftWidth?: number;
  store?: Record<string, string>;
  layouts?: Record<string, Layout>;
  /** Before the window draws. */
  before?: () => void;
  /** Once it has; `live` is false where nothing is to move. */
  after?: (live: boolean) => Promise<void>;
}
const editor = (path: string, more: Partial<Editor> = {}): Editor => ({ path, ...more });
const click = async (selector: string, text?: string, right = false): Promise<HTMLElement | undefined> => {
  for (let i = 0; i < 40; i++) {
    const found = [...document.querySelectorAll<HTMLElement>(selector)].find(
      (element) =>
        text === undefined || element.textContent?.includes(text) || element.title === text || element.getAttribute("aria-label") === text,
    );
    if (found) {
      const box = found.getBoundingClientRect();
      const at = { bubbles: true, cancelable: true, clientX: box.left + Math.min(box.width / 2, 120), clientY: box.top + box.height / 2 };
      if (right) {
        found.dispatchEvent(new MouseEvent("contextmenu", { ...at, button: 2 }));
      } else {
        found.dispatchEvent(new PointerEvent("pointerdown", at));
        found.dispatchEvent(new MouseEvent("mousedown", at));
        found.dispatchEvent(new MouseEvent("mouseup", at));
        found.click();
      }
      return found;
    }
    await wait(100);
  }
  console.warn("[demo] nothing to click:", selector, text);
  return undefined;
};

const fill = async (placeholder: string, text: string): Promise<void> => {
  const field = document.querySelector<HTMLInputElement>(`input[placeholder="${placeholder}"]`);
  if (!field) {
    return void console.warn("[demo] no field:", placeholder);
  }
  for (let i = 1; i <= text.length; i++) {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, text.slice(0, i));
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await wait(60);
  }
};

const turn = (refKey: string, tabId: string, change: object): void => {
  data.TABS[refKey] = data.TABS[refKey].map((tab) => (tab.tabId === tabId ? { ...tab, ...change } : tab));
};
/** Few on purpose: a mark on every row says nothing in a screenshot. */
function busy(): void {
  turn("acme-shop-search", "s-search", { inTurn: true, waitingAt: data.NOW - 40_000 });
  turn("weather-station", "s-sensor", { inTurn: true });
}

function worktreesBusy(): void {
  data.STATES["acme-shop-gift-cards"].changes = data.GIFT_CHANGES;
  turn("acme-shop-gift-cards", "s-gift", { inTurn: true });
  turn("acme-shop-gift-cards", "s-gift-tests", { inTurn: true });
  turn("acme-shop-search", "s-search", { inTurn: true, waitingAt: data.NOW - 40_000 });
}

function notified(): void {
  turn("acme-shop-search", "s-search", { inTurn: true, waitingAt: data.NOW - 40_000 });
  turn("acme-api", "s-hooks", { finishedAt: data.NOW - 90_000 });
  turn("recipe-box", "s-import", { finishedAt: data.NOW - 200_000 });
}
const NEXT: Step[] = [
  { t: "wait", ms: 1200 },
  { t: "tool", name: "Read", arg: "src/checkout/PaymentForm.tsx", out: ["Read 5 lines"] },
  { t: "wait", ms: 900 },
  {
    t: "diff",
    file: "src/checkout/PaymentForm.tsx",
    note: "Added 2 lines, removed 1 line",
    lines: [
      [3, " ", "export function PaymentForm({ amount }: { amount: number }) {"],
      [4, "-", '  return <button className="pay">Pay {formatPrice(amount)}</button>;'],
      [4, "+", "  const { pay, paying } = usePayment(amount);"],
      [5, "+", '  return <button className="pay" disabled={paying} onClick={pay}>Pay {formatPrice(amount)}</button>;'],
    ],
  },
  { t: "wait", ms: 700 },
  { t: "tool", name: "Bash", arg: "npm test", out: ["✓ 14 files, 87 tests"] },
  { t: "text", text: "The button is disabled while a payment is sent, so a double click pays once. A test covers it." },
];
async function story(live: boolean): Promise<void> {
  if (!live) {
    return;
  }
  await wait(1800);
  void wait(6500).then(() => {
    const session = data.SESSIONS["s-sensor"];
    session.working = undefined;
    patchTab({ projectId: "weather-station" }, "s-sensor", { inTurn: false, finishedAt: Date.now() });
    emit("notice", {
      severity: "info",
      title: "weather-station",
      message: "Calibrate the sensor finished",
      mark: "finished",
      agentId: "claude",
      target: { ref: { projectId: "weather-station" }, tabId: "s-sensor" },
    });
  });
  await play(SHOP, "s-rounding", "While you're at it: a double click on Pay must not pay twice (#86).", NEXT);
}

const TABS: Layout["tabs"] = [["s-rounding"], ["s-review"], ["s-images"]];
export const SCENES: Record<string, Scene> = {
  overview: { right: "git", before: busy, after: story, layouts: { "acme-shop": { tabs: TABS, active: { a: "s-rounding" } } } },
  split: {
    before: busy,
    right: "none",
    after: async (live) => {
      if (live) {
        await wait(1500);
        void play(SHOP, "s-review", "Yes, please.", [
          { t: "wait", ms: 1500 },
          { t: "tool", name: "Edited", arg: "src/checkout/PaymentForm.tsx (+2 -1)" },
          { t: "wait", ms: 900 },
          { t: "tool", name: "Ran", arg: "npm test", out: ["14 files, 87 tests passed"] },
          { t: "text", text: "The button is disabled while a payment is sent." },
        ]);
        await wait(1500);
        void play(SHOP, "s-images", "And the icons?", [
          { t: "wait", ms: 1800 },
          { t: "tool", name: "bash", arg: "ls -la public", out: ["favicon.svg  robots.txt"] },
          { t: "text", text: "They are inlined already, nothing to load there." },
        ]);
      }
    },
    layouts: {
      "acme-shop": {
        preset: "grid2x2",
        tabs: [
          ["s-rounding", "a"],
          ["s-review", "b"],
          ["s-images", "c"],
          ["sh-dev", "d"],
        ],
        active: { a: "s-rounding", b: "s-review", c: "s-images", d: "sh-dev" },
      },
    },
    store: { [`terminals.acme-shop.command`]: "" },
  },
  diff: {
    right: "git",
    rightWidth: 340,
    layouts: {
      "acme-shop": {
        tabs: [...TABS, ["tet:editor:d1", "a", editor("src/cart/totals.ts", { diff: true })]],
        active: { a: "tet:editor:d1" },
      },
    },
  },
  graph: {
    right: "git",
    rightWidth: 440,
    store: { "branches-graph": "true", "branch-tree": "520" },
    layouts: { "acme-shop": { tabs: TABS, active: { a: "s-review" } } },
  },
  commit: {
    right: "git",
    rightWidth: 340,
    layouts: { "acme-shop": { tabs: TABS, active: { a: "s-rounding" } } },
    after: async () => {
      await wait(600);
      await click("[title^='Commit']");
      await wait(700);
      await click("button", "Suggest Message");
    },
  },
  worktrees: {
    active: "acme-shop-gift-cards",
    right: "git",
    rightWidth: 340,
    before: worktreesBusy,
    layouts: {
      "acme-shop-gift-cards": {
        preset: "cols2",
        tabs: [
          ["s-gift", "a"],
          ["s-gift-tests", "b"],
        ],
        active: { a: "s-gift", b: "s-gift-tests" },
      },
    },
  },
  files: {
    right: "files",
    rightWidth: 340,
    layouts: {
      "acme-shop": {
        tabs: [...TABS, ["tet:editor:m1", "a", editor("docs/architecture.md", { markdownPreview: "side" })]],
        active: { a: "tet:editor:m1" },
      },
    },
    after: async () => {
      await wait(800);
      await fill("Search files...", "cartTotals");
    },
  },
  issues: {
    right: "issues",
    rightWidth: 360,
    layouts: {
      "acme-shop": {
        tabs: [...TABS, ["tet:editor:i1", "a", editor("issue-91.md", { tracked: { kind: "issue", number: 91 } })]],
        active: { a: "tet:editor:i1" },
      },
    },
  },
  pulls: {
    right: "change-requests",
    rightWidth: 360,
    layouts: {
      "acme-shop": {
        tabs: [...TABS, ["tet:editor:p1", "a", editor("change-request-93.md", { tracked: { kind: "change-request", number: 93 } })]],
        active: { a: "tet:editor:p1" },
      },
    },
  },
  contacts: {
    right: "contacts",
    rightWidth: 340,
    layouts: {
      "acme-shop": { tabs: [...TABS, ["tet:editor:c1", "a", editor("contact-1.md", { contact: 1 })]], active: { a: "tet:editor:c1" } },
    },
    after: async () => {
      await wait(1200);
      await click(".message-media, button", "[Image]");
    },
  },
  commands: {
    right: "commands",
    layouts: { "acme-shop": { tabs: TABS, active: { a: "s-rounding" } } },
    after: async () => {
      await wait(1500);
      emit("show", { ref: SHOP, tabId: "sh-dev" });
    },
  },
  archive: { right: "archive", layouts: { "acme-shop": { tabs: TABS, active: { a: "s-review" } } } },
  notifications: {
    right: "notifications",
    before: notified,
    layouts: { "acme-shop": { tabs: TABS, active: { a: "s-rounding" } } },
    after: async () => {
      const notice = (
        projectId: string,
        worktree: string | undefined,
        tabId: string,
        agentId: string,
        title: string,
        message: string,
        mark: string,
      ): void =>
        emit("notice", {
          severity: "info",
          title,
          message,
          mark,
          agentId,
          target: { ref: worktree ? { projectId, worktree } : { projectId }, tabId },
        });
      await wait(300);
      notice("recipe-box", undefined, "s-import", "pi", "recipe-box", "Import from Markdown finished", "finished");
      emit("notice", {
        severity: "warning",
        title: "acme-shop",
        message: "The checks of pull request #89 failed",
        opens: { projectId: "acme-shop", tracked: { kind: "change-request", number: 89 } },
      });
      notice("acme-api", undefined, "s-hooks", "claude", "acme-api", "Order webhooks finished", "finished");
      notice(
        "acme-shop",
        "search",
        "s-search",
        "claude",
        "feature/search-suggestions (acme-shop)",
        "Search suggestions is waiting for an answer",
        "waiting",
      );
    },
  },
  sbx: {
    active: "acme-api",
    layouts: { "acme-api": { tabs: [["s-hooks"], ["s-limits"]], active: { a: "s-hooks" } } },
    after: async () => {
      await click("[title='SBX enabled'], [aria-label='SBX enabled']");
      await wait(900);
      await click("button", "Paths");
    },
  },
  settings: {
    layouts: { "acme-shop": { tabs: TABS, active: { a: "s-rounding" } } },
    after: async () => {
      await click("[title^='Settings'], [aria-label^='Settings']");
    },
  },
};

/** The window's storage, in memory: each page starts from its scene, and a sandboxed frame has none. */
export function installStorage(scene: Scene): void {
  const kept = new Map<string, string>();
  const put = (key: string, value: string): void => void kept.set(`tet.layout.${key}`, value);
  put("active-ref", scene.active ?? "acme-shop");
  put("lanes-shown", "projects");
  put("lane-width", String(laneShare(scene.leftWidth ?? 290)));
  put("right-lanes-shown", scene.right ?? "none");
  put("right-lane-width", String(laneShare(scene.rightWidth ?? 320)));
  put("projects-height", "330");
  put("branch-tree", "430");
  Object.entries(scene.store ?? {}).forEach(([key, value]) => put(key, value));
  const layouts: Record<string, Layout> = { ...scene.layouts };
  for (const [refKey, { preset = "single", focused = "a", tabs, active }] of Object.entries(layouts)) {
    put(
      `terminals.${refKey}.layout`,
      JSON.stringify({
        preset,
        focusedPane: focused,
        activeTab: active,
        recent: [],
        commandPane: preset === "grid2x2" ? { "npm run dev": { preset, pane: "d" } } : {},
        tabs: tabs.map(([id, pane = "a", entry]) => ({
          id,
          pane,
          kind: entry ? "editor" : "session",
          ...(entry && { editor: { preview: false, diff: false, markdownPreview: "off", ...entry } }),
        })),
      }),
    );
  }
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
    clear: () => kept.clear(),
    key: (index: number) => [...kept.keys()][index] ?? null,
    get length() {
      return kept.size;
    },
  };
  Object.defineProperty(window, "localStorage", { value: storage, configurable: true });
}
