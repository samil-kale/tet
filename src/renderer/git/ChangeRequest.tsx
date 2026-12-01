import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { branchRemote, syncRemote, type GitLogin, type RepositoryState } from "../../shared/types/git";
import type { ProjectRef } from "../../shared/types/project";
import {
  capitalized,
  changeRequestName,
  type ChangeRequest,
  type ChangeRequestFindResult,
  type ChangeRequestFollowUps,
  type ChangeRequestInput,
  type ChangeRequestKind,
  type ChangeRequestPeople,
  type ChangeRequestPeopleResult,
  type ChangeRequestTargetResult,
  type TrackedOption,
} from "../../shared/types/providers";
import { filled, prompt, type PromptFields } from "../ui/Dialog";
import { Dropdown } from "../ui/Dropdown";
import { fetchHeld } from "../ui/fetch-held";
import { Checkbox, Field, SuggestField, TextField } from "../ui/Field";
import { ChevronIcon } from "../ui/icons";
import { notify } from "../ui/Notices";
import { PickMenu } from "../ui/PickMenu";
import { askLogin } from "./GitLogin";
import type { BranchActions, FileAsk } from "./run-action";

/** Branches' button's and the dialog's title, in the host's word: "Push and create Pull-Request".
 *  Until the host is known, or where it is none, it says "Change Request" (the code's word for
 *  either). */
export function changeRequestTitle(kind: ChangeRequestKind | undefined): string {
  return `Push and create ${kind ? capitalized(kind.noun).replace(" ", "-") : "Change Request"}`;
}

/**
 * The button opening one, from the checked-out branch first (Branches', the change requests
 * section's): the host's word for one, why it is off where the branch has no target
 * (`changeRequestTarget`'s refusal), and its action — none while a command runs (`locked`), without
 * a remote to push to or with HEAD detached (`syncRemote`), or without a target, while it is read
 * too. The target is read again with every state, as an account added meanwhile changes it, and asks
 * no host. Its push and request run as Branches' commands do, one at a time with them
 * (`branch.ask`); `opened` as `askChangeRequest`'s.
 */
export function useChangeRequestButton(
  ref: ProjectRef,
  state: RepositoryState,
  branch: BranchActions,
  locked: boolean,
  opened?: (number: number) => void,
): { kind?: ChangeRequestKind; refusal?: string; open?: () => void } {
  const [target, setTarget] = useState<ChangeRequestTargetResult>();
  useEffect(() => {
    let current = true;
    void window.tet.repository.changeRequestTarget(ref).then((result) => {
      if (current) {
        setTarget(result);
      }
    });
    return () => {
      current = false;
    };
  }, [ref, state]);
  const kind = target === undefined || "refusal" in target ? undefined : target.kind;
  const open = useMemo(
    () =>
      kind && !locked && syncRemote(state).canSync
        ? () => void askChangeRequest(ref, state, kind, (action) => branch.ask(changeRequestTitle(kind), action), opened)
        : undefined,
    [kind, locked, state, ref, branch, opened],
  );
  return { kind, refusal: target !== undefined && "refusal" in target ? target.refusal : undefined, open };
}

/** The suggestion's first line is the title, the rest the description (`CHANGE_REQUEST_PROMPT`). */
function splitSuggestion(text: string): { title: string; description: string } {
  const [title, ...rest] = text.split("\n");
  return { title: title.trim(), description: rest.join("\n").trim() };
}

/** What is read of the branch one is opened from (`from`), and again of each branch picked: where it
 *  can go, whether it has one open already, and who can be assigned to it or review it. */
interface SourceRead {
  from: string;
  target: ChangeRequestTargetResult;
  found: ChangeRequestFindResult;
  people: ChangeRequestPeopleResult;
}

/** `people` read already stand in for the host's, which name the same, where the branch goes to the
 *  same remote. */
async function readSource(ref: ProjectRef, from: string, people?: ChangeRequestPeopleResult): Promise<SourceRead> {
  const { repository } = window.tet;
  const [target, found, read] = await Promise.all([
    repository.changeRequestTarget(ref, from),
    repository.findChangeRequest(ref, from),
    people ?? repository.changeRequestPeople(ref, from),
  ]);
  return { from, target, found, people: read };
}

/** Why none can be opened from the branch read: it has no target, its host could not be asked, or it
 *  has one open already. */
function sourceRefusal({ target, found }: SourceRead): string | undefined {
  if ("refusal" in target) {
    return target.refusal;
  }
  if (!found.ok) {
    return found.error;
  }
  return found.open === undefined
    ? undefined
    : `${capitalized(target.kind.noun)} ${changeRequestName(target.kind, found.open.number)} is open already`;
}

/** The dialog's value: the answer, and what was read of the branch it is opened from, which says
 *  where it can go and whether it can go at all. Only the answer is sent. */
interface ChangeRequestDraft {
  input: ChangeRequestInput;
  read: SourceRead;
}

/** The dialog's checkboxes. */
type ChangeRequestOption = Exclude<keyof ChangeRequestInput, "from" | "into" | "title" | "description" | keyof ChangeRequestPeople>;

/** The Assignee or Reviewer field: a trigger drawn as a dropdown's, opening the list a tracked tab's
 *  side column picks people from (`PickMenu`), the pick marked and first, picked again to take it
 *  back; empty with nobody picked. Disabled with the dialog's body, as `MenuButton` has no state of
 *  its own for it. */
function PersonField({
  label,
  error,
  people,
  picked,
  onChange,
}: {
  label: string;
  error?: string;
  people: TrackedOption[];
  picked: string | undefined;
  onChange: (picked: string | undefined) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  return (
    <Field label={label} error={error}>
      <div ref={box} className="select-field">
        <PickMenu
          className="dropdown-trigger"
          alignTo={box}
          options={people}
          isPicked={(login) => login === picked}
          onPick={(login) => onChange(login === picked ? undefined : login)}
        >
          <span className="dropdown-label">{picked}</span>
        </PickMenu>
        <ChevronIcon expanded className="select-chevron" />
      </div>
    </Field>
  );
}

/** `value` with what cannot apply unchecked: a draft is never set to auto-merge, and only one set to
 *  auto-merge is squashed. */
function applicable(value: ChangeRequestInput): ChangeRequestInput {
  const autoMerge = value.autoMerge && !value.draft;
  return { ...value, autoMerge, squash: value.squash && autoMerge };
}

/** `draft` with what was read of the branch picked: it merges into the branch that one offers first,
 *  and the people picked stay where they can still be picked. */
function withRead({ input }: ChangeRequestDraft, read: SourceRead): ChangeRequestDraft {
  const { target, people } = read;
  const kept = (login: string | undefined): string | undefined =>
    people.ok && login !== undefined && people.people.some((person) => person.name === login) ? login : undefined;
  return {
    input: {
      ...input,
      into: "refusal" in target ? input.into : target.into,
      assignee: kept(input.assignee),
      reviewer: kept(input.reviewer),
    },
    read,
  };
}

/**
 * The dialog's branch to open it from, one of `state`'s local branches, and to merge into, title and
 * description, whom it goes to, and what follows the opening. Picking another branch reads it again
 * (`readSource`), holding the answer meanwhile as a suggestion does; a branch read before, the one it
 * came from, is not read again. A suggestion reads both branches and writes both texts, so the
 * branches are held while one is fetched, and the suggestion while a branch is read. Why the branch
 * cannot be opened stands under it, and why the host's people could not be read under Assignee,
 * leaving nobody to pick. Approving and deleting the source branch are offered where the host can
 * (the branch's `kind`, else the dialog's).
 */
function ChangeRequestFields({
  at,
  state,
  kind: dialogKind,
  canSuggest,
  value: { input, read },
  onChange,
  error,
  busy,
  field,
  hold,
}: PromptFields<ChangeRequestDraft> & {
  at: ProjectRef;
  state: RepositoryState;
  kind: ChangeRequestKind;
  canSuggest: boolean;
}) {
  const [suggesting, setSuggesting] = useState(false);
  const onSuggesting = useCallback(
    (held: boolean) => {
      setSuggesting(held);
      hold(held);
    },
    [hold],
  );
  const reading = read.from !== input.from;
  /** Cuts short the read of the branch last picked: at the next pick, or as the dialog closes. */
  const stopReading = useRef<() => void>(undefined);
  useEffect(() => () => stopReading.current?.(), []);
  const edit = (change: (current: ChangeRequestInput) => ChangeRequestInput): void =>
    onChange((current) => ({ ...current, input: change(current.input) }));
  const pickFrom = (from: string): void => {
    // The dropdown answers a pick of the branch already picked too.
    if (from === input.from) {
      return;
    }
    edit((current) => ({ ...current, from }));
    stopReading.current?.();
    stopReading.current =
      from === read.from
        ? undefined
        : fetchHeld(
            () => readSource(at, from, branchRemote(state, from) === branchRemote(state, read.from) ? read.people : undefined),
            hold,
            (next) => onChange((current) => withRead(current, next)),
          );
  };
  const tick = (option: ChangeRequestOption) => (checked: boolean) => edit((current) => applicable({ ...current, [option]: checked }));
  const pick = (role: keyof ChangeRequestPeople) => (login: string | undefined) => edit((current) => ({ ...current, [role]: login }));
  const { target, people } = read;
  const kind = "refusal" in target ? dialogKind : target.kind;
  const branches = "refusal" in target ? [] : target.branches;
  const refusal = sourceRefusal(read);
  return (
    <>
      <div className="change-request-branches">
        <Field label="From" error={reading ? undefined : refusal}>
          <Dropdown
            value={input.from}
            options={state.localBranches.map((name) => ({ value: name, label: name }))}
            onChange={pickFrom}
            disabled={busy || suggesting}
          />
        </Field>
        <Field label="Into">
          <Dropdown
            value={input.into}
            options={branches.map((name) => ({ value: name, label: name }))}
            onChange={(into) => edit((current) => ({ ...current, into }))}
            disabled={busy || suggesting || reading}
          />
        </Field>
      </div>
      <TextField
        label="Title"
        value={input.title}
        onChange={(title) => edit((current) => ({ ...current, title }))}
        disabled={busy || suggesting}
        ref={field}
        error={error}
      />
      <SuggestField
        label="Description"
        value={input.description}
        onChange={(description) => edit((current) => ({ ...current, description }))}
        suggestion={
          canSuggest
            ? {
                label: "Suggest title and description",
                run: async () => {
                  const result = await window.tet.repository.suggestChangeRequest(at, input.from, input.into);
                  if (result.value === undefined) {
                    return result;
                  }
                  const { title, description } = splitSuggestion(result.value);
                  edit((current) => ({ ...current, title }));
                  return { value: description };
                },
              }
            : undefined
        }
        disabled={busy || reading}
        multiline
        sizeKey="change-request-height"
        onSuggesting={onSuggesting}
      />
      <div className="change-request-people">
        <PersonField
          label="Assignee"
          error={refusal === undefined && !people.ok ? people.error : undefined}
          people={people.ok ? people.people : []}
          picked={input.assignee}
          onChange={pick("assignee")}
        />
        <PersonField label="Reviewer" people={people.ok ? people.people : []} picked={input.reviewer} onChange={pick("reviewer")} />
      </div>
      <div className="change-request-options">
        <div>
          <Checkbox label="Open as draft" checked={input.draft} onChange={tick("draft")} disabled={busy} />
          <Checkbox label="Set to auto-merge" checked={input.autoMerge} onChange={tick("autoMerge")} disabled={busy || input.draft} />
          <Checkbox label="Squash on auto-merge" checked={input.squash} onChange={tick("squash")} disabled={busy || !input.autoMerge} />
        </div>
        {(kind.selfApproval || kind.deletesSourceBranch) && (
          <div>
            {kind.selfApproval && (
              <Checkbox label="Approve on creation" checked={input.approve} onChange={tick("approve")} disabled={busy} />
            )}
            {kind.deletesSourceBranch && (
              <Checkbox
                label="Delete source branch"
                checked={input.deleteSourceBranch}
                onChange={tick("deleteSourceBranch")}
                disabled={busy}
              />
            )}
          </div>
        )}
      </div>
    </>
  );
}

/**
 * A pull or merge request from a local branch picked in the dialog, the checked-out one first, into a
 * branch its target lists, its title and description typed or suggested; `kind` is the host's word
 * for one, for the dialog and the notice. Create pushes the branch first where the remote lacks what
 * it has, without a checkout (`createChangeRequest`); what refuses stands in the dialog, but a push
 * wanting a login, which is asked once the dialog is gone (one question at a time), and the dialog
 * comes back with what was typed and the login, which its Create pushes with (`again`). Once open, it
 * is assigned and its review asked for as the dropdowns say, which start at the project's last picks,
 * and approved and set to auto-merge as the checkboxes say; what of that failed goes in a notice, not
 * the dialog, as it stands either way and another Create would open a second one. `opened` takes it
 * to its tab, and then the notice comes only for what failed; without it, the notice tells it opened.
 */
async function askChangeRequest(
  ref: ProjectRef,
  state: RepositoryState,
  kind: ChangeRequestKind,
  ask: FileAsk,
  opened?: (number: number) => void,
  again?: { typed: ChangeRequestInput; login: GitLogin },
): Promise<void> {
  // Told under the branch before anything is typed: a text typed for one that is open already is
  // typed for nothing. Everything the dialog needs is read at once, so it waits on the slowest alone.
  const typed = again?.typed;
  const from = typed?.from ?? state.head;
  const [read, askable, { git }] = await Promise.all([readSource(ref, from), window.tet.agents.askable(), window.tet.settings.get()]);
  /** What Create ran into or opened, held for once the dialog is gone. */
  const outcome: {
    login?: { url: string; error: string; input: ChangeRequestInput };
    created?: ChangeRequest & ChangeRequestFollowUps & { into: string };
  } = {};
  const create = async (input: ChangeRequestInput) => {
    // The login was typed for its branch's remote: another branch picked meanwhile goes without it.
    const created = await window.tet.repository.createChangeRequest(ref, input, input.from === typed?.from ? again?.login : undefined);
    if (created.ok) {
      outcome.created = { ...created, into: input.into };
    } else if (created.loginUrl !== undefined) {
      outcome.login = { url: created.loginUrl, error: created.error, input };
      return { ok: true as const };
    }
    return created;
  };
  const { target, people } = read;
  await prompt<ChangeRequestDraft>({
    title: changeRequestTitle(kind),
    value: {
      input:
        typed ??
        applicable({
          from,
          into: "refusal" in target ? "" : target.into,
          title: "",
          description: "",
          ...(people.ok && { assignee: people.assignee, reviewer: people.reviewer }),
          approve: kind.selfApproval && git.approveChangeRequest,
          draft: git.draftChangeRequest,
          autoMerge: git.autoMergeChangeRequest,
          squash: git.squashChangeRequest,
          deleteSourceBranch: kind.deletesSourceBranch && git.deleteSourceBranchChangeRequest,
        }),
      read,
    },
    confirmLabel: "Create",
    ready: (value) => filled(value.input.title) && sourceRefusal(value.read) === undefined,
    render: (fields) => <ChangeRequestFields at={ref} state={state} kind={kind} canSuggest={askable.length > 0} {...fields} />,
    className: "change-request-dialog",
    abort: window.tet.repository.cancelSuggestion,
    submit: ({ input }) => ask(() => create({ ...input, title: input.title.trim(), description: input.description.trim() })),
  });
  const { login, created } = outcome;
  if (login) {
    // Only taken here: the dialog's Create tries it, and asks again where it fails.
    const answered: { login?: GitLogin } = {};
    await askLogin(login.url, login.error, (typedLogin) => {
      answered.login = typedLogin;
      return Promise.resolve(undefined);
    });
    if (answered.login) {
      await askChangeRequest(ref, state, kind, ask, opened, { typed: login.input, login: answered.login });
    }
    return;
  }
  if (created) {
    const { number, url } = created;
    opened?.(number);
    // It stands either way, so what did not follow is told beside it.
    const missed = [
      created.assignError === undefined ? undefined : `Could not assign it: ${created.assignError}.`,
      created.reviewError === undefined ? undefined : `Could not ask for a review: ${created.reviewError}.`,
      created.approveError === undefined ? undefined : `Could not approve it: ${created.approveError}.`,
      created.autoMergeError === undefined ? undefined : `Could not set it to auto-merge: ${created.autoMergeError}.`,
    ].filter((sentence) => sentence !== undefined);
    // Shown in its tab, it needs no word that it opened.
    if (opened === undefined || missed.length > 0) {
      notify(
        missed.length > 0 ? "warning" : "info",
        [`Created ${kind.noun} ${changeRequestName(kind, number)} into ${created.into}.`, ...missed].join(" "),
        { opens: { projectId: ref.projectId, tracked: { kind: "change-request", number } }, link: url },
      );
    }
  }
}
