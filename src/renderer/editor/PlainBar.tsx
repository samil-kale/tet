import { BarCloseButton } from "../ui/BarCloseButton";

/** The bar of a tab with nothing to act on, what it shows being unread or gone: its icon, its name as
 *  its row has it, and closing it. */
export function PlainBar({
  icon,
  title,
  onClose,
  onLeaveSplit,
}: {
  icon: React.ReactNode;
  title: string;
  onClose: () => void;
  onLeaveSplit: (() => void) | undefined;
}) {
  return (
    <div className="editor-bar" draggable>
      <span className="tab-icon-box">{icon}</span>
      <span className="editor-bar-title" title={title}>
        {title}
      </span>
      <div className="toolbar editor-bar-actions">
        <BarCloseButton onClose={onClose} onLeaveSplit={onLeaveSplit} />
      </div>
    </div>
  );
}
