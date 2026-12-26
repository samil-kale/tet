import * as assert from "node:assert/strict";
import { describe, it } from "node:test";
import { settingsAccessOf } from "../../src/main/settings-access";
import { SettingsStore } from "../../src/main/store/settings";
import { currentTheme } from "../../src/main/store/theme";
import { resolveTheme, THEMES, themeKey } from "../../src/shared/themes";
import type { ThemeDefinition } from "../../src/shared/themes";
import { tempDir } from "../helpers";

/** settings-access.ts: a settings change, handed on to what shows or reads it. */

/** The access over a window showing `shown` (none: no window yet), and what it handed on. */
function access(shown: (settings: SettingsStore) => ThemeDefinition | undefined = currentTheme) {
  const settings = new SettingsStore(tempDir("tet-settings-access-"));
  const calls: string[] = [];
  let onScreen = shown(settings);
  const settingsAccess = settingsAccessOf({
    settings,
    window: {
      shownTheme: () => onScreen,
      showTheme: (theme) => {
        onScreen = theme;
        calls.push(`shown ${theme.id}`);
      },
      showBackgroundGradient: (on) => calls.push(`gradient ${on}`),
    },
    tabManagers: {
      themeChanged: () => calls.push("theme"),
      idleReminderChanged: () => calls.push("idle reminder"),
    },
    repositories: { announceFilesChanged: () => calls.push("files") },
    keepAwake: { settingChanged: () => calls.push("keep awake") },
    mail: { newSenderDaysChanged: () => calls.push("new sender days") },
  });
  return { settings, settingsAccess, calls };
}

describe("a settings change", () => {
  it("is stored and read back", () => {
    const { settings, settingsAccess } = access();
    settingsAccess.patch({ notifications: { finished: false, waiting: true, idleReminder: true } });
    assert.equal(settings.get().notifications.finished, false);
    assert.equal(settingsAccess.get().notifications.finished, false);
  });

  for (const [reached, call, unrelated, own] of [
    ["the tabs", "idle reminder", { files: {} }, { notifications: { finished: true, waiting: true, idleReminder: true } }],
    ["the Explorer", "files", { general: { keepAwake: false } }, { files: { compactFolders: true } }],
    ["the computer's sleep", "keep awake", { files: { compactFolders: true } }, { general: { keepAwake: false } }],
    ["the mail account", "new sender days", { files: { compactFolders: true } }, { contacts: { newSenderDays: 7 } }],
  ] as const) {
    it(`reaches ${reached} only where it changes what they read, without a restart`, () => {
      const { settingsAccess, calls } = access();
      settingsAccess.patch(unrelated);
      assert.equal(calls.includes(call), false);
      assert.equal(settingsAccess.patch(own), false, "no restart");
      assert.equal(calls.includes(call), true);
    });
  }

  it("with no window yet applies no theme, and asks no restart", () => {
    const { settingsAccess, calls } = access(() => undefined);
    assert.equal(settingsAccess.patch({ files: {} }), false);
    assert.equal(
      calls.some((call) => call.startsWith("shown")),
      false,
    );
  });

  it("within the kind on screen shows the theme and hands it to the agents, without a restart", () => {
    const { settings, settingsAccess, calls } = access();
    const { kind, id } = currentTheme(settings);
    const other = THEMES.find((theme) => theme.kind === kind && theme.id !== id);
    assert.ok(other, "another theme of that kind");
    assert.equal(settingsAccess.patch({ general: { [themeKey(kind)]: other.id } }), false);
    assert.deepEqual(calls, [`shown ${other.id}`, "theme"]);
  });

  it("to the other kind asks a restart, and hands the agents nothing until then", () => {
    const { settingsAccess, calls } = access((store) => resolveTheme(undefined, currentTheme(store).kind === "dark" ? "light" : "dark"));
    assert.equal(settingsAccess.patch({ files: {} }), true);
    assert.equal(calls.includes("theme"), false);
  });
});
