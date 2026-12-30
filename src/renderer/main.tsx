import { createRoot } from "react-dom/client";
import "./themes/dark-claude.css";
import "./themes/dark-dracula.css";
import "./themes/dark-github.css";
import "./themes/dark-intellij.css";
import "./themes/dark-modern.css";
import "./themes/dark-monokai.css";
import "./themes/dark-one.css";
import "./themes/dark-slate.css";
import "./themes/light-claude.css";
import "./themes/light-github.css";
import "./themes/light-intellij.css";
import "./themes/light-modern.css";
import "@xterm/xterm/css/xterm.css";
// By layer, bottom first, a folder's before those of the folders in it: at equal specificity the later
// rule wins (held by test/lint.test.ts).
import "./styles.css";
import "./ui/ui.css";
import "./ui/dialog/dialog.css";
import "./ui/annotate/annotate.css";
import "./editor/editor.css";
import "./editor/tracked/tracked.css";
import "./editor/contact/contact.css";
import "./tabs/tabs.css";
import "./git/git.css";
import "./lanes/lanes.css";
import "./dialogs/dialogs.css";
import { Startup } from "./Startup";
import { rememberedActive } from "./lanes/projects/active-ref";
import { rethemeTerminals } from "./tabs/terminal-views";
import { switchEditorTheme } from "./editor/editor";

/**
 * A file dropped outside a terminal would navigate the window to it, replacing the app. Files only:
 * text dragged into a field must still reach it.
 */
function swallowStrayDrop(event: DragEvent): void {
  if (event.dataTransfer?.types.includes("Files")) {
    event.preventDefault();
  }
}

document.addEventListener("dragover", swallowStrayDrop);
document.addEventListener("drop", swallowStrayDrop);

const container = document.getElementById("root");
if (!container) {
  throw new Error("Root container not found");
}

// Before any render: xterm, shiki and monaco read the variables once, when built. Synchronous (the
// preload reads it off window.ts's additionalArguments), so the first frame is right.
document.documentElement.dataset.theme = window.tet.initialTheme;
document.documentElement.toggleAttribute("data-background-gradient", window.tet.initialBackgroundGradient);

// Main repeats it after each page load, as it does the theme.
window.tet.onBackgroundGradient((on) => document.documentElement.toggleAttribute("data-background-gradient", on));

// A runtime theme change (settings-access.ts's applyTheme): the stylesheet first, since the others
// re-read it. Subscribed before any render: main repeats the theme after each page load, as a reloaded
// window's arguments may be outdated.
window.tet.onTheme((themeId) => {
  if (themeId === document.documentElement.dataset.theme) {
    return;
  }
  document.documentElement.dataset.theme = themeId;
  rethemeTerminals();
  void switchEditorTheme(themeId);
});

// Asked beside the fonts' loading, not after it. `Startup` tells of a failure.
const firstCheck = window.tet.startup.check(rememberedActive());
firstCheck.catch(() => undefined);

// xterm measures its cell and draws each glyph into its atlas once, so the editor font's faces must
// be loaded before the first terminal, or a fallback's metrics and glyphs stay.
void Promise.all([
  document.fonts.load(`13px "Inter"`),
  document.fonts.load(`13px "JetBrains Mono"`),
  document.fonts.load(`italic 13px "JetBrains Mono"`),
]).finally(() => createRoot(container).render(<Startup firstCheck={firstCheck} />));
