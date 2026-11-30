import { useEffect, useState } from "react";
import { IconButton } from "./IconButton";
import { CheckIcon, CopyIcon } from "./icons";

/** How long the button shows its check once it copied. */
const COPIED_MS = 1500;

/**
 * Copies `url`, a check standing in for its icon a moment after: a notice's link, an issue's or
 * change request's page. Its click is kept from a notice it stands in, which opens on a click of its
 * own.
 */
export function CopyLinkButton({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) {
      return;
    }
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <IconButton title="Copy Link" isolated onClick={() => void navigator.clipboard.writeText(url).then(() => setCopied(true))}>
      {copied ? <CheckIcon /> : <CopyIcon />}
    </IconButton>
  );
}
