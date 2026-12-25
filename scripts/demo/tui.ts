// Fake agent TUIs: each repaints its whole screen at the size the real xterm reports.
export type Item =
  | { t: "user"; text: string }
  | { t: "text"; text: string }
  | { t: "tool"; name: string; arg: string; out?: string[]; running?: boolean }
  | { t: "diff"; file: string; note: string; lines: [number, " " | "+" | "-", string][] };

export interface Question {
  title: string;
  lines: string[];
  ask: string;
  options: string[];
}

export interface Session {
  agent: "claude" | "codex" | "pi";
  path: string;
  branch: string;
  items: Item[];
  input: string;
  working?: { verb: string; since: number };
  question?: Question;
  ctx: number;
  sandboxed?: boolean;
}

const E = "\x1b[";
const R = `${E}0m`;
const rgb = (hex: string, bg = false): string => {
  const n = parseInt(hex, 16);
  return `${E}${bg ? 48 : 38};2;${n >> 16};${(n >> 8) & 255};${n & 255}m`;
};
const fg = (hex: string, s: string): string => `${rgb(hex)}${s}${E}39m`;
const bold = (s: string): string => `${E}1m${s}${E}22m`;
const GREY = "7d8590";
const dim = (s: string): string => fg(GREY, s);
const ORANGE = "d97757";
const GREEN = "3fb950";
const CODE = "a5b4fc";

// eslint-disable-next-line no-control-regex
const visible = (s: string): number => [...s.replace(/\x1b\[[0-9;]*m/g, "")].length;
const pad = (s: string, w: number): string => s + " ".repeat(Math.max(0, w - visible(s)));
const cut = (s: string, w: number): string => ([...s].length > w ? [...s].slice(0, Math.max(0, w - 1)).join("") + "…" : s);

/** Cuts a painted row at the terminal's width: one that wraps shifts all below it. */
function clip(row: string, w: number): string {
  if (visible(row) <= w) {
    return row;
  }
  let left = w - 1;
  // eslint-disable-next-line no-control-regex
  return row.replace(/\x1b\[[0-9;]*m|[^\x1b]/gu, (part) => (part.startsWith("\x1b") ? part : left-- > 0 ? part : left === -1 ? "…" : ""));
}

function inline(text: string): string {
  return text.replace(/`([^`]+)`/g, (_, code: string) => fg(CODE, code)).replace(/\*\*([^*]+)\*\*/g, (_, b: string) => bold(b));
}

function wrap(text: string, width: number): string[] {
  const out: string[] = [];
  for (const paragraph of text.split("\n")) {
    const indent = /^(\s*(?:- |\d+\. )?)/.exec(paragraph)![1].length;
    let line = "";
    for (const word of paragraph.split(" ")) {
      const next = line === "" ? word : `${line} ${word}`;
      if (next.replace(/[`*]/g, "").length > width && line.trim() !== "") {
        out.push(line);
        line = " ".repeat(indent) + word;
      } else {
        line = next;
      }
    }
    out.push(line);
  }
  return out;
}

const VERBS = ["✻", "✽", "✶", "✢", "✶", "✽"];

function transcript(s: Session, w: number): string[] {
  const out: string[] = [];
  const mark = s.agent === "claude" ? "●" : s.agent === "codex" ? "•" : "";
  for (const item of s.items) {
    if (item.t === "user") {
      const lead = s.agent === "claude" ? "❯ " : s.agent === "codex" ? "› " : " ";
      const rows = wrap(item.text, w - 4);
      const bg = rgb(s.agent === "pi" ? "343541" : "21262d", true);
      if (s.agent !== "claude") {
        out.push(`${bg}${" ".repeat(w)}${R}`);
      }
      rows.forEach((row, i) => out.push(`${bg}${pad((i === 0 ? dim(lead) : " ".repeat(lead.length)) + row, w)}${R}`));
      if (s.agent !== "claude") {
        out.push(`${bg}${" ".repeat(w)}${R}`);
      }
    } else if (item.t === "text") {
      const lead = mark ? `${mark} ` : " ";
      wrap(item.text, w - 4).forEach((row, i) => out.push((i === 0 ? lead : " ".repeat(lead.length)) + inline(row)));
    } else if (item.t === "tool") {
      if (s.agent === "pi") {
        const bg = rgb("1c2b22", true);
        out.push(`${bg}${" ".repeat(w)}${R}`);
        out.push(`${bg}${pad(` ${bold(item.name)} ${fg(CODE, cut(item.arg, w - item.name.length - 4))}`, w)}${R}`);
        for (const row of item.out ?? []) {
          out.push(`${bg}${pad(` ${dim(cut(row, w - 2))}`, w)}${R}`);
        }
        out.push(`${bg}${" ".repeat(w)}${R}`);
      } else if (s.agent === "codex") {
        out.push(`${fg(GREEN, "•")} ${bold(item.name)} ${fg(CODE, cut(item.arg, w - item.name.length - 5))}`);
        (item.out ?? []).forEach((row, i) => out.push(dim(`  ${i === 0 ? "└" : " "} ${cut(row, w - 6)}`)));
      } else {
        const dot = item.running ? dim("●") : fg(GREEN, "●");
        out.push(`${dot} ${bold(item.name)}(${cut(item.arg, w - item.name.length - 6)})`);
        (item.out ?? []).forEach((row, i) => out.push(`  ${dim(i === 0 ? "⎿ " : "  ")} ${dim(cut(row, w - 7))}`));
      }
    } else {
      const name = s.agent === "claude" ? `${bold("Update")}(${item.file})` : `${bold("Edited")} ${fg(CODE, item.file)}`;
      out.push(`${fg(GREEN, mark || "●")} ${name}`);
      out.push(`  ${dim(s.agent === "claude" ? "⎿ " : "└ ")} ${dim(item.note)}`);
      for (const [no, sign, code] of item.lines) {
        const row = `${String(no).padStart(4)} ${sign} ${cut(code, w - 15)}`;
        const tone = sign === "+" ? rgb("12361f", true) : sign === "-" ? rgb("4a1a1d", true) : "";
        out.push(`     ${tone}${sign === " " ? dim(pad(row, w - 6)) : pad(row, w - 6)}${R}`);
      }
    }
    out.push("");
  }
  return out;
}

export interface Screen {
  text: string;
}

export function draw(s: Session, cols: number, rows: number, tick: number): string {
  const w = Math.max(20, cols);
  const top: string[] = [];
  const bottom: string[] = [];
  let cursorUp = 0;
  let cursorCol = 0;
  if (s.agent === "claude") {
    const o = rgb(ORANGE);
    top.push("");
    top.push(`${o} ▐▛███▜▌${R}   ${bold("Claude Code")} ${dim("v2.1.337")}`);
    top.push(`${o}▝▜█████▛▘${R}  ${dim("Opus 5.6 · Claude Max")}`);
    top.push(`${o}  ▘▘ ▝▝${R}    ${dim(cut(s.path, w - 11))}`);
    top.push("");
    if (s.working) {
      const secs = Math.floor((Date.now() - s.working.since) / 1000);
      const clock = secs >= 60 ? `${Math.floor(secs / 60)}m ${secs % 60}s` : `${secs}s`;
      bottom.push(
        `${fg(ORANGE, `${VERBS[tick % VERBS.length]} ${s.working.verb}…`)} ${dim(`(${clock} · ↓ ${(0.4 + secs * 0.11).toFixed(1)}k tokens)`)}`,
        "",
      );
    }
    if (s.question) {
      bottom.push(fg("58a6ff", "─".repeat(w)), ` ${fg("58a6ff", bold(s.question.title))}`, "");
      for (const row of s.question.lines) {
        bottom.push(`   ${row}`);
      }
      bottom.push("", ` ${s.question.ask}`);
      s.question.options.forEach((option, i) =>
        bottom.push(i === 0 ? ` ${fg("58a6ff", `❯ ${i + 1}. ${option}`)}` : `   ${i + 1}. ${option}`),
      );
      bottom.push("", dim(" Esc to cancel · Tab to amend"));
    } else {
      bottom.push(dim("─".repeat(w)), `❯ ${s.input}`, dim("─".repeat(w)));
      bottom.push(
        dim(`  Opus 5.6 | ${s.branch} | ctx: ${s.ctx}%`),
        `  ${fg("d2a8ff", "⏵⏵ accept edits on")} ${dim("(shift+tab to cycle)")}`,
      );
      cursorUp = 3;
      cursorCol = 2 + [...s.input].length;
    }
  } else if (s.agent === "codex") {
    const inner = Math.min(w - 2, 58);
    const box = (row: string): string => `${dim("│")} ${pad(clip(row, inner - 2), inner - 2)} ${dim("│")}`;
    top.push(dim(`╭${"─".repeat(inner)}╮`));
    top.push(box(`${dim(">_")} ${bold("OpenAI Codex")} ${dim("(v0.174.0)")}`), box(""));
    top.push(box(`${dim("model:    ")} gpt-5-codex high   ${fg(CODE, "/model")} ${dim("to change")}`));
    top.push(box(`${dim("directory:")} ${s.path}`), dim(`╰${"─".repeat(inner)}╯`), "");
    if (s.working) {
      const secs = Math.floor((Date.now() - s.working.since) / 1000);
      bottom.push(`${tick % 4 < 2 ? "•" : dim("•")} ${bold(s.working.verb)} ${dim(`(${secs}s • esc to interrupt)`)}`, "");
    }
    const bg = rgb("21262d", true);
    bottom.push(
      `${bg}${" ".repeat(w)}${R}`,
      `${bg}${pad(`${bold("›")} ${s.input || dim("Ask Codex to do anything")}`, w)}${R}`,
      `${bg}${" ".repeat(w)}${R}`,
    );
    bottom.push(dim(`  gpt-5-codex high · ${100 - s.ctx}% context left · ${s.branch}`));
    cursorUp = 2;
    cursorCol = 2 + [...s.input].length;
  } else {
    top.push(
      "",
      ` ${bold(fg("8abeb7", "pi"))} ${dim("v1.8.0")}`,
      dim(" escape interrupt · ctrl+c/ctrl+d clear/exit · / commands · ! bash"),
      "",
    );
    if (s.working) {
      bottom.push(` ${fg("8abeb7", "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"[tick % 10])} ${dim("Working...")}`, "");
    }
    bottom.push(fg("5f87ff", "─".repeat(w)), s.input, fg("5f87ff", "─".repeat(w)));
    bottom.push(dim(`${s.path} (${s.branch})`));
    const left = `↑48k ↓6.1k R212k $0.38 ${s.ctx}.4%/200k`;
    const right = "claude-sonnet-5-6 • medium";
    bottom.push(dim(left + " ".repeat(Math.max(1, w - left.length - right.length)) + right));
    cursorUp = 3;
    cursorCol = [...s.input].length;
  }
  const body = [...top, ...transcript(s, w)];
  const room = Math.max(0, rows - bottom.length);
  // The agents print below what came before: the prompt follows the transcript until it fills the screen.
  const shown = body.length > room ? body.slice(body.length - room) : body;
  const lines = [...shown, ...bottom].slice(-rows);
  const painted = lines.map((line) => `${clip(line, w)}${R}${E}K`).join("\r\n");
  const row = lines.length - cursorUp;
  const cursor = s.question || s.working ? `${E}?25l` : `${E}${row};${cursorCol + 1}H${E}?25h`;
  return `${E}?25l${E}H${painted}${lines.length < rows ? `${E}J` : ""}${cursor}`;
}
