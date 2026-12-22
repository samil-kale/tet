import { memo, useCallback, useState } from "react";
import type { AgentInfo } from "../../../shared/types/agents";
import type { NoteMessage } from "../../../shared/types/contacts";
import type { ProjectRef } from "../../../shared/types/project";
import type { LinkedSession } from "../../../shared/types/terminals";
import { confirmed } from "../../ui/Dialog";
import { IconButton } from "../../ui/IconButton";
import { PencilIcon, TrashIcon } from "../../ui/icons";
import { notify } from "../../ui/Notices";
import { useTextContextMenu } from "../../ui/use-text-context-menu";
import { setTrackedDraft } from "../editor-views";
import { useDraft } from "../tracked/ThreadCards";
import { attachmentWords } from "./contact-words";
import { MediaButton, MessageCard, openMedia, type MediaRef } from "./MessageCard";

/** Deletes the note once the user confirmed it; a notice when main refuses. */
async function deleteNote(contactId: number, noteId: string): Promise<void> {
  const answer = await confirmed({
    title: "Delete note",
    message: "Delete this note?",
    detail: "It is deleted for good, with its files.",
    confirmLabel: "Delete",
  });
  if (!answer) {
    return;
  }
  const result = await window.tet.contacts.removeNote(contactId, noteId);
  if (!result.ok) {
    notify("error", `Could not delete the note: ${result.error}`);
  }
}

/**
 * A note the user posted in a contact's timeline: its text and its files, each opened in the system's
 * own app, a right click opening its menu (`onMediaMenu`). In a card of its own (`MessageCard`), whose
 * head also edits its text, in the card as an issue's comment is, and deletes it.
 */
export const NoteCard = memo(function NoteCard({
  at,
  tabId,
  contactId,
  message,
  session,
  agents,
  hasTracker,
  onMediaMenu,
}: {
  at: ProjectRef;
  tabId: string;
  contactId: number;
  message: NoteMessage;
  session: LinkedSession | undefined;
  agents: readonly AgentInfo[];
  hasTracker: boolean;
  onMediaMenu: (event: React.MouseEvent, media: MediaRef) => void;
}) {
  const [draft, setDraft] = useState<string>();
  const [busy, setBusy] = useState(false);
  const onDraft = useCallback((key: string, drafting: boolean) => setTrackedDraft(tabId, key, drafting), [tabId]);
  useDraft(onDraft, draft !== undefined);
  const textMenu = useTextContextMenu(setDraft);
  const savable = !busy && draft !== undefined && (draft.trim() !== "" || message.attachments.length > 0);
  const save = async (): Promise<void> => {
    if (draft === undefined) {
      return;
    }
    setBusy(true);
    const result = await window.tet.contacts.editNote(contactId, message.id, draft);
    if (result.ok) {
      setDraft(undefined);
    } else {
      notify("error", `Could not save the note: ${result.error}`);
    }
    setBusy(false);
  };
  return (
    <MessageCard
      at={at}
      contactId={contactId}
      message={message}
      session={session}
      agents={agents}
      hasTracker={hasTracker}
      actions={
        <>
          <IconButton title="Edit" disabled={draft !== undefined} onClick={() => setDraft(message.text)}>
            <PencilIcon />
          </IconButton>
          <IconButton title="Delete..." disabled={busy} onClick={() => void deleteNote(contactId, message.id)}>
            <TrashIcon />
          </IconButton>
        </>
      }
    >
      {draft !== undefined ? (
        <div className="tracked-comment">
          <textarea
            aria-label="Note"
            value={draft}
            disabled={busy}
            onChange={(event) => setDraft(event.target.value)}
            onContextMenu={textMenu.onContextMenu}
          />
          {textMenu.menu}
          <div className="tracked-line">
            <button type="button" className="button secondary" disabled={busy} onClick={() => setDraft(undefined)}>
              Cancel
            </button>
            <button type="button" className="button" disabled={!savable} onClick={() => void save()}>
              Save
            </button>
          </div>
        </div>
      ) : (
        message.text && <span className="message-text">{message.text}</span>
      )}
      {message.attachments.length > 0 && (
        <div className="mail-attachments">
          {message.attachments.map((attachment) => (
            <MediaButton
              key={attachment.part}
              title="Open"
              words={attachmentWords(attachment)}
              onClick={() => void openMedia(contactId, message.id, attachment.part)}
              onContextMenu={(event) => onMediaMenu(event, { messageId: message.id, part: attachment.part })}
            />
          ))}
        </div>
      )}
    </MessageCard>
  );
});
