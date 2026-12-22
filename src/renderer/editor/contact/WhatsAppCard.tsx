import { memo, useState } from "react";
import type { AgentInfo } from "../../../shared/types/agents";
import { mediaWords, type MessageMedia, type WhatsAppMessage } from "../../../shared/types/contacts";
import type { ProjectRef } from "../../../shared/types/project";
import type { LinkedSession } from "../../../shared/types/terminals";
import { notify } from "../../ui/Notices";
import { MediaButton, MessageCard, openMedia, react, type MediaRef } from "./MessageCard";

/** A message's media as its card holds it: its words until asked for, then fetched and shown. */
type MediaState = { kind: "idle" } | { kind: "loading" } | { kind: "shown"; dataUrl: string };

/**
 * A message's media: its words and a button to fetch it, then the picture, video or recording itself,
 * a picture opened in the system's own app on a click. A document opens there, as does media too large
 * to show here. Read only once asked for, from TET's copy or else from WhatsApp's servers. A right
 * click opens its menu (`onMenu`). Media that can be fetched no more (`gone`) is its words alone.
 */
function MediaView({
  contactId,
  messageId,
  media,
  gone,
  onMenu,
}: {
  contactId: number;
  messageId: string;
  media: MessageMedia;
  gone: boolean;
  onMenu: (event: React.MouseEvent, media: MediaRef) => void;
}) {
  const [state, setState] = useState<MediaState>({ kind: "idle" });
  const words = mediaWords(media);
  const onContextMenu = (event: React.MouseEvent): void => onMenu(event, { messageId });
  if (gone) {
    return (
      <MediaButton title="WhatsApp's copy has expired and your phone no longer has it" words={`${words} · No longer available`} disabled />
    );
  }
  if (media.kind === "document") {
    return <MediaButton title="Open" words={words} onClick={() => void openMedia(contactId, messageId)} onContextMenu={onContextMenu} />;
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
    <MediaButton
      title={media.kind === "image" || media.kind === "sticker" ? "Show" : "Play"}
      words={words}
      disabled={state.kind === "loading"}
      onClick={() => void fetch()}
      onContextMenu={onContextMenu}
    />
  );
}

/** One WhatsApp message: its media, its text and the reactions to it, the user's own taken back by a
 *  press, in a card of its own (`MessageCard`). */
export const WhatsAppCard = memo(function WhatsAppCard({
  at,
  contactId,
  message,
  session,
  agents,
  hasTracker,
  onMediaMenu,
}: {
  at: ProjectRef;
  contactId: number;
  message: WhatsAppMessage;
  session: LinkedSession | undefined;
  agents: readonly AgentInfo[];
  hasTracker: boolean;
  onMediaMenu: (event: React.MouseEvent, media: MediaRef) => void;
}) {
  return (
    <MessageCard at={at} contactId={contactId} message={message} session={session} agents={agents} hasTracker={hasTracker}>
      {message.deleted ? (
        <span className="message-deleted">This message was deleted.</span>
      ) : (
        <>
          {message.media && (
            <MediaView
              contactId={contactId}
              messageId={message.id}
              media={message.media}
              gone={message.mediaGone === true}
              onMenu={onMediaMenu}
            />
          )}
          {message.text && <span className="message-text">{message.text}</span>}
          {message.reactions && (
            <div className="message-reactions">
              {message.reactions.contact && (
                <span className="message-reaction" title="The contact's reaction">
                  {message.reactions.contact}
                </span>
              )}
              {message.reactions.own && (
                <button
                  type="button"
                  className="message-reaction"
                  title="Remove Your Reaction"
                  onClick={() => void react(contactId, message.id, "")}
                >
                  {message.reactions.own}
                </button>
              )}
            </div>
          )}
        </>
      )}
    </MessageCard>
  );
});
