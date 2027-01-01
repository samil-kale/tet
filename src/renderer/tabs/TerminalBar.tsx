import type { AgentInfo } from "../../shared/types/agents";
import type { ProjectRef } from "../../shared/types/project";
import type { TabDescriptor } from "../../shared/types/terminals";
import { barMenuPlace, useAnchoredMenu } from "../ui/ContextMenu";
import { BarCloseButton } from "../ui/BarCloseButton";
import { IconButton } from "../ui/IconButton";
import {
  AnnotateIcon,
  ArchiveIcon,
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
  /** Moves the tab out of the split view, in place of closing it; none where it cannot. */
  onLeaveSplit: (() => void) | undefined;
}

/** A terminal's bar: its icon and title, then what can be done to it. A click anywhere on it,
 *  its buttons included, gives the terminal the keyboard. */
export function TerminalBar({ at, terminal, agents, actions, onLeaveSplit }: TerminalBarProps) {
  const { tabId } = terminal;
  const face = tabFace(terminal, agents);
  const { active: annotating } = useAnnotate(viewKey(at, tabId));
  const { linked, restart, clear, mount, rename, archive, handOver, openInTerminal, close } = actions;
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
          <BarCloseButton title={close.label} onClose={() => close.run?.()} onLeaveSplit={onLeaveSplit} />
        </div>
      </div>
      {handOverMenu.render(() => handOver?.entries ?? [], "new-tab-menu")}
    </>
  );
}
