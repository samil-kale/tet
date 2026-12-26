import { nativeTheme } from "electron";
import { resolveTheme, schemeKind, themeKey, type ThemeDefinition } from "../../shared/themes";
import type { SettingsStore } from "./settings";

/** The saved theme for the kind in use, "system" answered by `nativeTheme`. Asked per window and agent,
 *  so a change reaches only what opens later; the running window takes it via settings-access.ts's
 *  `applyTheme`. */
export function currentTheme(settings: Pick<SettingsStore, "get">): ThemeDefinition {
  const current = settings.get().general;
  const kind = schemeKind(current.colorScheme, nativeTheme.shouldUseDarkColors);
  return resolveTheme(current[themeKey(kind)], kind);
}
