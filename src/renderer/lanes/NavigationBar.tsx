import { memo } from "react";
import { LANES, type Lane } from "../../shared/types/settings";
import { shortcutLabel, type ShortcutId } from "../shortcuts";
import { IconButton } from "../ui/IconButton";
import {
  ArchiveIcon,
  ChangeRequestIcon,
  ContactsIcon,
  FilesIcon,
  GearIcon,
  GitIcon,
  IssuesIcon,
  ProjectsIcon,
  type IconProps,
} from "../ui/icons";

/** The lane toggles' icons and labels, drawn in `LANES`' fixed order. */
const LANE_TOGGLES: Record<Lane, { title: string; shortcut?: ShortcutId; Icon: (props: IconProps) => React.ReactNode }> = {
  projects: { title: "Projects", shortcut: "toggleProjects", Icon: ProjectsIcon },
  git: { title: "Git", shortcut: "toggleGit", Icon: GitIcon },
  files: { title: "Files", shortcut: "toggleFiles", Icon: FilesIcon },
  issues: { title: "Issues", shortcut: "toggleIssues", Icon: IssuesIcon },
  "change-requests": { title: "Pull and Merge Requests", shortcut: "toggleChangeRequests", Icon: ChangeRequestIcon },
  contacts: { title: "Contacts", Icon: ContactsIcon },
  archive: { title: "Archive", shortcut: "toggleArchive", Icon: ArchiveIcon },
};

/** The lane toggles and settings, full height at the window's left edge (VS Code's Activity Bar);
 *  settings sits right after the lane toggles. A lane with nothing to show yet is dimmed, its
 *  tooltip saying what it waits for. */
export const NavigationBar = memo(function NavigationBar({
  shownLane,
  disabledLanes,
  onToggleLane,
  onOpenSettings,
}: {
  shownLane: Lane | null;
  /** What each lane that cannot be shown waits for. */
  disabledLanes: Partial<Record<Lane, string>>;
  onToggleLane: (lane: Lane) => void;
  onOpenSettings: () => void;
}) {
  return (
    <div className="navigation-bar">
      {LANES.map((lane) => {
        const { title, shortcut, Icon } = LANE_TOGGLES[lane];
        const waits = disabledLanes[lane];
        return (
          <IconButton
            key={lane}
            active={shownLane === lane && waits === undefined}
            disabled={waits !== undefined}
            onClick={() => onToggleLane(lane)}
            title={waits !== undefined ? `${title} (${waits})` : shortcut ? `${title} (${shortcutLabel(shortcut)})` : title}
          >
            <Icon />
          </IconButton>
        );
      })}
      <IconButton title={`Settings (${shortcutLabel("settings")})`} onClick={onOpenSettings}>
        <GearIcon />
      </IconButton>
    </div>
  );
});
