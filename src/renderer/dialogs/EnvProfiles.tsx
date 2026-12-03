import { envNameKey, envRowRefusal, profileNameRefusal, usedBy } from "../../shared/env-rules";
import type { EnvEdit, EnvProfile, EnvProfileEdit } from "../../shared/types/environment";
import type { LabelColor } from "../../shared/types/project";
import { PLATFORM } from "../platform";
import { ActionLink } from "../ui/ActionLink";
import { useAnchoredMenu, type ContextMenuEntry } from "../ui/ContextMenu";
import { Checkbox, ColorField, FieldColumn, FieldRow, TextField } from "../ui/Field";
import { IconButton } from "../ui/IconButton";
import { CloseIcon } from "../ui/icons";
import {
  atLeastOne,
  EditRow,
  firstMark,
  OverridesMachine,
  patched,
  RowInput,
  RowMark,
  RowSection,
  SecretInput,
  typedRows,
  withId,
  without,
  type Row,
} from "../ui/RowSection";

/** `from` names the stored variable a row shows, one of `fromProfile` where the row was added from
 *  another profile; `value` is only what was typed since opening: a stored one never reaches the
 *  renderer. */
type EnvRow = Row<{ name: string; from?: string; fromProfile?: string; value: string; overridesMachine: boolean }>;

/** A profile as the tab holds it: `profileId` the stored one it shows. */
export type ProfileRow = Row<{
  profileId?: string;
  name: string;
  color?: LabelColor;
  isDefault: boolean;
  projects: string[];
  variables: EnvRow[];
  /** The stored variables' names as opened. */
  loaded: readonly string[];
}>;

/** A row as "+ Add" makes it, and as one stands in where there are none (`atLeastOne`). */
const BLANK_ENV_ROW = { name: "", value: "", overridesMachine: false };

/** A profile just added is named so, numbered where another is already. */
const NEW_PROFILE = "New Profile";

function newProfileName(profiles: ProfileRow[]): string {
  const taken = profiles.map(({ name }) => name);
  let name = NEW_PROFILE;
  for (let count = 2; profileNameRefusal(name, taken) !== undefined; count += 1) {
    name = `${NEW_PROFILE} ${count}`;
  }
  return name;
}

/** The stored profiles as the tab opens with them. */
export function profileRows(profiles: EnvProfile[]): ProfileRow[] {
  return profiles.map(({ id, name, color, isDefault, projects, variables }) =>
    withId({
      profileId: id,
      name,
      color,
      isDefault,
      projects,
      variables: atLeastOne(
        variables.map((variable) => withId({ ...variable, from: variable.name, value: "" })),
        BLANK_ENV_ROW,
      ),
      loaded: variables.map((variable) => variable.name),
    }),
  );
}

/** A row as Save sends it; undefined for one added and left empty, which is no row. A stored one
 *  left empty keeps its value. */
function envEdit(row: EnvRow): EnvEdit | undefined {
  if (row.from === undefined && row.name.trim() === "" && row.value === "") {
    return undefined;
  }
  return { name: row.name.trim(), from: row.from, fromProfile: row.fromProfile, value: row.value === "" ? undefined : row.value };
}

/** The profiles as Save sends them. */
export function profileEdits(profiles: ProfileRow[]): EnvProfileEdit[] {
  return profiles.map(({ profileId, name, color, isDefault, variables }) => ({
    id: profileId,
    name: name.trim(),
    color,
    isDefault,
    variables: variables.flatMap((row) => envEdit(row) ?? []),
  }));
}

/** The names the rows change of the variables `loaded`: a value typed, a name changed (the old one
 *  too), a row added or removed. */
function changedVariables({ variables, loaded }: ProfileRow): string[] {
  const edits = variables.flatMap((row) => envEdit(row) ?? []);
  const kept = edits.filter(({ name, from, fromProfile, value }) => name === from && fromProfile === undefined && value === undefined);
  const names = new Set([...loaded, ...edits.map(({ name }) => name)]);
  return [...names].filter((name) => !kept.some((edit) => edit.name === name));
}

/** The names changed in the profiles a project runs in: what its tabs take up. */
export function changedInUse(profiles: ProfileRow[]): string[] {
  return profiles.filter((profile) => profile.projects.length > 0).flatMap(changedVariables);
}

/** Each variable's mark by its row's id — the rule the store refuses by (env-rules.ts), so Save never
 *  meets it. */
function envMarks(rows: EnvRow[]): Map<string, string> {
  const marks = new Map<string, string>();
  const before: EnvEdit[] = [];
  for (const row of rows) {
    const edit = envEdit(row);
    if (edit) {
      const refusal = envRowRefusal(edit, before, PLATFORM.envNamesIgnoreCase);
      if (refusal) {
        marks.set(row.id, refusal);
      }
      before.push(edit);
    }
  }
  return marks;
}

/** What of a profile keeps it from being saved. */
export interface ProfileMarks {
  name?: string;
  variables: Map<string, string>;
}

/** Each profile's marks by its row's id, by the same rule. */
export function profileMarks(profiles: ProfileRow[]): Map<string, ProfileMarks> {
  return new Map(
    profiles.map(({ id, name, variables }, index) => {
      const before = profiles.slice(0, index).map((profile) => profile.name);
      return [id, { name: profileNameRefusal(name, before), variables: envMarks(variables) }];
    }),
  );
}

/** The one the profile's row repeats, as the dialog's tab does the first profile's. */
export function firstProfileMark({ name, variables }: ProfileMarks): string | undefined {
  return name ?? firstMark(variables.values());
}

/** Why a profile cannot be removed, for its button to say; undefined where it can. */
function staysBecause({ isDefault, projects }: ProfileRow): string | undefined {
  if (isDefault) {
    return "The default profile cannot be removed";
  }
  return projects.length > 0 ? `Cannot be removed: ${usedBy(projects)}` : undefined;
}

interface EnvProfilesProps {
  profiles: ProfileRow[];
  marks: Map<string, ProfileMarks>;
  /** The profile shown, by its row's id; the default until one is picked. */
  shownId: string | undefined;
  onShow: (id: string) => void;
  onChange: (change: (profiles: ProfileRow[]) => ProfileRow[]) => void;
  encryptValues: boolean;
  onEncryptValues: (encryptValues: boolean) => void;
}

/** The Settings' Environment tab: the environment profiles beside the variables of the one picked. A
 *  profile removed here is deleted on Save, like a row. */
export function EnvProfiles({ profiles, marks, shownId, onShow, onChange, encryptValues, onEncryptValues }: EnvProfilesProps) {
  const shown = profiles.find((profile) => profile.id === shownId) ?? profiles.find((profile) => profile.isDefault);

  const add = (): void => {
    const added: ProfileRow = withId({
      name: newProfileName(profiles),
      isDefault: false,
      projects: [],
      variables: [withId(BLANK_ENV_ROW)],
      loaded: [],
    });
    onChange((rows) => [...rows, added]);
    onShow(added.id);
  };

  const editVariables = (change: (rows: EnvRow[]) => EnvRow[]): void =>
    onChange((rows) => rows.map((row) => (row.id === shown?.id ? { ...row, variables: change(row.variables) } : row)));
  const envRows = typedRows("variable", BLANK_ENV_ROW, editVariables);

  const otherMenu = useAnchoredMenu((rect) => ({ x: rect.left, y: rect.bottom }));
  /** The other profiles, each with its variables no row of `to` names yet; a pick takes a blank row's
   *  place (`atLeastOne`). */
  const otherEntries = (to: ProfileRow): ContextMenuEntry[] => {
    const others = profiles.filter((profile) => profile.id !== to.id);
    if (others.length === 0) {
      return [{ label: "There is no other profile" }];
    }
    const nameKey = ({ name }: EnvRow): string => envNameKey(name.trim(), PLATFORM.envNamesIgnoreCase);
    const named = to.variables.map(nameKey);
    return others.map((profile) => ({
      label: profile.name,
      entries: profile.variables
        .filter((row) => envEdit(row) !== undefined && !marks.get(profile.id)?.variables.has(row.id) && !named.includes(nameKey(row)))
        .map((row) => ({
          label: row.name.trim(),
          run: () =>
            editVariables((rows) => [
              ...rows.filter((own) => envEdit(own) !== undefined),
              withId({ ...row, fromProfile: row.fromProfile ?? profile.profileId }),
            ]),
        })),
    }));
  };

  return (
    <>
      <div className="master-detail">
        <div className="master-list">
          {profiles.map((profile) => {
            const stays = staysBecause(profile);
            const profileMark = marks.get(profile.id);
            return (
              <div
                key={profile.id}
                className={`list-row master-row${profile.id === shown?.id ? " active" : ""}`}
                title={profile.name}
                onClick={() => onShow(profile.id)}
              >
                <span className="list-main">
                  <span className="list-label">{profile.name}</span>
                  {profile.isDefault && <span className="list-extra">Default</span>}
                </span>
                <RowMark title={profileMark && firstProfileMark(profileMark)} />
                <IconButton
                  title={stays ?? "Remove profile"}
                  disabled={stays !== undefined}
                  isolated
                  onClick={() => onChange((rows) => without(rows, profile.id))}
                >
                  <CloseIcon />
                </IconButton>
              </div>
            );
          })}
          <div className="master-add">
            <ActionLink onClick={add}>+ Add profile</ActionLink>
          </div>
        </div>
        {shown && (
          // Its own fields per profile: an undo in one would bring another's text back.
          <FieldColumn key={shown.id} fill className="settings-environment">
            <TextField
              label="Profile"
              action={
                <ActionLink
                  disabled={shown.isDefault}
                  onClick={() => onChange((rows) => rows.map((row) => ({ ...row, isDefault: row.id === shown.id })))}
                >
                  Set as default
                </ActionLink>
              }
              placeholder="Work"
              value={shown.name}
              error={marks.get(shown.id)?.name}
              onChange={(name) => onChange((rows) => patched(rows, shown.id, { name }))}
            />
            <ColorField
              label="Color (optional)"
              value={shown.color}
              onChange={(color) => onChange((rows) => patched(rows, shown.id, { color }))}
            />
            <RowSection
              label="Environment variables"
              rows={shown.variables}
              renderRow={(row) => (
                <EditRow key={row.id} mark={marks.get(shown.id)?.variables.get(row.id)} {...envRows.remove(row.id)}>
                  <RowInput
                    placeholder="GITLAB_TOKEN"
                    title="The name every tab sees"
                    value={row.name}
                    onChange={(name) => editVariables((rows) => patched(rows, row.id, { name }))}
                  />
                  {row.overridesMachine && <OverridesMachine name={row.name} />}
                  <SecretInput
                    stored={Boolean(row.from)}
                    value={row.value}
                    onChange={(value) => editVariables((rows) => patched(rows, row.id, { value }))}
                  />
                </EditRow>
              )}
              add={
                <FieldRow>
                  <button type="button" className="action-link" onMouseDown={(event) => otherMenu.open(event)}>
                    + Add from…
                  </button>
                  {otherMenu.render(() => otherEntries(shown), "dropdown-menu")}
                  {envRows.add}
                </FieldRow>
              }
            />
          </FieldColumn>
        )}
      </div>
      <Checkbox label="Encrypt stored values" checked={encryptValues} onChange={onEncryptValues} />
    </>
  );
}
