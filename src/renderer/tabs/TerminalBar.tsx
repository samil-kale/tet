import type { AgentInfo } from "../../shared/types/agents";
import type { ProjectRef } from "../../shared/types/project";
import type { TabDescriptor } from "../../shared/types/terminals";
import { barMenuPlace, useAnchoredMenu } from "../ui/ContextMenu";
import { IconButton } from "../ui/IconButton";
import {
  AnnotateIcon,
  ArchiveIcon,
  BarCloseIcon,
  EraserIcon,
  HandOverIcon,
  MountFileIcon,
  MountFolderIcon,
  PencilIcon,
  RestartIcon,
  SquareTerminalIcon,
} from "../ui/icons";
import { agentInfo } from "../ui/use-agents";
import { useAnnotate } from "./annotate-views";
import { terminalLabel } from "./pane-tab";
import { LINK_FACES, tabFace, TabIcon } from "./tab-face";
import { focusTerminal, setAnnotating, viewKey } from "./terminal-views";
import type { TerminalActions } from "./use-tab-menu";

interface TerminalBarProps {
  at: ProjectRef;
  terminal: TabDescriptor;
  agents: AgentInfo[];
  actions: TerminalActions;
  /** Takes the tab out of its pane, its session and process kept. */
  onHide: () => void;
}

/** A terminal's bar: its icon and title, then what can be done to it. A click anywhere on it,
 *  its buttons included, gives the terminal the keyboard. */
export function TerminalBar({ at, terminal, agents, actions, onHide }: TerminalBarProps) {
  const { tabId } = terminal;
  const face = tabFace(terminal, agents);
  const { active: annotating } = useAnnotate(viewKey(at, tabId));
  const { linked, restart, clear, mount, rename, archive, handOver, openInTerminal, close } = actions;
  const keepsSession = agentInfo(agents, terminal.agentId)?.hasSessions === true;
  const handOverMenu = useAnchoredMenu(barMenuPlace, true);
  return (
    <>
      <div className="editor-bar" draggable onClick={() => focusTerminal(at, tabId)} title={face.tooltip}>
        <TabIcon face={face} />
        <span className="editor-bar-title">{terminalLabel(terminal, agents)}</span>
        <div className="toolbar editor-bar-actions">
          {rename && (
            <IconButton title={rename.label} disabled={!rename.run} onClick={() => rename.run?.()}>
              <PencilIcon />
            </IconButton>
          )}
          {linked.map(({ kind, label, run }) => {
            const { Icon } = LINK_FACES[kind];
            return (
              <IconButton key={kind} title={label} disabled={!run} onClick={() => run?.()}>
                <Icon />
              </IconButton>
            );
          })}
          {/* Where the feedback has a prompt to go to. */}
          {agentInfo(agents, terminal.agentId)?.takesPrompt === true && (
            <IconButton
              title={annotating ? "Stop Annotating" : "Annotate"}
              active={annotating}
              onClick={() => setAnnotating(at, tabId, !annotating)}
            >
              <AnnotateIcon />
            </IconButton>
          )}
          <IconButton title={restart.label} disabled={!restart.run} onClick={() => restart.run?.()}>
            <RestartIcon />
          </IconButton>
          {clear && (
            <IconButton title={clear.label} disabled={!clear.run} onClick={() => clear.run?.()}>
              <EraserIcon />
            </IconButton>
          )}
          {mount?.map(({ kind, label, run }) => (
            <IconButton key={kind} title={label} disabled={!run} onClick={() => run?.()}>
              {kind === "file" ? <MountFileIcon /> : <MountFolderIcon />}
            </IconButton>
          ))}
          {handOver && (
            <button
              type="button"
              className="icon-button"
              title={handOver.label}
              disabled={!handOver.entries}
              onMouseDown={handOverMenu.open}
            >
              <HandOverIcon />
            </button>
          )}
          {openInTerminal && (
            <IconButton title={openInTerminal.label} disabled={!openInTerminal.run} onClick={() => openInTerminal.run?.()}>
              <SquareTerminalIcon />
            </IconButton>
          )}
          {archive && (
            <IconButton title={archive.label} disabled={!archive.run} onClick={() => archive.run?.()}>
              <ArchiveIcon />
            </IconButton>
          )}
          {/* A session's tab only leaves its pane; its row's close is what deletes the session. */}
          <IconButton title="Close" disabled={!keepsSession && !close.run} onClick={() => (keepsSession ? onHide() : close.run?.())}>
            <BarCloseIcon />
          </IconButton>
        </div>
      </div>
      {handOverMenu.render(() => handOver?.entries ?? [], "new-tab-menu")}
    </>
  );
}
