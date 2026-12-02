import { filled, prompt } from "../Dialog";
import { SuggestField } from "../Field";

/** The comment on the marked text, trimmed, which the title quotes as far as it fits (`.dialog-title`
 *  fades); `current` is the one being edited. Null when cancelled. */
export async function askComment(quote: string, current?: string): Promise<string | null> {
  const editing = current !== undefined;
  const comment = await prompt({
    title: `${editing ? "Edit Comment" : "Comment"} on "${quote}"`,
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
