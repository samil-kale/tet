import type { TrackedDetail } from "../../../shared/types/providers";
import type { LinkedSession } from "../../../shared/types/terminals";
import { sectionsOf } from "./tracked-fields";
import { trackedThread } from "./tracked-thread";
import { changeRequestOf, trackedNoun, trackedRefOf } from "./tracked-words";
import { FieldSection, GroupSection, SessionSection } from "./SideColumn";
import type { TextWriting, TrackedActions } from "./tracked-actions";
import { CommentBox, ReviewThreadCard, TrackedCard, TrackedEventLine } from "./ThreadCards";
import { confirmDeleteOnTracker, TrackedBar } from "./TrackedBar";
import { ChangeRequestCard } from "./ChangeRequestCard";
import { useSelectionContextMenu } from "../../ui/use-selection-context-menu";

/**
 * An issue's tab: a bar as a file's, with its actions, title and state, then, as VS Code's GitHub Pull
 * Requests and Issues draws them, the description and comments with a box for one more, and beside
 * them the session linked to it and the fields the tracker keeps of it. Only the viewer's own comments
 * offer to change: what is read of the tracker says nothing of who else may, and a description it
 * refuses says so in a notice, a title in the dialog that asked.
 */
export function TrackedView({
  detail,
  session,
  actions,
}: {
  detail: TrackedDetail;
  session: LinkedSession | undefined;
  actions: TrackedActions;
}) {
  const writing: TextWriting = {
    rendering: {
      provider: detail.provider,
      trackedUrl: detail.url,
      loadImage: actions.loadImage,
      openFile: actions.openFile,
      openLink: actions.openLink,
    },
    upload: detail.uploads ? actions.upload : undefined,
    accept: detail.uploads?.extensions?.map((extension) => `.${extension}`).join(","),
  };
  const { viewer } = detail;
  const request = changeRequestOf(detail);
  const noun = trackedNoun(detail).toLowerCase();
  const selectionMenu = useSelectionContextMenu();
  return (
    <>
      <TrackedBar detail={detail} session={session} actions={actions} />
      <div className="tracked-view" onContextMenu={selectionMenu.onContextMenu}>
        <div className="tracked-columns">
          <div className="tracked-main">
            {request && <ChangeRequestCard request={request} viewer={viewer} actions={actions} />}
            <TrackedCard
              author={detail.author}
              avatar={detail.avatars[detail.author]}
              opened
              at={detail.createdAt}
              text={detail.description}
              writing={writing}
              onDraft={actions.draft}
              onEdit={(description) => {
                actions.update({ description });
                return Promise.resolve(true);
              }}
            />
            {trackedThread(detail.comments, detail.events, request?.reviewThreads).map((entry, index) => {
              if ("event" in entry) {
                return <TrackedEventLine key={`event${index}`} event={entry.event} noun={noun} />;
              }
              if ("review" in entry) {
                return (
                  <ReviewThreadCard key={entry.review.id} thread={entry.review} avatars={detail.avatars} rendering={writing.rendering} />
                );
              }
              const { comment } = entry;
              return (
                <TrackedCard
                  key={comment.id}
                  author={comment.author}
                  avatar={detail.avatars[comment.author]}
                  at={comment.createdAt}
                  text={comment.body}
                  writing={writing}
                  internal={comment.internal}
                  onDraft={actions.draft}
                  onEdit={comment.author === viewer && !comment.fixed ? (body) => actions.editComment(comment.id, body) : undefined}
                  onDelete={
                    comment.author === viewer && !comment.fixed
                      ? () =>
                          void confirmDeleteOnTracker("comment").then((answer) => (answer ? actions.deleteComment(comment.id) : undefined))
                      : undefined
                  }
                />
              );
            })}
            <CommentBox detail={detail} internalNotes={detail.internalNotes === true} actions={actions} writing={writing} />
          </div>
          <div className="tracked-side">
            <SessionSection session={session} link={trackedRefOf(detail)} noun={trackedNoun(detail)} />
            {sectionsOf(detail.fields).map((section) =>
              "group" in section ? (
                <GroupSection
                  key={section.group}
                  title={section.group}
                  fields={section.fields}
                  avatars={detail.avatars}
                  actions={actions}
                />
              ) : (
                <FieldSection key={section.field.id} field={section.field} detail={detail} actions={actions} />
              ),
            )}
          </div>
        </div>
      </div>
      {/* Beside the view, not in it: its fade mask would reach the menu. */}
      {selectionMenu.menu}
    </>
  );
}
