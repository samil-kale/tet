import type { ReactNode } from "react";
import { RowMark } from "./RowSection";

/**
 * A list beside what its picked row shows, IntelliJ's master-detail (`.master-detail`): its children
 * are the list (`MasterList`) and the picked row's detail.
 */
export function MasterDetail({ children }: { children: ReactNode }) {
  return <div className="master-detail">{children}</div>;
}

/**
 * The list of a `MasterDetail`: its rows (`MasterRow`), then what adds one (`add`, `.master-add`),
 * then what holds for every row at the list's foot (`foot`, `.master-foot`: the Environment tab's
 * storage).
 */
export function MasterList({ add, foot, children }: { add?: ReactNode; foot?: ReactNode; children: ReactNode }) {
  return (
    <div className="master-list">
      {children}
      {add && <div className="master-add">{add}</div>}
      {foot && <div className="master-foot">{foot}</div>}
    </div>
  );
}

interface MasterRowProps {
  label: string;
  /** A second line under the label, which makes the row two lines tall (`.two-line`). */
  detail?: string;
  /** Beside the label, smaller (`.list-extra`): the default profile's "Default". */
  extra?: string;
  active: boolean;
  /** Dimmed, and a click picks nothing: a run holds the list, or the row cannot be picked. */
  disabled?: boolean;
  /** On hover; the label where not given, which a long one fades out of. */
  title?: string;
  /** What cannot work as it stands (`RowMark`). */
  mark?: string;
  onSelect: () => void;
  /** After the mark: the row's own button, `isolated` from the row's click (a removal). */
  action?: ReactNode;
}

/** A row of a `MasterList`, picked by a click. */
export function MasterRow({ label, detail, extra, active, disabled, title, mark, onSelect, action }: MasterRowProps) {
  return (
    <div
      className={`list-row master-row${detail !== undefined ? " two-line" : ""}${active ? " active" : ""}${disabled ? " disabled" : ""}`}
      title={title ?? label}
      onClick={disabled ? undefined : onSelect}
    >
      <span className="list-main">
        <span className="list-label">{label}</span>
        {detail !== undefined && <span className="list-detail">{detail}</span>}
        {extra !== undefined && <span className="list-extra">{extra}</span>}
      </span>
      <RowMark title={mark} />
      {action}
    </div>
  );
}
