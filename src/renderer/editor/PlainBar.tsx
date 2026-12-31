import { IconButton } from "../ui/IconButton";
import { BarCloseIcon } from "../ui/icons";

/** The bar of a tab with nothing to act on, what it shows being unread or gone: its icon, its name as
 *  its row has it, and closing it. */
export function PlainBar({ icon, title, onClose }: { icon: React.ReactNode; title: string; onClose: () => void }) {
  return (
    <div className="editor-bar" draggable>
      <span className="tab-icon-box">{icon}</span>
      <span className="editor-bar-title" title={title}>
        {title}
      </span>
      <div className="toolbar editor-bar-actions">
        <IconButton title="Close" onClick={onClose}>
          <BarCloseIcon />
        </IconButton>
      </div>
    </div>
  );
}
