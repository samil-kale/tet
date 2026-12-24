import { LINK_KINDS, type TabDescriptor } from "../../shared/types/terminals";
import { isEditorTabId, type EditorTab } from "../editor/editor-tab";
import type { PaneTab } from "./pane-tab";

/** Not `kindOf`: its file loads monaco, which the tests cannot. */
const isEditor = (tab: PaneTab): tab is EditorTab => isEditorTabId(tab.tabId);
const isTerminal = (tab: PaneTab): tab is TabDescriptor => !isEditor(tab);

/** What an editor tab shows that a session can be linked to (`LinkRef`), as one key; none for a file. */
function linkKeyOf(tab: PaneTab): string | undefined {
  if (!isEditor(tab)) {
    return undefined;
  }
  const { tracked, contact } = tab;
  return contact !== undefined ? `contact ${contact}` : tracked && `${tracked.kind} ${tracked.number}`;
}

/**
 * The tabs as the Tabs section groups them: a session's tab with the open tabs of what it is linked to
 * behind it, by `LINK_KINDS`, at the session's place in `tabs`; every other tab alone. A session leads,
 * since it has one of each kind at most and each of those one session.
 */
export function groupTabs(tabs: readonly PaneTab[]): PaneTab[][] {
  const linkable = new Map<string, PaneTab>();
  for (const tab of tabs) {
    const key = linkKeyOf(tab);
    if (key !== undefined) {
      linkable.set(key, tab);
    }
  }
  const linkedTabs = new Set<PaneTab>();
  const groups = tabs.map((tab): PaneTab[] => {
    if (!isTerminal(tab)) {
      return [tab];
    }
    const { linked } = tab;
    const members = LINK_KINDS.flatMap((kind) => {
      const member = linked?.[kind] === undefined ? undefined : linkable.get(`${kind} ${linked[kind]}`);
      return member && !linkedTabs.has(member) ? [member] : [];
    });
    for (const member of members) {
      linkedTabs.add(member);
    }
    return [tab, ...members];
  });
  return groups.filter(([lead]) => !linkedTabs.has(lead));
}
