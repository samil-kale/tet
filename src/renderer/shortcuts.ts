import { isModifierHeld, type Platform } from "../shared/platform";
import { PLATFORM } from "./platform";

/**
 * The window's shortcuts, all on combinations xterm never turns into bytes. See "The keyboard
 * belongs to the terminal" in AGENTS.md.
 *
 * For the next shortcut: `Ctrl+<letter>` is a control byte, `Ctrl+Shift+<letter>` sends nothing.
 * `Alt+1…9` is taken (readline's digit argument). `Ctrl+Tab`/`Ctrl+Shift+Tab` equal Tab/Shift+Tab —
 * the latter Claude Code's mode toggle. `Ctrl+Shift+.`/`Ctrl+Shift+,` send nothing.
 * None of these close a tab.
 */
export type ShortcutId =
  | "settings"
  | "toggleProjects"
  | "toggleGit"
  | "toggleFiles"
  | "toggleIssues"
  | "toggleChangeRequests"
  | "toggleArchive"
  | "toggleNotices"
  | "jumpToWaiting"
  | "nextTab"
  | "previousTab"
  | "newShellTab"
  | "annotate";

interface ShortcutDef {
  id: ShortcutId;
  description: string;
  shift: boolean;
  /** `event.key.toLowerCase()` to match. */
  key: string;
  /** Also matched: under Shift, `key` is layout-dependent (`Ctrl+Shift+.` is `:` on German). */
  code?: string;
  /** As shown to the user, unlowercased. */
  label: string;
}

export const SHORTCUT_DEFS: readonly ShortcutDef[] = [
  { id: "toggleProjects", description: "Show or hide projects", shift: true, key: "q", label: "Q" },
  { id: "toggleGit", description: "Show or hide git", shift: true, key: "w", label: "W" },
  { id: "toggleFiles", description: "Show or hide files", shift: true, key: "e", label: "E" },
  { id: "toggleArchive", description: "Show or hide archive", shift: true, key: "r", label: "R" },
  { id: "toggleIssues", description: "Show or hide issues", shift: true, key: "y", label: "Y" },
  { id: "toggleChangeRequests", description: "Show or hide pull and merge requests", shift: true, key: "o", label: "O" },
  { id: "settings", description: "Open settings", shift: true, key: "t", label: "T" },
  { id: "toggleNotices", description: "Show or hide notifications", shift: true, key: "x", label: "X" },
  {
    id: "jumpToWaiting",
    description: "Jump to the waiting tab",
    shift: true,
    key: "u",
    label: "U",
  },
  { id: "nextTab", description: "Next tab", shift: true, key: ".", code: "Period", label: "." },
  { id: "previousTab", description: "Previous tab", shift: true, key: ",", code: "Comma", label: "," },
  { id: "newShellTab", description: "New shell tab", shift: true, key: "s", label: "S" },
  { id: "annotate", description: "Annotate the active terminal, or comment on the editor's selection", shift: true, key: "a", label: "A" },
];

/** A key press as both a DOM `KeyboardEvent` and electron's `Input` can say it. */
export interface ShortcutKey {
  key: string;
  code: string;
  shiftKey: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
}

/**
 * The shortcut a key press is, if any. A key whose `code` a shortcut names is matched by `code`
 * alone: on French AZERTY the `Comma` key reports `.` under Shift, which by `key` would be "next
 * tab" and leave "previous tab" on no key.
 */
export function shortcutOf(event: ShortcutKey, platform: Platform): ShortcutId | undefined {
  // No shortcut takes Alt, and on Windows AltGr arrives as Ctrl+Alt: AltGr+Shift+Comma types "Ç"
  // on US International, which `code` alone would read as "previous tab".
  if (!isModifierHeld(event, platform) || event.altKey) {
    return undefined;
  }
  const candidates = SHORTCUT_DEFS.filter((def) => def.shift === event.shiftKey);
  return (candidates.find((def) => def.code === event.code) ?? candidates.find((def) => event.key.toLowerCase() === def.key))?.id;
}

/** The window's shortcut a key press is, if any. */
export function shortcutOfEvent(event: KeyboardEvent): ShortcutId | undefined {
  return shortcutOf(event, PLATFORM);
}

export function shortcutLabel(id: ShortcutId): string {
  const def = SHORTCUT_DEFS.find((entry) => entry.id === id);
  if (!def) {
    return "";
  }
  const mod = PLATFORM.modifierLabel;
  return def.shift ? `${mod}+Shift+${def.label}` : `${mod}+${def.label}`;
}

/** The settings dialog's Info tab lists these, in SHORTCUT_DEFS order. */
export const SHORTCUTS: { id: ShortcutId; description: string }[] = SHORTCUT_DEFS.map(({ id, description }) => ({
  id,
  description,
}));
