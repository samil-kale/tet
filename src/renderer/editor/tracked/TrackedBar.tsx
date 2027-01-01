import type { AgentInfo, AgentId } from "../../../shared/types/agents";
import { titleCased, type ChangeRequestKind, type TrackedDetail, type TrackedRow } from "../../../shared/types/providers";
import type { LinkedSession } from "../../../shared/types/terminals";
import { AgentIcon, agentMenuEntries, promptAgentEntries } from "../../ui/agent-icons";
import { barMenuPlace, grouped, useAnchoredMenu, type ContextMenuAction, type ContextMenuEntry } from "../../ui/ContextMenu";
import { CopyLinkButton } from "../../ui/CopyLinkButton";
import { askName, confirmed } from "../../ui/dialog/Dialog";
import { BarCloseButton } from "../../ui/BarCloseButton";
import { IconButton } from "../../ui/IconButton";
import {
  ChangeRequestIcon,
  CloseStateIcon,
  IssuesIcon,
  PencilIcon,
  RemoteIcon,
  ReopenStateIcon,
  SendIcon,
  TrashIcon,
} from "../../ui/icons";
import { useAgents } from "../../ui/use-agents";
import { openLinkedSession } from "../editor-tab";
import { isRequestRow, trackedReadAction } from "./tracked-seen";
import type { TrackedActions } from "./tracked-actions";
import { changeRequestOf, numberOf, rightRefusal, stateOf, trackedNoun } from "./tracked-words";

function askTrackedTitle(current: string, submit: (title: string) => Promise<string | undefined>, noun: string): Promise<void> {
  return askName({ title: `Rename ${noun}`, label: "Title", current, confirmLabel: "Rename", submit });
}

function deleteReason(row: TrackedRow, kind?: ChangeRequestKind): string | undefined {
  if (kind && !kind.deletable) {
    return "The GitHub API does not support deleting pull requests.";
  }
  if (kind && row.canDelete === false) {
    return "Only project owners and administrators can delete merge requests.";
  }
  return rightRefusal(row.canDelete, `delete this ${kind?.noun ?? "issue"}`);
}

function renameReason(row: TrackedRow, noun: string): string | undefined {
  return rightRefusal(row.canUpdate, `rename this ${noun.toLowerCase()}`);
}

async function askDelete({ number }: TrackedRow, remove: TrackedActions["deleteTracked"], kind?: ChangeRequestKind): Promise<void> {
  const noun = kind?.noun ?? "issue";
  const confirming = confirmed({
    title: `Delete ${titleCased(noun)}`,
    message: `Delete ${noun} ${kind?.prefix ?? "#"}${number}?`,
    detail: "It is deleted on the tracker for good, with its comments.",
    confirmLabel: "Delete",
  });
  if (await confirming) {
    await remove();
  }
}

/** Asked because the tracker deletes it for good. */
export function confirmDeleteOnTracker(what: string): Promise<boolean> {
  return confirmed({
    title: `Delete ${titleCased(what)}`,
    message: `Delete this ${what}?`,
    detail: "It is deleted on the tracker for good.",
    confirmLabel: "Delete",
  });
}

/** Closing or reopening it, for its menu, its bar and its comment box; without `run`, `title` says why. */
export function stateAction(row: TrackedRow, noun: string, update: TrackedActions["update"]): ContextMenuAction & { label: string } {
  const verb = row.open ? "Close" : "Reopen";
  const title =
    isRequestRow(row) && row.state === "merged"
      ? `This ${noun.toLowerCase()} is already merged.`
      : rightRefusal(row.open ? row.canClose : row.canReopen, `${verb.toLowerCase()} this ${noun.toLowerCase()}`);
  return { label: `${verb} ${noun}`, title, run: title === undefined ? () => update({ state: row.open ? "closed" : "open" }) : undefined };
}

/** What the menu of an issue's or change request's row and of its tab's row offers, in the order of its
 *  tab's bar (`TrackedBar`), which leaves out marking it as read. `checking`: whether it may be deleted is still being asked. */
export function trackedMenu(
  projectId: string,
  row: TrackedRow,
  kind: ChangeRequestKind | undefined,
  session: ContextMenuEntry,
  actions: Pick<TrackedActions, "rename" | "deleteTracked" | "update">,
  checking = false,
): ContextMenuEntry[] {
  const noun = kind ? titleCased(kind.noun) : isRequestRow(row) ? "Change Request" : "Issue";
  const unnamable = renameReason(row, noun);
  const undeletable = checking ? "Checking whether this account can delete this issue." : deleteReason(row, kind);
  return grouped(
    [
      {
        label: "Rename...",
        title: unnamable,
        run: unnamable ? undefined : () => void askTrackedTitle(row.title, actions.rename, noun),
      },
    ],
    [
      { label: "Open in Browser", run: () => void window.tet.shell.openUrl(row.url) },
      { label: "Copy Link", run: () => void navigator.clipboard.writeText(row.url) },
    ],
    [session],
    [...(row.open ? [trackedReadAction(projectId, row)] : []), stateAction(row, noun, actions.update)],
    // Without its kind, what a change request's host can do is not known yet.
    isRequestRow(row) && !kind
      ? []
      : [{ label: "Delete...", title: undeletable, run: undeletable ? undefined : () => void askDelete(row, actions.deleteTracked, kind) }],
  );
}

/** A menu's entry for an issue: opening its session where it has one, else the agents to send it
 *  to; `refusal` says why it can be sent to none. */
export function trackedSessionEntry(
  session: LinkedSession | undefined,
  agents: readonly AgentInfo[],
  send: (agentId: AgentId) => void,
  refusal?: string,
): ContextMenuEntry {
  return session
    ? { label: "Open Session", run: () => void openLinkedSession(session) }
    : { label: "Send to Agent", title: refusal, entries: refusal === undefined ? promptAgentEntries(agents, send) : undefined };
}

/** A bar's button for the session of what its tab shows: opening it, by its agent's icon, where there is
 *  one, else sending to an agent picked from the list below, off where `refusal` says why. `menu` is drawn beside the bar, whose
 *  stacking it slides out from behind. */
export function useSessionButton(
  session: LinkedSession | undefined,
  agents: readonly AgentInfo[],
  send: (agentId: AgentId) => void,
  refusal?: string,
): { button: React.ReactNode; menu: React.ReactNode } {
  const agentMenu = useAnchoredMenu(barMenuPlace, true);
  return {
    button: session ? (
      <IconButton title="Open Session" onClick={() => void openLinkedSession(session)}>
        <AgentIcon agentId={session.agentId} className="line-icon" />
      </IconButton>
    ) : (
      <button
        type="button"
        className="icon-button"
        title={refusal ?? "Send to Agent"}
        disabled={refusal !== undefined}
        onMouseDown={agentMenu.open}
      >
        <SendIcon />
      </button>
    ),
    menu: agentMenu.render(() => agentMenuEntries(agents, send), "new-tab-menu"),
  };
}

/** The tab's bar, as a file's: its icon, the issue's title, state and number, then what can be done to
 *  it. */
export function TrackedBar({
  detail,
  session,
  actions,
  onClose,
  onLeaveSplit,
}: {
  detail: TrackedDetail;
  session: LinkedSession | undefined;
  actions: TrackedActions;
  onClose: () => void;
  onLeaveSplit: (() => void) | undefined;
}) {
  const agents = useAgents();
  const request = changeRequestOf(detail);
  const noun = trackedNoun(detail);
  const unnamable = renameReason(detail, noun);
  const undeletable = deleteReason(detail, request?.kind);
  const sessionButton = useSessionButton(session, agents, actions.sendToAgent);
  const state = stateAction(detail, noun, actions.update);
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
          <IconButton
            title={unnamable ?? `Rename ${noun}...`}
            disabled={unnamable !== undefined}
            onClick={() => void askTrackedTitle(detail.title, actions.rename, noun)}
          >
            <PencilIcon />
          </IconButton>
          <IconButton title="Open in Browser" onClick={() => void window.tet.shell.openUrl(detail.url)}>
            <RemoteIcon />
          </IconButton>
          <CopyLinkButton url={detail.url} />
          {sessionButton.button}
          <IconButton title={state.title ?? state.label} disabled={!state.run} onClick={() => state.run?.()}>
            {detail.open ? <CloseStateIcon /> : <ReopenStateIcon />}
          </IconButton>
          <IconButton
            title={undeletable ?? `Delete ${noun}...`}
            disabled={undeletable !== undefined}
            onClick={() => void askDelete(detail, actions.deleteTracked, request?.kind)}
          >
            <TrashIcon />
          </IconButton>
          <BarCloseButton onClose={onClose} onLeaveSplit={onLeaveSplit} />
        </div>
      </div>
      {sessionButton.menu}
    </>
  );
}
