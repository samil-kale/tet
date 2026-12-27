import { useEffect, useState } from "react";
import { suggestersFor } from "../../shared/suggesters";
import type { AgentId, SuggesterEntry } from "../../shared/types/agents";
import { reorder } from "../ui/drag-reorder";
import { Dropdown } from "../ui/Dropdown";
import { IconButton } from "../ui/IconButton";
import { PowerIcon, PowerOffIcon } from "../ui/icons";
import { EditRow, RowMark, RowSection, type RowReorder } from "../ui/dialog/RowSection";
import { agentName, useAgents } from "../ui/use-agents";
import { useAskModels } from "./use-ask-models";

const DRAG_TYPE = "application/x-tet-suggester";

interface SuggesterRowProps {
  entry: SuggesterEntry;
  name: string;
  drag: RowReorder | undefined;
  onChange: (entry: SuggesterEntry) => void;
  hold: (held: boolean) => void;
}

function SuggesterRow({ entry, name, drag, onChange, hold }: SuggesterRowProps) {
  const { options, error, offered } = useAskModels(entry.agentId, entry.model, hold);

  return (
    <EditRow className="suggester-row" reorder={drag} off={!entry.enabled}>
      <span className="suggester-name" title={name}>
        {name}
      </span>
      {/* A model not offered any more shows as the default but stays stored until another is
          picked: another machine may offer it. */}
      <Dropdown value={offered ? entry.model : ""} options={options} onChange={(model) => onChange({ ...entry, model })} />
      <RowMark title={error} />
      <IconButton title={entry.enabled ? "Switch Off" : "Switch On"} onClick={() => onChange({ ...entry, enabled: !entry.enabled })}>
        {entry.enabled ? <PowerIcon /> : <PowerOffIcon />}
      </IconButton>
    </EditRow>
  );
}

interface SuggesterListProps {
  value: SuggesterEntry[];
  /** The whole list, in the order shown, the entries not shown last. */
  onChange: (entries: SuggesterEntry[]) => void;
  /** The models' listing underway, on the dialog's bar (as `PromptFields.hold`): it asks the agent,
   *  changes nothing and its late answer is dropped, so it holds no Cancel. */
  hold: (held: boolean) => void;
}

/**
 * The installed agents that can suggest, in the order they are asked until one answers
 * (`suggestersFor`): dragged into place, each with its model and a switch that leaves it unasked.
 */
export function SuggesterList({ value, onChange, hold }: SuggesterListProps) {
  const agents = useAgents();
  const [askable, setAskable] = useState<AgentId[]>();

  useEffect(() => {
    let cancelled = false;
    void window.tet.agents.askable().then((ids) => {
      if (!cancelled) {
        setAskable(ids);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const entries = suggestersFor(value, askable ?? []);
  /** Those of agents not installed now are kept behind, for when they are again. */
  const put = (shown: SuggesterEntry[]): void =>
    onChange([...shown, ...value.filter((saved) => !shown.some((entry) => entry.agentId === saved.agentId))]);
  const change = (changed: SuggesterEntry): void => put(entries.map((entry) => (entry.agentId === changed.agentId ? changed : entry)));

  return (
    <RowSection
      label="Suggested by, in order"
      hint="Asked in this order until one answers, for the commit message and pull/merge request suggestions."
      rows={entries.map((entry) => ({ id: entry.agentId, entry }))}
      reorder={{ dragType: DRAG_TYPE, onMove: (from, to) => put(reorder(entries, from, to)) }}
      renderRow={({ id, entry }, drag) => (
        <SuggesterRow key={id} entry={entry} name={agentName(agents, id)} drag={drag} onChange={change} hold={hold} />
      )}
    />
  );
}
