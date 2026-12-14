import { memo, useState } from "react";
import { mediaWords, type ContactMessage, type MessageMedia, type WhatsAppMessage } from "../../../shared/types/contacts";
import type { TrackedSession } from "../../../shared/types/terminals";
import { AgentIcon } from "../../ui/agent-icons";
import { IconButton } from "../../ui/IconButton";
import { DownloadIcon, DoneIcon, MailIcon, SendIcon, WhatsAppIcon } from "../../ui/icons";
import { notify } from "../../ui/Notices";
import { openTrackedSession } from "../editor-tab";
import { timeOf } from "./contact-words";

/** A message's media as its card holds it: its words until asked for, then fetched and shown. */
type MediaState = { kind: "idle" } | { kind: "loading" } | { kind: "shown"; dataUrl: string };

/** Opens a message's media, or a mail's attachment by its `part`, with the system's own app; a notice
 *  when it cannot. */
export async function openMedia(contactId: number, messageId: string, part?: string): Promise<void> {
  const result = await window.tet.contacts.openMedia(contactId, messageId, part);
  if (!result.ok) {
    notify("error", `Could not open the ${part === undefined ? "media" : "attachment"}: ${result.error}`);
  }
}

/** Saves a copy of a message's media, or of a mail's attachment by its `part`, where the user picks; a
 *  notice of the file saved, or of what refused it. */
export async function saveMedia(contactId: number, messageId: string, part?: string): Promise<void> {
  const result = await window.tet.contacts.saveMedia(contactId, messageId, part);
  if (!result.ok) {
    notify("error", `Could not save the ${part === undefined ? "media" : "attachment"}: ${result.error}`);
  } else if (result.saved !== undefined) {
    notify("info", `Saved ${result.saved}`);
  }
}

/** Marks a message done, or no longer; a notice when main refuses. */
async function setDone(contactId: number, messageId: string, done: boolean): Promise<void> {
  const result = await window.tet.contacts.setDone(contactId, messageId, done);
  if (!result.ok) {
    notify("error", result.error);
  }
}

/** A message's media, or a mail's attachment by its `part`, as its menu is opened on (`ContactView`). */
export interface MediaRef {
  messageId: string;
  part?: string;
}

/**
 * A message's media: its words and a button to fetch it, then the picture, video or recording itself,
 * a picture opened in the system's own app on a click. A document opens there, as does media too large
 * to show here. Fetched only once asked for, as WhatsApp keeps it on its servers until then. A right
 * click opens its menu (`onMenu`).
 */
function MediaView({
  contactId,
  messageId,
  media,
  onMenu,
}: {
  contactId: number;
  messageId: string;
  media: MessageMedia;
  onMenu: (event: React.MouseEvent, media: MediaRef) => void;
}) {
  const [state, setState] = useState<MediaState>({ kind: "idle" });
  const words = mediaWords(media);
  const onContextMenu = (event: React.MouseEvent): void => onMenu(event, { messageId });
  if (media.kind === "document") {
    return (
      <button
        type="button"
        className="message-media-button"
        title="Open"
        onClick={() => void openMedia(contactId, messageId)}
        onContextMenu={onContextMenu}
      >
        <DownloadIcon className="line-icon" />
        <span className="message-media-words">{words}</span>
      </button>
    );
  }
  if (state.kind === "shown") {
    switch (media.kind) {
      case "image":
      case "sticker":
        return (
          <img
            className={`message-media message-${media.kind}`}
            src={state.dataUrl}
            alt={words}
            title="Open"
            onClick={() => void openMedia(contactId, messageId)}
            onContextMenu={onContextMenu}
          />
        );
      case "video":
        return <video className="message-media" src={state.dataUrl} controls onContextMenu={onContextMenu} />;
      case "audio":
      case "voice":
        return <audio className="message-audio" src={state.dataUrl} controls onContextMenu={onContextMenu} />;
    }
  }
  const fetch = async (): Promise<void> => {
    setState({ kind: "loading" });
    const result = await window.tet.contacts.media(contactId, messageId);
    if (!result.ok) {
      setState({ kind: "idle" });
      notify("error", `Could not load the media: ${result.error}`);
    } else if ("dataUrl" in result) {
      setState({ kind: "shown", dataUrl: result.dataUrl });
    } else {
      setState({ kind: "idle" });
      await openMedia(contactId, messageId);
    }
  };
  return (
    <button
      type="button"
      className="message-media-button"
      title={media.kind === "image" || media.kind === "sticker" ? "Show" : "Play"}
      disabled={state.kind === "loading"}
      onClick={() => void fetch()}
      onContextMenu={onContextMenu}
    >
      <DownloadIcon className="line-icon" />
      <span className="message-media-words">{words}</span>
    </button>
  );
}

/**
 * A message's card, drawn as an issue's comment is (`.tracked-card`): headed by its channel and time,
 * the contact's on the left, the user's own on the right. A message of the contact offers in its head
 * to go to an agent (`onSend`), or the contact's session where it has one, and to be marked done.
 */
export function MessageCard({
  contactId,
  message,
  session,
  onSend,
  children,
}: {
  contactId: number;
  message: ContactMessage;
  session: TrackedSession | undefined;
  onSend: (event: React.MouseEvent, message: ContactMessage) => void;
  children: React.ReactNode;
}) {
  const own = message.fromMe;
  const deleted = message.channel === "whatsapp" && message.deleted;
  const edited = message.channel === "whatsapp" && message.edited;
  return (
    <div className={`message-card${own ? " own" : ""}`}>
      <div className="tracked-card-header">
        <span className="tracked-card-title message-card-when">
          {message.channel === "mail" ? <MailIcon className="line-icon" /> : <WhatsAppIcon className="line-icon" />}
          {edited && "Edited · "}
          {timeOf(message.at)}
        </span>
        {!own && !deleted && (
          <>
            {session ? (
              <IconButton title="Open Session" onClick={() => void openTrackedSession(session)}>
                <AgentIcon agentId={session.agentId} className="line-icon" />
              </IconButton>
            ) : (
              <button type="button" className="icon-button" title="Send to Agent" onClick={(event) => onSend(event, message)}>
                <SendIcon />
              </button>
            )}
            <IconButton
              title={message.done ? "Mark as Not Done" : "Mark as Done"}
              active={message.done}
              className="message-done"
              onClick={() => void setDone(contactId, message.id, !message.done)}
            >
              <DoneIcon />
            </IconButton>
          </>
        )}
      </div>
      <div className="message-card-body">{children}</div>
    </div>
  );
}

/** One WhatsApp message: its media and text, in a card of its own (`MessageCard`). */
export const WhatsAppCard = memo(function WhatsAppCard({
  contactId,
  message,
  session,
  onSend,
  onMediaMenu,
}: {
  contactId: number;
  message: WhatsAppMessage;
  session: TrackedSession | undefined;
  onSend: (event: React.MouseEvent, message: ContactMessage) => void;
  onMediaMenu: (event: React.MouseEvent, media: MediaRef) => void;
}) {
  return (
    <MessageCard contactId={contactId} message={message} session={session} onSend={onSend}>
      {message.deleted ? (
        <span className="message-deleted">This message was deleted.</span>
      ) : (
        <>
          {message.media && <MediaView contactId={contactId} messageId={message.id} media={message.media} onMenu={onMediaMenu} />}
          {message.text && <span className="message-text">{message.text}</span>}
        </>
      )}
    </MessageCard>
  );
});
