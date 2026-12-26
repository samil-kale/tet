import type { AgentInfo } from "../../shared/types/agents";
import type { ProjectRef } from "../../shared/types/project";
import type { TabDescriptor } from "../../shared/types/terminals";
import { barMenuPlace, useAnchoredMenu } from "../ui/ContextMenu";
import { IconButton } from "../ui/IconButton";
import { AnnotateIcon, ArchiveIcon, CloseIcon, EraserIcon, HandOverIcon, PencilIcon, RestartIcon } from "../ui/icons";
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
}

/** A terminal's bar, as an editor tab draws its own: its icon and title, then what its menu offers most
 *  often. A click anywhere on it, its buttons included, gives the terminal the keyboard. */
export function TerminalBar({ at, terminal, agents, actions }: TerminalBarProps) {
  const { tabId } = terminal;
  const face = tabFace(terminal, agents);
  const { active: annotating } = useAnnotate(viewKey(at, tabId));
  const { linked, restart, clear, rename, archive, handOver, close } = actions;
  const handOverMenu = useAnchoredMenu(barMenuPlace, true);
  return (
    <>
      <div className="editor-bar" draggable onClick={() => focusTerminal(at, tabId)} title={face.tooltip}>
        <TabIcon face={face} />
        <span className="editor-bar-title">{terminalLabel(terminal, agents)}</span>
        <div className="toolbar editor-bar-actions">
          {linked.map(({ kind, label, run }) => {
            const { Icon } = LINK_FACES[kind];
            return (
              <IconButton key={kind} title={label} disabled={!run} onClick={() => run?.()}>
                <Icon />
              </IconButton>
            );
          })}
          {/* Where the feedback has a prompt to go to, as in the menu; here it also ends the mode. */}
          {agentInfo(agents, terminal.agentId)?.takesPrompt === true && (
            <IconButton title="Annotate" active={annotating} onClick={() => setAnnotating(at, tabId, !annotating)}>
              <AnnotateIcon />
            </IconButton>
          )}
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
          {rename && (
            <IconButton title={rename.label} disabled={!rename.run} onClick={() => rename.run?.()}>
              <PencilIcon />
            </IconButton>
          )}
          {clear && (
            <IconButton title={clear.label} disabled={!clear.run} onClick={() => clear.run?.()}>
              <EraserIcon />
            </IconButton>
          )}
          <IconButton title={restart.label} disabled={!restart.run} onClick={() => restart.run?.()}>
            <RestartIcon />
          </IconButton>
          {archive && (
            <IconButton title={archive.label} disabled={!archive.run} onClick={() => archive.run?.()}>
              <ArchiveIcon />
            </IconButton>
          )}
          <IconButton title={close.label} disabled={!close.run} onClick={() => close.run?.()}>
            <CloseIcon />
          </IconButton>
        </div>
      </div>
      {handOverMenu.render(() => handOver?.entries ?? [], "new-tab-menu")}
    </>
  );
}
