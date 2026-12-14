import { memo, useState } from "react";
import { mediaWords, type ContactMessage, type MessageMedia, type WhatsAppMessage } from "../../../shared/types/contacts";
import type { TrackedSession } from "../../../shared/types/terminals";
import { AgentIcon } from "../../ui/agent-icons";
import { IconButton } from "../../ui/IconButton";
import { DownloadIcon, SendIcon } from "../../ui/icons";
import { notify } from "../../ui/Notices";
import { openTrackedSession } from "../editor-tab";
import { timeOf } from "./contact-words";

/** A message's media as its bubble holds it: its words until asked for, then fetched and shown. */
type MediaState = { kind: "idle" } | { kind: "loading" } | { kind: "shown"; dataUrl: string };

/** Opens a message's media, or a mail's attachment by its `part`, with the system's own app; a notice
 *  when it cannot. */
export async function openMedia(contactId: number, messageId: string, part?: string): Promise<void> {
  const result = await window.tet.contacts.openMedia(contactId, messageId, part);
  if (!result.ok) {
    notify("error", `Could not open the ${part === undefined ? "media" : "attachment"}: ${result.error}`);
  }
}

/**
 * A message's media: its words and a button to fetch it, then the picture, video or recording itself.
 * A document opens in the system's own app, as does media too large to show here. Fetched only once
 * asked for, as WhatsApp keeps it on its servers until then.
 */
function MediaView({ contactId, messageId, media }: { contactId: number; messageId: string; media: MessageMedia }) {
  const [state, setState] = useState<MediaState>({ kind: "idle" });
  const words = mediaWords(media);
  if (media.kind === "document") {
    return (
      <button type="button" className="message-media-button" title="Open" onClick={() => void openMedia(contactId, messageId)}>
        <DownloadIcon className="line-icon" />
        <span className="message-media-words">{words}</span>
      </button>
    );
  }
  if (state.kind === "shown") {
    switch (media.kind) {
      case "image":
      case "sticker":
        return <img className={`message-media message-${media.kind}`} src={state.dataUrl} alt={words} />;
      case "video":
        return <video className="message-media" src={state.dataUrl} controls />;
      case "audio":
      case "voice":
        return <audio className="message-audio" src={state.dataUrl} controls />;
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
    >
      <DownloadIcon className="line-icon" />
      <span className="message-media-words">{words}</span>
    </button>
  );
}

/**
 * A message's row: the contact's on the left, the user's own on the right. A message of the contact
 * offers, on hover, to go to an agent (`onSend`), or the contact's session where it has one, as an
 * issue's row does.
 */
export function MessageRow({
  message,
  session,
  onSend,
  children,
}: {
  message: ContactMessage;
  session: TrackedSession | undefined;
  onSend: (event: React.MouseEvent, message: ContactMessage) => void;
  children: React.ReactNode;
}) {
  const own = message.fromMe;
  const deleted = message.channel === "whatsapp" && message.deleted;
  return (
    <div className={`message-row${own ? " own" : ""}`}>
      {children}
      {!own &&
        !deleted &&
        (session ? (
          <IconButton title="Open Session" className="message-row-action" onClick={() => void openTrackedSession(session)}>
            <AgentIcon agentId={session.agentId} className="line-icon" />
          </IconButton>
        ) : (
          <button
            type="button"
            className="icon-button message-row-action"
            title="Send to Agent"
            onClick={(event) => onSend(event, message)}
          >
            <SendIcon />
          </button>
        ))}
    </div>
  );
}

/** One WhatsApp message: its media, text and time, in a row of its own (`MessageRow`). */
export const MessageBubble = memo(function MessageBubble({
  contactId,
  message,
  session,
  onSend,
}: {
  contactId: number;
  message: WhatsAppMessage;
  session: TrackedSession | undefined;
  onSend: (event: React.MouseEvent, message: ContactMessage) => void;
}) {
  const own = message.fromMe;
  return (
    <MessageRow message={message} session={session} onSend={onSend}>
      <div className={`message-bubble${own ? " own" : ""}`}>
        {message.deleted ? (
          <span className="message-deleted">This message was deleted.</span>
        ) : (
          <>
            {message.media && <MediaView contactId={contactId} messageId={message.id} media={message.media} />}
            {message.text && <span className="message-text">{message.text}</span>}
          </>
        )}
        <span className="message-time">
          {message.edited && "Edited · "}
          {timeOf(message.at)}
        </span>
      </div>
    </MessageRow>
  );
});
