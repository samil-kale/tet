import { memo, useCallback, type MouseEvent } from "react";
import type { ProjectRef } from "../../shared/types/project";
import { AgentIcon } from "../ui/agent-icons";
import type { AnnotateHover } from "../ui/annotate/annotation";
import { AnnotatePopup } from "../ui/annotate/AnnotatePopup";
import { AnnotationPills } from "../ui/annotate/AnnotationPills";
import { SEPARATOR, type ContextMenuEntry } from "../ui/ContextMenu";
import { SendIcon } from "../ui/icons";
import {
  annotatedPaths,
  annotateTargets,
  clearAnnotations,
  editComment,
  removeAnnotation,
  sendAnnotations,
  setHover,
  useAnnotatedTab,
  useAnnotations,
} from "./annotate-views";
import { hasUnsaved } from "./editor-views";

function targetEntries(ref: ProjectRef): ContextMenuEntry[] {
  // The agent reads the files off the disk.
  if (hasUnsaved(ref, annotatedPaths(ref))) {
    return [{ label: "Save the annotated files to send" }];
  }
  const entries = annotateTargets(ref).map(({ tabId, agentId, label, waiting }): ContextMenuEntry => ({
    label,
    icon: <AgentIcon agentId={agentId} className="line-icon" />,
    run: waiting ? undefined : () => void sendAnnotations(ref, tabId),
  }));
  return entries.length > 0 ? entries : [{ label: "No agent running" }];
}

/** The menu of `SendAnnotationsButton`: the agents' tabs the annotations can be sent to, and dropping
 *  them all. */
export function annotationEntries(ref: ProjectRef): ContextMenuEntry[] {
  return [...targetEntries(ref), SEPARATOR, { label: "Remove All Annotations", run: () => clearAnnotations(ref) }];
}

interface SendAnnotationsButtonProps {
  at: ProjectRef;
  /** Opens the menu of `annotationEntries`, the tab's to draw: it slides out from behind the bar. */
  onOpen: (event: MouseEvent<HTMLElement>) => void;
}

/** For all of the repository's or worktree's annotations, those on files no tab shows included. */
export function SendAnnotationsButton({ at, onOpen }: SendAnnotationsButtonProps) {
  const count = useAnnotations(at).length;
  const title = count === 0 ? "Send to Agent" : `Send ${count} ${count === 1 ? "Annotation" : "Annotations"} to Agent`;
  return (
    <button type="button" className="icon-button" title={title} disabled={count === 0} onMouseDown={onOpen}>
      <SendIcon />
    </button>
  );
}

/** The annotations of the file in the tab: the pills over its editors, and the popup of the comment
 *  under the pointer. The marks are monaco's (`annotate-views.ts`). */
export const AnnotateMarks = memo(function AnnotateMarks({ at, tabId }: { at: ProjectRef; tabId: string }) {
  const { surfaces, hover } = useAnnotatedTab(tabId);
  const annotations = useAnnotations(at);
  const hovered = hover && annotations.find(({ id }) => id === hover.id);
  const hoverPill = useCallback((over: AnnotateHover | undefined) => setHover(tabId, over), [tabId]);
  const remove = useCallback((annotationId: number) => removeAnnotation(tabId, annotationId), [tabId]);
  const edit = useCallback((annotationId: number) => void editComment(tabId, annotationId), [tabId]);
  return (
    <>
      {surfaces.map(({ layer, pills }, index) => (
        <AnnotationPills key={index} pills={pills} layer={layer} onHover={hoverPill} onRemove={remove} onEdit={edit} />
      ))}
      {hover && hovered && (
        <AnnotatePopup x={hover.x} y={hover.y}>
          {hovered.comment}
        </AnnotatePopup>
      )}
    </>
  );
});
