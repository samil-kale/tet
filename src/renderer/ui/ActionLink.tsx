import type { ReactNode } from "react";

interface ActionLinkProps {
  onClick: () => void;
  disabled?: boolean;
  title?: string;
  children: ReactNode;
}

/** An action drawn as a link, for a secondary step beside a form. */
export function ActionLink({ onClick, disabled, title, children }: ActionLinkProps) {
  return (
    <button type="button" className="action-link" title={title} disabled={disabled} onClick={onClick}>
      {children}
    </button>
  );
}
