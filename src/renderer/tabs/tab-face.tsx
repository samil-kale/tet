import { memo } from "react";
import type { AgentInfo } from "../../shared/types/agents";
import type { LinkKind } from "../../shared/types/terminals";
import { SESSION_TAB_DRAG_TYPE, TAB_DRAG_TYPE } from "./pane-layout";
import { AgentIcon } from "../ui/agent-icons";
import { agentName } from "../ui/use-agents";
import { editorLabel, kindOf, terminalLabel, type PaneTab } from "./pane-tab";
import { useEditorPreview, useTrackedLabel } from "../editor/EditorHost";
import { ChangeRequestIcon, ContactsIcon, FilesIcon, IssuesIcon, ShieldIcon, type IconProps } from "../ui/icons";
import { contactLabel, useContacts, useShownBy } from "../editor/contact/use-contacts";
import { TabMark, type TabMarkKind } from "../ui/TabMark";
import { tabMarkOf } from "./tab-marks";

/** Local ISO 8601 date/time to the second, space instead of "T". */
function formatIso(ms: number): string {
  const date = new Date(ms);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    ` ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  );
}

/** What an editor tab on an issue, change request or contact shows as its icon, and a linked tab's menu
 *  offers to open it as. */
export const LINK_FACES: Record<LinkKind, { Icon: (props: IconProps) => React.ReactNode; open: string }> = {
  issue: { Icon: IssuesIcon, open: "Open Issue" },
  "change-request": { Icon: ChangeRequestIcon, open: "Open Pull/Merge Request" },
  contact: { Icon: ContactsIcon, open: "Open Contact" },
};

/** What is drawn of a tab (`tabFace`). */
interface TabFace {
  label: React.ReactNode;
  tooltip: string;
  icon: React.ReactNode;
  /** A terminal's, at the right edge (`TabStatus`). */
  mark?: TabMarkKind;
  /** Runs in an sbx sandbox: the shield badge. */
  sandboxed: boolean;
  /** A stopped terminal, drawn dimmed. */
  inactive: boolean;
  closeTitle: string;
}

/** An editor's label, in italics while it is the preview — the editor's own state. */
const EditorTabLabel = memo(function EditorTabLabel({ tabId, label }: { tabId: string; label: string }) {
  const preview = useEditorPreview(tabId);
  const tracked = useTrackedLabel(tabId);
  return <span className={`list-label${preview ? " preview" : ""}`}>{tracked ?? label}</span>;
});

/** A contact's label: the name it is shown by as the contacts now read, in italics while it is the
 *  preview. */
const ContactTabLabel = memo(function ContactTabLabel({ tabId, contactId }: { tabId: string; contactId: number }) {
  const preview = useEditorPreview(tabId);
  useContacts();
  useShownBy();
  return <span className={`list-label${preview ? " preview" : ""}`}>{contactLabel(contactId)}</span>;
});

/**
 * What a row of the Tabs section and a terminal's bar draw of a tab, by its kind. A terminal keeps its
 * agent's icon and has one mark beside it, ranked error/missing > waiting > working > finished ("Turns
 * and tab marks" in AGENTS.md).
 */
export function tabFace(tab: PaneTab, agents: AgentInfo[], waitingTabIds: string[], finishedTabIds: string[]): TabFace {
  const kinded = kindOf(tab);
  switch (kinded.kind) {
    case "editor": {
      const { path, commit, tracked, contact } = kinded.tab;
      const linkKind = contact !== undefined ? "contact" : tracked?.kind;
      const LinkIcon = linkKind && LINK_FACES[linkKind].Icon;
      return {
        label:
          contact !== undefined ? (
            <ContactTabLabel tabId={tab.tabId} contactId={contact} />
          ) : (
            <EditorTabLabel tabId={tab.tabId} label={editorLabel(kinded.tab)} />
          ),
        tooltip: contact !== undefined ? contactLabel(contact) : path + (commit ? ` (${commit.sha.slice(0, 7)})` : ""),
        icon: LinkIcon ? <LinkIcon className="line-icon" /> : <FilesIcon className="line-icon" />,
        sandboxed: false,
        inactive: false,
        closeTitle: "Close file",
      };
    }
    case "terminal": {
      const terminal = kinded.tab;
      const name = agentName(agents, terminal.agentId);
      const tooltip =
        terminal.status === "missing"
          ? [`${name} was not found — install it and reopen the project`]
          : [`${name}${terminal.title ? `: ${terminal.title}` : ""}`];
      if (terminal.createdAt) {
        tooltip.push(`Created: ${formatIso(terminal.createdAt)}`);
      }
      if (terminal.updatedAt) {
        tooltip.push(`Updated: ${formatIso(terminal.updatedAt)}`);
      }
      return {
        // The session title; a session-less agent's name.
        label: <span className="list-label">{terminalLabel(terminal, agents)}</span>,
        tooltip: tooltip.join("\n"),
        icon: <AgentIcon agentId={terminal.agentId} className="line-icon" />,
        mark: tabMarkOf(terminal, waitingTabIds, finishedTabIds),
        sandboxed: terminal.sandboxed === true,
        inactive: terminal.status === "stopped",
        closeTitle: "Close tab",
      };
    }
  }
}

/** A tab's icon, with the sandbox's badge over it. */
export function TabIcon({ face }: { face: TabFace }) {
  return (
    <span className="tab-icon-box">
      {face.icon}
      {face.sandboxed && (
        <>
          <ShieldIcon className="tab-badge-ring" />
          <ShieldIcon className="tab-badge" />
        </>
      )}
    </span>
  );
}

/** A tab's mark, at the right of its row, before the close button, or of its bar; nothing without one. */
export function TabStatus({ face }: { face: TabFace }) {
  return (
    face.mark && (
      <span className="status-icon">
        <TabMark kind={face.mark} />
      </span>
    )
  );
}

/** What a drag of a tab carries, from its row or its bar: the panes and snap zones take it. */
export function setTabDrag(data: DataTransfer, tab: PaneTab): void {
  data.setData(TAB_DRAG_TYPE, tab.tabId);
  // Only a session to keep or link: archiving any other tab would close it (closeKeepingSessions).
  const kinded = kindOf(tab);
  if (kinded.kind === "terminal" && kinded.tab.sessionId !== undefined) {
    data.setData(SESSION_TAB_DRAG_TYPE, tab.tabId);
  }
}
