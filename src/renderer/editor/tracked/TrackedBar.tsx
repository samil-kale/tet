import type { AgentInfo, AgentId } from "../../../shared/types/agents";
import { titleCased, type TrackedDetail } from "../../../shared/types/providers";
import type { LinkedSession } from "../../../shared/types/terminals";
import { AgentIcon, agentMenuEntries, promptAgentEntries } from "../../ui/agent-icons";
import { barMenuPlace, useAnchoredMenu, type ContextMenuEntry } from "../../ui/ContextMenu";
import { CopyLinkButton } from "../../ui/CopyLinkButton";
import { askName, confirmed } from "../../ui/Dialog";
import { IconButton } from "../../ui/IconButton";
import { ChangeRequestIcon, IssuesIcon, RemoteIcon, SendIcon, PencilIcon, TrashIcon } from "../../ui/icons";
import { useAgents } from "../../ui/use-agents";
import { openLinkedSession } from "../editor-tab";
import type { TrackedActions } from "./tracked-actions";
import { changeRequestOf, numberOf, stateOf, trackedNoun } from "./tracked-words";

/** The question renaming an issue asks, wherever it is offered. */
export function askTrackedTitle(
  current: string,
  submit: (title: string) => Promise<string | undefined>,
  detail?: TrackedDetail,
): Promise<void> {
  const noun = detail ? trackedNoun(detail) : "Issue";
  return askName({ title: `Rename ${noun}`, label: "Title", current, confirmLabel: "Rename", submit });
}

/** The question deleting an issue asks, wherever it is offered. */
export function confirmDeleteIssue(number: number): Promise<boolean> {
  return confirmed({
    title: "Delete Issue",
    message: `Delete issue #${number}?`,
    detail: "It is deleted on the tracker for good, with its comments.",
    confirmLabel: "Delete",
  });
}

/** The question deleting a comment or a time entry asks: it is deleted on the tracker for good. */
export function confirmDeleteOnTracker(what: string): Promise<boolean> {
  return confirmed({
    title: `Delete ${titleCased(what)}`,
    message: `Delete this ${what}?`,
    detail: "It is deleted on the tracker for good.",
    confirmLabel: "Delete",
  });
}

/** A menu's entry for an issue: its session opened where it has one, as an issue has one, else the
 *  agents to send it to. */
export function trackedSessionEntry(
  session: LinkedSession | undefined,
  agents: readonly AgentInfo[],
  send: (agentId: AgentId) => void,
): ContextMenuEntry {
  return session
    ? { label: "Open Session", run: () => void openLinkedSession(session) }
    : { label: "Send to Agent", entries: promptAgentEntries(agents, send) };
}

/** A bar's button for the session of what its tab shows: opening it, by its agent's icon, where there is
 *  one, else sending to an agent picked from the list below. `menu` is drawn beside the bar, whose
 *  stacking it slides out from behind. */
export function useSessionButton(
  session: LinkedSession | undefined,
  agents: readonly AgentInfo[],
  send: (agentId: AgentId) => void,
): { button: React.ReactNode; menu: React.ReactNode } {
  const agentMenu = useAnchoredMenu(barMenuPlace, true);
  return {
    button: session ? (
      <IconButton title="Open Session" onClick={() => void openLinkedSession(session)}>
        <AgentIcon agentId={session.agentId} className="line-icon" />
      </IconButton>
    ) : (
      <button type="button" className="icon-button" title="Send to Agent" onMouseDown={agentMenu.open}>
        <SendIcon />
      </button>
    ),
    menu: agentMenu.render(() => agentMenuEntries(agents, send), "new-tab-menu"),
  };
}

/** The tab's bar, as a file's: its icon, the issue's title, state and number, then what can be done to it. An issue
 *  with a session offers to open it, by its agent's icon, in place of sending it to an agent. */
export function TrackedBar({
  detail,
  session,
  actions,
}: {
  detail: TrackedDetail;
  session: LinkedSession | undefined;
  actions: TrackedActions;
}) {
  const agents = useAgents();
  const request = changeRequestOf(detail);
  const sessionButton = useSessionButton(session, agents, actions.sendToAgent);
  return (
    <>
      <div className="editor-bar tracked-bar" draggable>
        <span className="tab-icon-box">{request ? <ChangeRequestIcon className="line-icon" /> : <IssuesIcon className="line-icon" />}</span>
        <span className="editor-bar-title" title={detail.title}>
          {detail.title}
        </span>
        <span className="tracked-state">{stateOf(detail)}</span>
        <span className="tracked-bar-number">{numberOf(detail)}</span>
        <div className="toolbar editor-bar-actions">
          <IconButton title="Open in Browser" onClick={() => void window.tet.shell.openUrl(detail.url)}>
            <RemoteIcon />
          </IconButton>
          <CopyLinkButton url={detail.url} />
          {sessionButton.button}
          <IconButton title={`Rename ${trackedNoun(detail)}...`} onClick={() => void askTrackedTitle(detail.title, actions.rename, detail)}>
            <PencilIcon />
          </IconButton>
          {/* A change request is closed, never deleted. */}
          {!request && (
            <IconButton
              title="Delete Issue..."
              onClick={() => void confirmDeleteIssue(detail.number).then((answer) => (answer ? actions.deleteIssue() : undefined))}
            >
              <TrashIcon />
            </IconButton>
          )}
        </div>
      </div>
      {sessionButton.menu}
    </>
  );
}
