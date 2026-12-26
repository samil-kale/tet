import type { IssueFilter } from "../../../shared/types/providers";
import { LabelFilter, PersonFilter, StateFilter } from "../../ui/FilterControl";
import type { TrackedOptions } from "../../editor/tracked/use-tracked-list";

const STATES = { Open: "open", Closed: "closed" } as const;

/** What the host narrows the Issues section's list to, under its field. */
export function IssueFilterBar({
  filter,
  options,
  onChange,
}: {
  filter: IssueFilter;
  options: TrackedOptions;
  onChange: (filter: IssueFilter) => void;
}) {
  return (
    <div className="filter-bar">
      <StateFilter states={STATES} value={filter.state} onChange={(state) => onChange({ ...filter, state })} />
      <PersonFilter title="Author" value={filter.author} people={options.people} onChange={(author) => onChange({ ...filter, author })} />
      <PersonFilter
        title="Assignee"
        value={filter.assignee}
        people={options.people}
        onChange={(assignee) => onChange({ ...filter, assignee })}
      />
      <LabelFilter labels={filter.labels} options={options.labels} onChange={(labels) => onChange({ ...filter, labels })} />
    </div>
  );
}
