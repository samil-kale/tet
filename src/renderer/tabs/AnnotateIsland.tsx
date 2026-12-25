import { memo } from "react";
import { COMMENT_ACTION, DELETE_ACTION } from "../ui/annotate/annotation";
import { IconButton } from "../ui/IconButton";
import { CloseIcon, EraserIcon, MessageIcon, SendIcon } from "../ui/icons";
import { commentOnSelection, markSelection, sendAnnotations, stopAnnotating } from "./annotate-views";

interface AnnotateIslandProps {
  viewKey: string;
  /** Text is selected, for the marks to take. */
  selected: boolean;
  /** How many annotations there are to send. */
  count: number;
  /** The agent stands on a question: what is typed would land in a list of answers, so nothing is
   *  sent. */
  waiting: boolean;
  /** The mode has ended: the island slides out. */
  closing: boolean;
  /** The tab is on screen; hidden while it is not. */
  shown: boolean;
}

/**
 * The annotate mode's island, hanging from the terminal's bar at its right end, below the bar's own
 * buttons (`AnnotateOverlay` draws it): what marks the selection, what sends the annotations and what
 * cancels the mode (every annotation goes with it).
 * Its props hold still while the pointer hovers or the menu opens, which it need not draw for.
 */
export const AnnotateIsland = memo(function AnnotateIsland({ viewKey, selected, count, waiting, closing, shown }: AnnotateIslandProps) {
  return (
    <div className={`annotate-island${closing ? " closing" : ""}${shown ? "" : " hidden"}`}>
      <div className="toolbar">
        <IconButton title={COMMENT_ACTION} disabled={!selected} onClick={() => void commentOnSelection(viewKey)}>
          <MessageIcon />
        </IconButton>
        <IconButton title={DELETE_ACTION} disabled={!selected} onClick={() => markSelection(viewKey, "delete")}>
          <EraserIcon />
        </IconButton>
        <IconButton
          title={waiting ? "The agent is waiting for an answer" : "Send to Agent"}
          disabled={count === 0 || waiting}
          onClick={() => sendAnnotations(viewKey)}
        >
          <SendIcon />
        </IconButton>
        <IconButton title="Cancel" onClick={() => stopAnnotating(viewKey)}>
          <CloseIcon />
        </IconButton>
      </div>
    </div>
  );
});
