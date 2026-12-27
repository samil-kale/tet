import { useState } from "react";
import type { EnvRequest } from "../../shared/types/environment";
import { refusal } from "../ui/dialog/Dialog";
import { DialogFrame, useSubmit } from "../ui/dialog/DialogFrame";
import { EditRow, OverridesMachine, RowInput, RowSection, SecretInput } from "../ui/dialog/RowSection";

interface EnvDialogProps {
  request: EnvRequest;
  /** Answered, withdrawn or put off: App takes the dialog down. */
  onClose: () => void;
}

/**
 * What an agent asked for with `tet-ctl env-request`: environment variables typed here and never
 * into the chat. The one question the main process asks (AGENTS.md): it runs its own answer, so what
 * refuses Save stays in the dialog. A tab takes up saved values only when it starts: the asking
 * agent tells the user to restart it (`restartRequired`), never the dialog.
 */
export function EnvDialog({ request, onClose }: EnvDialogProps) {
  // The agent's names are unique (the verb dedupes them).
  const [rows, setRows] = useState(() => request.variables.map((variable) => ({ ...variable, id: variable.name, value: "" })));

  const complete = rows.every((row) => row.value !== "");

  const {
    busy,
    refused,
    submit: save,
    changing,
  } = useSubmit(
    async () =>
      refusal(
        await window.tet.env.answer(
          request.id,
          rows.map((row) => ({ name: row.name, value: row.value })),
        ),
      ),
    onClose,
  );

  const cancel = (): void => {
    void window.tet.env.answer(request.id, null);
    onClose();
  };

  const edit = changing((name: string, value: string): void =>
    setRows((current) => current.map((row) => (row.name === name ? { ...row, value } : row))),
  );

  return (
    <DialogFrame
      className="env-dialog"
      header={{ title: "Environment Variables Needed" }}
      busy={busy}
      error={refused}
      onCancel={cancel}
      primary={{ label: "Save", disabled: !complete, run: () => void save() }}
    >
      <RowSection
        label="Environment variables"
        rows={rows}
        renderRow={(row) => (
          // The name is the agent's, so fixed.
          <EditRow key={row.id}>
            <RowInput value={row.name} readOnly />
            {row.overridesMachine && <OverridesMachine name={row.name} />}
            <SecretInput stored={row.stored} value={row.value} onChange={(value) => edit(row.name, value)} />
          </EditRow>
        )}
      />
      <p className="dialog-detail">
        Stored in the profile <span className="dialog-emphasis">{request.profile}</span> and set in every tab TET starts in a project with
        it, except in a sandboxed one.
      </p>
    </DialogFrame>
  );
}
