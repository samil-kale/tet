import * as assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { before, describe, it } from "node:test";
import { DEFAULT_THEME_IDS } from "../src/shared/themes";
import { ROOT } from "./helpers";

/** eslint.config.mjs: the layers, the process borders and the rules AGENTS.md states, each held by
 *  an import or call it lets through and one it refuses. */

const RESTRICTING = [
  "no-restricted-imports",
  "@typescript-eslint/no-restricted-imports",
  "no-restricted-syntax",
  "no-restricted-properties",
  "no-restricted-globals",
] as const;

type Rule = (typeof RESTRICTING)[number];

/** A file as it would lie in src/, what it holds, and the rule refusing it (null: none may). */
type Probe = [file: string, code: string, refusedBy: Rule | null];

const IMPORTS: Probe[] = [
  // src/main's layers.
  ["src/main/util/x.ts", 'import "./process";', null],
  ["src/main/util/x.ts", 'import "../store/settings";', "no-restricted-imports"],
  ["src/main/store/x.ts", 'import "../util/process";', null],
  ["src/main/store/x.ts", 'import "../git/git-client";', "no-restricted-imports"],
  ["src/main/sbx/x.ts", 'import "../agents";', null],
  ["src/main/git/x.ts", 'import "../agents";', "no-restricted-imports"],
  ["src/main/agents/claude/x.ts", 'import "../../terminals/pty";', "no-restricted-imports"],
  ["src/main/ctl/x.ts", 'import "../terminals/pty";', null],
  ["src/main/terminals/x.ts", 'import "../ctl/ctl-verb";', "no-restricted-imports"],
  ["src/main/ctl/x.ts", 'import "../window";', "no-restricted-imports"],
  ["src/main/window.ts", 'import "./projects";', null],
  // The services beneath the wiring, each reaching only the ones it lists.
  ["src/main/change-requests/x.ts", 'import "../issues";', null],
  ["src/main/change-requests/x.ts", 'import "../window";', "no-restricted-imports"],
  ["src/main/projects.ts", 'import "./ipc";', "no-restricted-imports"],
  ["src/main/tracked.ts", 'import "./change-requests/tracker";', null],
  ["src/main/issues.ts", 'import "./tracked";', "no-restricted-imports"],
  ["src/main/contact-sessions.ts", 'import "./tracked";', null],
  ["src/main/contact-sessions.ts", 'import "./contacts/contacts";', null],
  ["src/main/contact-sessions.ts", 'import "./issues";', "no-restricted-imports"],
  ["src/main/contacts/x.ts", 'import "../git/git-client";', "no-restricted-imports"],
  // Within an area's folder a file named as an area is the area's own, at any depth; leaving it counts.
  ["src/main/providers/github/x.ts", 'import "./issues";', null],
  ["src/main/providers/github/x.ts", 'import "../issues";', null],
  ["src/main/providers/x.ts", 'import "./issues";', null],
  ["src/main/providers/github/x.ts", 'import "../../issues";', "no-restricted-imports"],
  ["src/main/providers/x.ts", 'import "../issues";', "no-restricted-imports"],
  ["src/main/providers/github/x.ts", 'import "../../../main/issues";', "no-restricted-imports"],
  // A detour through the process's own folder reaches the same area.
  ["src/main/ctl/x.ts", 'import "../../main/terminals/pty";', null],
  ["src/main/terminals/x.ts", 'import "../../main/ctl/ctl-verb";', "no-restricted-imports"],
  ["src/main/util/x.ts", 'import "../../../src/main/store/settings";', "no-restricted-imports"],
  // An agent's own folder: from outside agents/, beside the registry, from another agent's.
  ["src/main/ipc/x.ts", 'import "../agents/agent-path";', null],
  ["src/main/ipc/x.ts", 'import "../agents/claude";', "no-restricted-imports"],
  ["src/main/ipc/x.ts", 'import "../../main/agents/claude";', "no-restricted-imports"],
  ["src/main/agents/index.ts", 'import "./claude";', null],
  ["src/main/agents/system-prompt.ts", 'import "./agent-path";', null],
  ["src/main/agents/system-prompt.ts", 'import "./claude/hooks";', "no-restricted-imports"],
  ["src/main/agents/claude/x.ts", 'import "./hooks";', null],
  ["src/main/agents/claude/x.ts", 'import "../transcript";', null],
  ["src/main/agents/claude/x.ts", 'import "../codex/cli";', "no-restricted-imports"],
  // src/renderer's layers.
  ["src/renderer/ui/x.ts", 'import "../platform";', null],
  ["src/renderer/ui/x.ts", 'import "../tabs/pane-layout";', "no-restricted-imports"],
  ["src/renderer/editor/x.ts", 'import "../tabs/terminal-views";', "no-restricted-imports"],
  ["src/renderer/tabs/links/x.ts", 'import "../../editor/editor-tab";', null],
  ["src/renderer/git/x.ts", 'import "../lanes/files/explorer-tree";', "no-restricted-imports"],
  ["src/renderer/lanes/files/x.ts", 'import "../../git/run-action";', null],
  ["src/renderer/lanes/files/x.ts", 'import "./explorer-tree";', null],
  // Whichever way it is reached.
  ["src/renderer/lanes/files/x.ts", 'import "../projects/ProjectList";', "no-restricted-imports"],
  ["src/renderer/lanes/git/x.ts", 'import "../../lanes/files/explorer-tree";', "no-restricted-imports"],
  ["src/renderer/dialogs/x.ts", 'import "../lanes/projects/ProjectList";', "no-restricted-imports"],
  ["src/renderer/platform.ts", 'import "./App";', "no-restricted-imports"],
  ["src/renderer/lanes/files/x.ts", 'import "../../../renderer/git/run-action";', null],
  ["src/renderer/ui/x.ts", 'import "../../renderer/git/run-action";', "no-restricted-imports"],
  // The process borders.
  ["src/main/ipc/x.ts", 'import "../../shared/ctl";', null],
  ["src/main/ipc/x.ts", 'import "../../renderer/App";', "no-restricted-imports"],
  ["src/renderer/App.tsx", 'import "../main/main";', "no-restricted-imports"],
  ["src/preload/x.ts", 'import "../main/main";', "no-restricted-imports"],
  // Code running outside electron's main process.
  ["src/main/git/git.ts", 'import "../util/linked-git-dir";', null],
  ["src/main/git/git.ts", 'import "../util/process";', "no-restricted-imports"],
  ["src/main/git/explorer-host.ts", 'import "../util/utility-host";', null],
  ["src/main/git/explorer-read.ts", 'import "electron";', "no-restricted-imports"],
  // In git.ts's bundle, so in its process.
  ["src/main/git/odf-text.ts", 'import "electron";', "no-restricted-imports"],
  ["src/shared/x.ts", 'import "electron";', "no-restricted-imports"],
  ["src/shared/types/x.ts", 'import "../errors";', null],
  ["src/shared/types/x.ts", 'import "../../main/main";', "no-restricted-imports"],
  // The renderer runs without node.
  ["src/renderer/ui/x.ts", 'import "node:fs";', "no-restricted-imports"],
  ["src/renderer/ui/x.ts", 'import "fs/promises";', "no-restricted-imports"],
  ["src/renderer/ui/x.ts", 'import "./paths";', null],
  // Every spawn from a listed spawn site, none through a shell.
  ["src/main/ipc/x.ts", 'import { exec } from "node:child_process";', "@typescript-eslint/no-restricted-imports"],
  ["src/main/util/process.ts", 'import { execSync } from "child_process";', "@typescript-eslint/no-restricted-imports"],
  ["src/main/ipc/x.ts", 'import { spawn } from "node:child_process";', "@typescript-eslint/no-restricted-imports"],
  ["src/main/ipc/x.ts", 'import * as childProcess from "node:child_process";', "@typescript-eslint/no-restricted-imports"],
  ["src/main/util/process.ts", 'import { execFile, spawn } from "node:child_process";', null],
  ["src/main/sbx/x.ts", 'import type { ChildProcess } from "node:child_process";', null],
  ["src/main/ipc/x.ts", 'import * as pty from "node-pty";', "@typescript-eslint/no-restricted-imports"],
  ["src/main/terminals/pty.ts", 'import * as pty from "node-pty";', null],
  ["src/main/terminals/x.ts", 'import type { IPty } from "node-pty";', null],
];

const CALLS: Probe[] = [
  // IPC only through the typed wrappers.
  ["src/main/ipc/x.ts", 'import { ipcMain } from "electron";\nipcMain.handle("a", () => 1);', "no-restricted-syntax"],
  ["src/main/ipc/channels.ts", 'import { ipcMain } from "electron";\nipcMain.handle("a", () => 1);', null],
  [
    "src/main/projects.ts",
    'import type { BrowserWindow } from "electron";\ndeclare const w: BrowserWindow;\nw.webContents.send("x");',
    "no-restricted-syntax",
  ],
  ["src/main/window.ts", 'import type { BrowserWindow } from "electron";\ndeclare const w: BrowserWindow;\nw.webContents.send("x");', null],
  // Every spawn through resolveCommand.
  ["src/main/x/x.ts", 'import { spawn } from "node:child_process";\nspawn("a", [], { shell: true });', "no-restricted-syntax"],
  ["src/preload/x.ts", "export const api = { shell: { open: () => 1 } };", null],
  // The platform is asked in two places only.
  ["src/main/util/x.ts", "export const p = process.platform;", "no-restricted-properties"],
  ["src/main/util/host-platform.ts", "export const p = process.platform;", null],
  ["src/renderer/ui/x.ts", "export const p = navigator.platform;", "no-restricted-properties"],
  ["test/main/x.test.ts", "export const p = process.platform;", "no-restricted-properties"],
  // The platform's id is compared only where the Platform is picked and by the installer's test.
  ["src/main/util/x.ts", 'export const a = (id: string) => id === "win32";', "no-restricted-syntax"],
  [
    "src/main/util/x.ts",
    'export const a = (id: string) => { switch (id) { case "darwin": return 1; } return 0; };',
    "no-restricted-syntax",
  ],
  ["src/shared/platform.ts", 'export const a = (id: string) => id === "win32";', null],
  ["src/renderer/platform.ts", 'export const a = "win32";', null],
  ["test/main/x.test.ts", 'export const a = (id: string) => "linux" !== id;', "no-restricted-syntax"],
  ["test/e2e/install.test.ts", 'export const a = (id: string) => id === "linux";', null],
  // No code outside agents/ names an agent but the shell; user-facing text may.
  ["src/main/ipc/x.ts", 'export const a = (id: string) => id === "claude";', "no-restricted-syntax"],
  [
    "src/renderer/ui/x.ts",
    'export const a = (id: string) => { switch (id) { case "codex": return 1; } return 0; };',
    "no-restricted-syntax",
  ],
  ["src/main/ipc/x.ts", 'export const a = (id: string) => id === "shell";', null],
  ["src/main/ipc/x.ts", 'export const a = "Ask Claude Code or Codex";', null],
  ["src/main/agents/x.ts", 'export const a = (id: string) => id === "pi";', null],
  // No native message boxes.
  ["src/main/ipc/x.ts", 'import { dialog } from "electron";\nvoid dialog.showMessageBox({ message: "x" });', "no-restricted-properties"],
  ["src/renderer/ui/x.ts", 'export const a = window.confirm("x");', "no-restricted-properties"],
  ["src/renderer/ui/x.ts", 'export const a = confirm("x");', "no-restricted-globals"],
  ["src/renderer/ui/x.ts", 'import { confirm } from "./dialog/Dialog";\nexport const a = confirm;', null],
  // HTTP through Chromium's stack.
  ["src/main/update/x.ts", 'void fetch("https://example.com");', "no-restricted-globals"],
  ["src/main/update/x.ts", 'import { net } from "electron";\nvoid net.fetch("https://example.com");', null],
  [
    "src/main/update/x.ts",
    'import { net } from "electron";\nvoid net.fetch("https://example.com", { redirect: "manual" });',
    "no-restricted-syntax",
  ],
  ["src/main/update/x.ts", 'import { net } from "electron";\nvoid net.fetch("https://example.com", { redirect: "follow" });', null],
  // Colors only from the themes.
  ["src/renderer/ui/x.ts", 'export const a = "#1e1e1e";', "no-restricted-syntax"],
  ["src/renderer/ui/x.tsx", 'export const a = <div style={{ color: "rgba(0, 0, 0, 0.4)" }} />;', "no-restricted-syntax"],
  ["src/renderer/ui/x.ts", "const n = 1;\nexport const a = `hsl(${n} 0% 0%)`;", "no-restricted-syntax"],
  ["src/renderer/ui/x.ts", 'export const a = "var(--tet-focusBorder)";', null],
  ["src/renderer/themes/x.ts", 'export const a = "#1e1e1e";', null],
  // App hands the memoized views stable props.
  ["src/renderer/App.tsx", "export const a = <Foo onX={() => 1} />;", "no-restricted-syntax"],
  ["src/renderer/App.tsx", "export const a = <Foo rows={[]} />;", "no-restricted-syntax"],
  ["src/renderer/App.tsx", "export const a = <Foo style={{ width: 1 }} />;", "no-restricted-syntax"],
  ["src/renderer/App.tsx", "export const a = <Foo onX={onX} />;", null],
  ["src/renderer/App.tsx", "export const a = <div onClick={() => 1} />;", null],
  ["src/renderer/ui/x.tsx", "export const a = <Foo onX={() => 1} />;", null],
];

/** In one ESLint run: the config loads once. */
function lint(probes: Probe[]): string[][] {
  const script = `
    const { ESLint } = require(${JSON.stringify(path.join(ROOT, "node_modules", "eslint"))});
    const probes = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    // The probes lie in no tsconfig, so none is parsed with types.
    const { configs } = require("node:module").createRequire(${JSON.stringify(path.join(ROOT, "package.json"))})("typescript-eslint");
    const untyped = {
      ...configs.disableTypeChecked,
      files: ["**/*.{ts,tsx}"],
      languageOptions: { parserOptions: { projectService: false, project: false } }
    };
    const eslint = new ESLint({ cwd: ${JSON.stringify(ROOT)}, overrideConfig: [untyped] });
    (async () => {
      const out = [];
      for (const [file, code] of probes) {
        const [result] = await eslint.lintText(code, { filePath: require("node:path").join(${JSON.stringify(ROOT)}, file) });
        out.push(result.messages.map((message) => message.ruleId ?? message.message));
      }
      process.stdout.write(JSON.stringify(out));
    })();
  `;
  const run = spawnSync(process.execPath, ["-e", script], { cwd: ROOT, input: JSON.stringify(probes), encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  return (JSON.parse(run.stdout) as string[][]).map((rules) => rules.filter((rule) => (RESTRICTING as readonly string[]).includes(rule)));
}

describe("the lint rules", () => {
  let found: Map<Probe, string[]>;
  before(() => {
    const probes = [...IMPORTS, ...CALLS];
    const rules = lint(probes);
    found = new Map(probes.map((probe, index) => [probe, rules[index]]));
  });

  for (const [name, probes] of [
    ["hold the layers and the process borders", IMPORTS],
    ["hold the calls AGENTS.md rules out", CALLS],
  ] as const) {
    it(name, () => {
      for (const probe of probes) {
        const [file, code, refusedBy] = probe;
        const rules = found.get(probe)!;
        const what = `${file}: ${code}`;
        if (refusedBy === null) {
          assert.deepEqual(rules, [], `${what} is let through`);
        } else {
          assert.ok(rules.includes(refusedBy), `${what} is refused by ${refusedBy}, got [${rules.join(", ")}]`);
        }
      }
    });
  }
});

/** A color in a stylesheet: hex, rgb(a) or hsl(a). */
const CSS_COLOR = /#([0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b|\b(rgba?|hsla?)\(/;
/** The dialog overlay's fixed dim, the one color no theme sets. */
const OVERLAY_DIM = { selector: ".dialog-overlay", declaration: "background: rgb(0 0 0 / 40%)" };

const readCss = (file: string): string => fs.readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** The renderer's stylesheets, which ESLint does not read, but the themes. */
function stylesheets(): { file: string; css: string }[] {
  const renderer = path.join(ROOT, "src", "renderer");
  return fs
    .readdirSync(renderer, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".css") && !file.startsWith(`themes${path.sep}`))
    .map((file) => ({ file, css: readCss(path.join(renderer, file)) }));
}

const declaredIn = (css: string): string[] => [...css.matchAll(/(--tet-[\w-]+)\s*:/g)].map((m) => m[1]);

/** `required`: what every theme declares, the bare `:root`'s theme's variables and the fonts
 *  styles.css declares itself. `optional`: what only some do. */
function themeVariables(): { required: Set<string>; optional: Set<string> } {
  const themes = path.join(ROOT, "src", "renderer", "themes");
  const sheets = new Map(
    fs
      .readdirSync(themes)
      .filter((name) => name.endsWith(".css"))
      .map((name) => [name, declaredIn(readCss(path.join(themes, name)))]),
  );
  const required = new Set([...sheets.get(`${DEFAULT_THEME_IDS.dark}.css`)!, ...stylesheets().flatMap(({ css }) => declaredIn(css))]);
  const optional = new Set([...sheets.values()].flat().filter((name) => !required.has(name)));
  return { required, optional };
}

/** Drawn in a shadow root, which imports it itself. */
const SHADOW_SHEET = "editor/markdown-preview.css";

describe("the renderer's stylesheets", () => {
  const renderer = path.join(ROOT, "src", "renderer");
  const main = fs.readFileSync(path.join(renderer, "main.tsx"), "utf8");
  const imported = [...main.matchAll(/^import "\.\/(.+\.css)";/gm)].map((m) => m[1]);

  it("are each imported by main.tsx, once", () => {
    const present = fs
      .readdirSync(renderer, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".css"))
      .map((file) => file.split(path.sep).join("/"))
      .filter((file) => file !== SHADOW_SHEET);
    assert.deepEqual([...imported].sort(), present.sort());
  });

  // The layers are eslint.config.mjs's: a sheet's folder may import none whose sheet comes later.
  it("are imported by layer, bottom first, a folder's before those of the folders in it", () => {
    const sheets = imported.filter((file) => !file.startsWith("themes/"));
    assert.equal(sheets.shift(), "styles.css", "what is no folder's comes first");
    const folders = sheets.map((file) => path.posix.dirname(file));
    const pairs = folders.flatMap((earlier, index) => folders.slice(index + 1).map((later) => ({ earlier, later })));
    for (const { earlier, later } of pairs) {
      assert.ok(!earlier.startsWith(`${later}/`), `${later}'s stylesheet comes before ${earlier}'s`);
    }
    const areaOf = (folder: string): string => folder.split("/")[0];
    const across = pairs.filter(({ earlier, later }) => areaOf(earlier) !== areaOf(later));
    const refused = lint(across.map(({ earlier, later }) => [`src/renderer/${areaOf(earlier)}/x.ts`, `import "../${later}/x";`, null]));
    across.forEach(({ earlier, later }, index) => {
      assert.ok(refused[index].includes("no-restricted-imports"), `${later}'s stylesheet comes before ${earlier}'s`);
    });
  });

  it("take their colors from the themes' variables, but the dialog overlay's dim", () => {
    for (const { file, css } of stylesheets()) {
      for (const [, selector, body] of css.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
        for (const declaration of body.split(";").map((part) => part.trim())) {
          const dim = selector.trim() === OVERLAY_DIM.selector && declaration === OVERLAY_DIM.declaration;
          assert.ok(dim || !CSS_COLOR.test(declaration), `${file}: ${selector.trim()} { ${declaration} } names a color`);
        }
      }
    }
  });

  it("read only declared variables, an optional one behind a fallback every theme declares", () => {
    const { required, optional } = themeVariables();
    for (const { file, css } of stylesheets()) {
      for (const [use, chain] of css.matchAll(/var\((--tet-[\w-]+(?:,\s*var\(--tet-[\w-]+)*)/g)) {
        const names = chain.split(/,\s*var\(/);
        for (const name of names) {
          assert.ok(required.has(name) || optional.has(name), `${file}: ${name} is declared nowhere`);
        }
        assert.ok(required.has(names[names.length - 1]), `${file}: ${use} has no fallback every theme declares`);
      }
    }
  });

  it("read every optional variable a theme declares", () => {
    const { optional } = themeVariables();
    const read = stylesheets()
      .map(({ css }) => css)
      .join("\n");
    for (const name of optional) {
      assert.match(read, new RegExp(`var\\(${name}(?![\\w-])`), `${name} is declared but read nowhere`);
    }
  });
});
