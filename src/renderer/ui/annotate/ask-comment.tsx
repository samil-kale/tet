import { filled, prompt } from "../dialog/Dialog";
import { SuggestField } from "../dialog/Field";

/** The comment on the marked text, trimmed; `current` is the one being edited. Null when cancelled. */
export async function askComment(current?: string): Promise<string | null> {
  const editing = current !== undefined;
  const comment = await prompt({
    title: editing ? "Edit Comment" : "Add Comment",
    confirmLabel: editing ? "Save" : "Comment",
    value: current ?? "",
    ready: filled,
    render: ({ value, onChange, busy, error, field }) => (
      <SuggestField
        label="Comment"
        value={value}
        onChange={onChange}
        disabled={busy}
        multiline
        sizeKey="annotate-comment"
        ref={field}
        error={error}
      />
    ),
  });
  return comment === null ? null : comment.trim();
}
