import type { ReactNode } from "react";

interface ActionLinkProps {
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
}

/** An action drawn as a link, for a secondary step beside a form. */
export function ActionLink({ onClick, disabled, children }: ActionLinkProps) {
  return (
    <button type="button" className="action-link" disabled={disabled} onClick={onClick}>
      {children}
    </button>
  );
}
