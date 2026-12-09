import { memo, useState } from "react";
import { mediaWords, type ChatMedia, type ChatMessage } from "../../../shared/types/chats";
import type { TrackedSession } from "../../../shared/types/terminals";
import { AgentIcon } from "../../ui/agent-icons";
import { IconButton } from "../../ui/IconButton";
import { DownloadIcon, SendIcon } from "../../ui/icons";
import { notify } from "../../ui/Notices";
import { openTrackedSession } from "../editor-tab";
import { timeOf } from "./chat-words";

/** A message's media as its bubble holds it: its words until asked for, then fetched and shown. */
type MediaState = { kind: "idle" } | { kind: "loading" } | { kind: "shown"; dataUrl: string };

/** Opens the media with the system's own app; a notice when it cannot. */
async function openMedia(contactId: number, messageId: string): Promise<void> {
  const result = await window.tet.whatsapp.openMedia(contactId, messageId);
  if (!result.ok) {
    notify("error", `Could not open the media: ${result.error}`);
  }
}

/**
 * A message's media: its words and a button to fetch it, then the picture, video or recording itself.
 * A document opens in the system's own app, as does media too large to show here. Fetched only once
 * asked for, as WhatsApp keeps it on its servers until then.
 */
function MediaView({ contactId, messageId, media }: { contactId: number; messageId: string; media: ChatMedia }) {
  const [state, setState] = useState<MediaState>({ kind: "idle" });
  const words = mediaWords(media);
  if (media.kind === "document") {
    return (
      <button type="button" className="chat-media-button" title="Open" onClick={() => void openMedia(contactId, messageId)}>
        <DownloadIcon className="line-icon" />
        <span className="chat-media-words">{words}</span>
      </button>
    );
  }
  if (state.kind === "shown") {
    switch (media.kind) {
      case "image":
      case "sticker":
        return <img className={`chat-media chat-${media.kind}`} src={state.dataUrl} alt={words} />;
      case "video":
        return <video className="chat-media" src={state.dataUrl} controls />;
      case "audio":
      case "voice":
        return <audio className="chat-audio" src={state.dataUrl} controls />;
    }
  }
  const fetch = async (): Promise<void> => {
    setState({ kind: "loading" });
    const result = await window.tet.whatsapp.media(contactId, messageId);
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
      className="chat-media-button"
      title={media.kind === "image" || media.kind === "sticker" ? "Show" : "Play"}
      disabled={state.kind === "loading"}
      onClick={() => void fetch()}
    >
      <DownloadIcon className="line-icon" />
      <span className="chat-media-words">{words}</span>
    </button>
  );
}

/**
 * One message: the contact's on the left, the user's own on the right, its media, text and time. A
 * message of the contact offers, on hover, to go to an agent (`onSend`), or the contact's session
 * where it has one, as an issue's row does.
 */
export const ChatBubble = memo(function ChatBubble({
  contactId,
  message,
  session,
  onSend,
}: {
  contactId: number;
  message: ChatMessage;
  session: TrackedSession | undefined;
  onSend: (event: React.MouseEvent, message: ChatMessage) => void;
}) {
  const own = message.fromMe;
  return (
    <div className={`chat-row${own ? " own" : ""}`}>
      <div className={`chat-bubble${own ? " own" : ""}`}>
        {message.deleted ? (
          <span className="chat-deleted">This message was deleted.</span>
        ) : (
          <>
            {message.media && <MediaView contactId={contactId} messageId={message.id} media={message.media} />}
            {message.text && <span className="chat-text">{message.text}</span>}
          </>
        )}
        <span className="chat-time">
          {message.edited && "Edited · "}
          {timeOf(message.at)}
        </span>
      </div>
      {!own &&
        !message.deleted &&
        (session ? (
          <IconButton title="Open Session" className="chat-row-action" onClick={() => void openTrackedSession(session)}>
            <AgentIcon agentId={session.agentId} className="line-icon" />
          </IconButton>
        ) : (
          <button type="button" className="icon-button chat-row-action" title="Send to Agent" onClick={(event) => onSend(event, message)}>
            <SendIcon />
          </button>
        ))}
    </div>
  );
});
