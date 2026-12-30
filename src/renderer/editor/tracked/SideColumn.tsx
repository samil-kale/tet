import { useState, useRef } from "react";
import {
  linkedIssueNumber,
  type TrackedDetail,
  type TrackedField,
  type TrackedFieldValue,
  type TrackedOption,
} from "../../../shared/types/providers";
import type { LinkRef, LinkedSession } from "../../../shared/types/terminals";
import { AgentIcon } from "../../ui/agent-icons";
import { IconButton } from "../../ui/IconButton";
import { CloseIcon, GearIcon, PlusIcon, TrashIcon } from "../../ui/icons";
import { PickMenu } from "../../ui/PickMenu";
import { openLinkedSession, unlinkSession } from "../editor-tab";
import { changeRequestOf, listed, rightRefusal } from "./tracked-words";
import type { AskedField } from "./tracked-fields";
import { filled, prompt, singleField } from "../../ui/dialog/Dialog";
import { FieldRow, TextField, TextAreaField, Checkbox } from "../../ui/dialog/Field";
import type { TrackedActions } from "./tracked-actions";
import { Person } from "./Person";
import { confirmDeleteOnTracker } from "./TrackedBar";
import { ActionLink } from "../../ui/ActionLink";
import type { ContextMenuEntry } from "../../ui/ContextMenu";
import { MenuButton } from "../../ui/MenuButton";

/** The widest a list opened from the side column's icons gets, in px: longer names fade out. */
export const SIDE_MENU_MAX_WIDTH = 300;

/** Why the account cannot change the field; undefined where it may. */
export function fieldRefusal({ name, allowed }: Pick<TrackedField, "name" | "allowed">): string | undefined {
  return rightRefusal(allowed, `change ${name.toLowerCase()}`);
}

export function SideSection({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="tracked-side-section">
      <div className="tracked-side-title">
        <span>{title}</span>
        {action}
      </div>
      {children}
    </div>
  );
}

/** The session linked to the issue, change request or contact (`LinkedSession`), first in the side
 *  column: its agent's icon and title over the repository or worktree it is in and whether it is
 *  archived. A click brings it to the front, reopening an archived one; its button on hover takes it off
 *  `link`, named by `noun`. */
export function SessionSection({ session, link, noun }: { session: LinkedSession | undefined; link: LinkRef; noun: string }) {
  return (
    <SideSection title="Session">
      {session === undefined ? (
        <span className="tracked-none">None</span>
      ) : (
        <div className="tracked-session" onClick={() => void openLinkedSession(session)}>
          <AgentIcon agentId={session.agentId} className="line-icon" />
          <span className="tracked-session-text">
            <span>{session.title || "New session"}</span>
            <span className="tracked-session-where">
              {session.worktree ?? "repository"} · {session.archived ? "archived" : "open"}
            </span>
          </span>
          <IconButton title={`Unlink from ${noun}`} isolated onClick={() => void unlinkSession(session, link)}>
            <CloseIcon />
          </IconButton>
        </div>
      )}
    </SideSection>
  );
}

/** A section of what the issue has of a list, and the list to change it from: every pick is set at
 *  once. What it has stays offered, even if the tracker no longer lists it. `several` for more than
 *  one at a time. */
export function PickSection({
  title,
  picked,
  several,
  editable,
  refusal,
  load,
  onChange,
  children,
}: {
  title: string;
  picked: string[];
  several: boolean;
  editable: boolean;
  /** Why the account may not change it: the button is then off. */
  refusal?: string;
  load: () => Promise<TrackedOption[] | undefined>;
  onChange: (picked: string[]) => void;
  children: React.ReactNode;
}) {
  const [options, setOptions] = useState<TrackedOption[]>();
  // One request however many times the menu is opened; a failed one is asked again.
  const asked = useRef<Promise<void> | undefined>(undefined);
  return (
    <SideSection
      title={title}
      action={
        editable && (
          <PickMenu
            className="icon-button"
            title={refusal ?? `Change ${title}`}
            disabled={refusal !== undefined}
            maxWidth={SIDE_MENU_MAX_WIDTH}
            options={
              options && [...options, ...picked.filter((name) => !options.some((option) => option.name === name)).map((name) => ({ name }))]
            }
            isPicked={(option) => picked.includes(option)}
            onPick={(option) => {
              const rest = picked.filter((entry) => entry !== option);
              onChange(picked.includes(option) ? rest : several ? [...picked, option] : [option]);
            }}
            several={several}
            onOpen={() => {
              if (options === undefined) {
                asked.current ??= load().then((loaded) => {
                  asked.current = undefined;
                  setOptions(loaded);
                });
              }
            }}
          >
            <GearIcon />
          </PickMenu>
        )
      }
    >
      {children}
    </SideSection>
  );
}

export type TypedField = Exclude<AskedField, { kind: "timelog" }>;

export const TYPING_HINTS: Record<TypedField["kind"], string> = {
  text: "Some text",
  number: "A number",
  date: "A date",
  duration: "For example 3h 30m",
};

/** The question a text, a number, a date or a duration is changed in; an empty answer takes the value
 *  off, and `edit` answers what the tracker refused. */
export async function askFieldValue(field: TypedField, edit: (value: TrackedFieldValue) => Promise<string | undefined>): Promise<void> {
  await prompt({
    title: `Change ${field.name}`,
    detail: `${TYPING_HINTS[field.kind]}. Empty takes it off.`,
    confirmLabel: "Save",
    value: field.value === undefined ? "" : String(field.value),
    ready: () => true,
    render: singleField(field.name, field.kind === "date" ? "date" : undefined),
    submit: (typed) => {
      const text = typed.trim();
      return edit(text === "" ? null : field.kind === "number" ? Number(text) : text);
    },
  });
}

/** What the time entry's question holds while it is typed. */
export interface TimeEntryDraft {
  timeSpent: string;
  spentAt: string;
  summary: string;
}

/** The question a booking of time is made in; `edit` answers what the tracker refused. */
export async function askTimeEntry(edit: (value: TrackedFieldValue) => Promise<string | undefined>): Promise<void> {
  await prompt<TimeEntryDraft>({
    title: "Add Time Entry",
    detail: "Track time spent on this issue.",
    confirmLabel: "Save",
    value: { timeSpent: "", spentAt: "", summary: "" },
    ready: (draft) => filled(draft.timeSpent),
    render: ({ value, onChange, error, busy, field: input }) => (
      <>
        <FieldRow>
          <TextField
            label="Time spent"
            placeholder="1h 30m"
            value={value.timeSpent}
            onChange={(timeSpent) => onChange({ ...value, timeSpent })}
            disabled={busy}
            ref={input}
            error={error}
          />
          <TextField
            label="Spent at (optional)"
            type="date"
            value={value.spentAt}
            onChange={(spentAt) => onChange({ ...value, spentAt })}
            disabled={busy}
          />
        </FieldRow>
        <TextAreaField
          label="Summary (optional)"
          value={value.summary}
          onChange={(summary) => onChange({ ...value, summary })}
          disabled={busy}
          sizeKey="time-entry-summary-height"
        />
      </>
    ),
    submit: ({ timeSpent, spentAt, summary }) =>
      edit({ timeSpent: timeSpent.trim(), spentAt: spentAt || undefined, summary: summary.trim() || undefined }),
  });
}

/** Asks for the field's change; `actions.editField` answers what the tracker refused. */
export function askField(field: AskedField, actions: TrackedActions): Promise<void> {
  const edit = (value: TrackedFieldValue) => actions.editField(field.id, value);
  return field.kind === "timelog" ? askTimeEntry(edit) : askFieldValue(field, edit);
}

export function changeLabel(field: AskedField): string {
  return field.kind === "timelog" ? "Add Time Entry" : `Set ${field.name.toLowerCase()}`;
}

/** An issue's bookings of time, each deleted after a question where the viewer's rights allow it. */
export function TimeLogs({
  field,
  avatars,
  actions,
}: {
  field: Extract<TrackedField, { kind: "timelog" }>;
  avatars: TrackedDetail["avatars"];
  actions: TrackedActions;
}) {
  return field.entries.map((entry) => (
    <div key={entry.id} className="tracked-time-log">
      <div className="tracked-time-log-line">
        <span>{entry.timeSpent}</span>
        {entry.spentAt && <span className="tracked-side-name">{entry.spentAt}</span>}
        {field.editable && (
          <IconButton
            title={rightRefusal(entry.removable, "delete this time entry") ?? "Delete..."}
            disabled={!entry.removable}
            onClick={() =>
              void confirmDeleteOnTracker("time entry").then((answer) =>
                answer ? actions.setField(field.id, { remove: entry.id }) : undefined,
              )
            }
          >
            <TrashIcon />
          </IconButton>
        )}
      </div>
      <div className="tracked-side-person">
        <Person login={entry.author} avatar={avatars[entry.author]} />
        <span className="tracked-side-name">{entry.author}</span>
      </div>
      {entry.summary && <div className="tracked-side-name">{entry.summary}</div>}
    </div>
  ));
}

export function FieldValue({ value }: { value: string | number | undefined }) {
  return <span className={value === undefined ? "tracked-none" : undefined}>{value ?? "None"}</span>;
}

/** The fields of one group as a section: their values or, where none has one, a sentence offering to
 *  add them; its one button opens a menu of what can be set. */
export function GroupSection({
  title,
  fields,
  avatars,
  actions,
}: {
  title: string;
  fields: AskedField[];
  avatars: TrackedDetail["avatars"];
  actions: TrackedActions;
}) {
  const changeable = fields.filter((field) => field.editable);
  const editable = changeable.filter((field) => fieldRefusal(field) === undefined);
  const refusal =
    editable.length === 0 && changeable.length > 0 ? fieldRefusal({ name: title, allowed: changeable[0].allowed }) : undefined;
  const entries: ContextMenuEntry[] = editable.map((field) => ({
    label: changeLabel(field),
    run: () => void askField(field, actions),
  }));
  return (
    <SideSection
      title={title}
      action={
        changeable.length > 0 && (
          <MenuButton
            className="icon-button"
            title={refusal ?? `Change ${title}`}
            disabled={refusal !== undefined}
            entries={entries}
            menuClassName="field-menu"
            maxWidth={SIDE_MENU_MAX_WIDTH}
          >
            <PlusIcon />
          </MenuButton>
        )
      }
    >
      {fields.every((field) => field.value === undefined) ? (
        <span className="tracked-none">
          {editable.length === 0 ? (
            "None"
          ) : (
            <>
              Add{" "}
              {listed(
                editable,
                (field) => (
                  <ActionLink onClick={() => void askField(field, actions)}>{field.name.toLowerCase()}</ActionLink>
                ),
                "or",
              )}
              .
            </>
          )}
        </span>
      ) : (
        fields.map((field) => (
          <div key={field.id} className="tracked-side-row">
            <span className="tracked-side-name">{field.name}</span>
            <FieldValue value={field.value} />
          </div>
        ))
      )}
      {fields.map((field) => field.kind === "timelog" && <TimeLogs key={field.id} field={field} avatars={avatars} actions={actions} />)}
    </SideSection>
  );
}

/** What a field's pick holds, as its values are drawn: as labels, people too, or plain text. */
export function PickValue({
  field,
  detail,
  actions,
}: {
  field: Extract<TrackedField, { kind: "pick" }>;
  detail: TrackedDetail;
  actions: TrackedActions;
}) {
  const { viewer } = detail;
  // A linked issue opens in its tab where the project's issues are read from this same repository.
  const opensIssues = changeRequestOf(detail)?.ownIssues === true;
  const refusal = fieldRefusal(field);
  return (
    <>
      {field.value.length === 0 && <span className="tracked-none">None</span>}
      {field.shown === "issues" &&
        field.value.map((name) => {
          const number = linkedIssueNumber(name);
          return (
            <span key={name} className="tracked-linked">
              {opensIssues && number !== undefined ? <ActionLink onClick={() => actions.openIssue(number)}>{name}</ActionLink> : name}
            </span>
          );
        })}
      {field.shown !== "text" && field.shown !== "issues" && (
        <div className="label-pills">
          {field.value.map((label) => (
            <span key={label} className="label-pill">
              {label}
            </span>
          ))}
        </div>
      )}
      {field.shown === "text" && field.value.length > 0 && <span>{field.value.join(", ")}</span>}
      {field.shown === "people" && field.editable && viewer !== undefined && !field.value.includes(viewer) && (
        <ActionLink
          title={refusal}
          disabled={refusal !== undefined}
          onClick={() => actions.setField(field.id, field.several ? [...field.value, viewer] : [viewer])}
        >
          Assign Yourself
        </ActionLink>
      )}
    </>
  );
}

/** One field of the issue in the side column; where it can be changed, its section offers how. */
export function FieldSection({ field, detail, actions }: { field: TrackedField; detail: TrackedDetail; actions: TrackedActions }) {
  const refusal = fieldRefusal(field);
  switch (field.kind) {
    case "pick":
      return (
        <PickSection
          title={field.name}
          picked={field.value}
          several={field.several}
          editable={field.editable}
          refusal={refusal}
          load={() => actions.fieldOptions(field.id)}
          onChange={(value) => actions.setField(field.id, value)}
        >
          <PickValue field={field} detail={detail} actions={actions} />
        </PickSection>
      );
    case "flag":
      return (
        <div className="tracked-side-section">
          <Checkbox
            label={field.name}
            checked={field.value}
            disabled={!field.editable || refusal !== undefined}
            title={field.editable ? refusal : undefined}
            onChange={(checked) => actions.setField(field.id, checked)}
          />
        </div>
      );
    case "timelog":
      return (
        <SideSection
          title={field.name}
          action={
            field.editable && (
              <IconButton
                title={refusal ?? "Add Time Entry"}
                disabled={refusal !== undefined}
                onClick={() => void askField(field, actions)}
              >
                <PlusIcon />
              </IconButton>
            )
          }
        >
          <FieldValue value={field.value} />
          <TimeLogs field={field} avatars={detail.avatars} actions={actions} />
        </SideSection>
      );
    case "text":
    case "number":
    case "date":
    case "duration":
      return (
        <SideSection
          title={field.name}
          action={
            field.editable && (
              <IconButton
                title={refusal ?? `Change ${field.name}`}
                disabled={refusal !== undefined}
                onClick={() => void askField(field, actions)}
              >
                <GearIcon />
              </IconButton>
            )
          }
        >
          <FieldValue value={field.value} />
        </SideSection>
      );
  }
}
