import { memo } from "react";
import { LANES, type Lane } from "../../shared/types/settings";
import { shortcutLabel, type ShortcutId } from "../shortcuts";
import { IconButton } from "../ui/IconButton";
import { NoticesButton } from "../ui/NoticesButton";
import {
  ArchiveIcon,
  ChangeRequestIcon,
  ContactsIcon,
  FilesIcon,
  GearIcon,
  GitIcon,
  IssuesIcon,
  ProjectsIcon,
  SquareTerminalIcon,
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
  commands: { title: "Commands", Icon: SquareTerminalIcon },
  archive: { title: "Archive", shortcut: "toggleArchive", Icon: ArchiveIcon },
};

/** The lane toggles and settings, full height at the window's left edge (VS Code's Activity Bar);
 *  settings sits right after the lane toggles. A lane the active project has nothing for is left out. */
export const NavigationBar = memo(function NavigationBar({
  shownLane,
  hiddenLanes,
  onToggleLane,
  onOpenSettings,
}: {
  shownLane: Lane | null;
  /** The lanes the active project has nothing for. */
  hiddenLanes: readonly Lane[];
  onToggleLane: (lane: Lane) => void;
  onOpenSettings: () => void;
}) {
  return (
    <div className="navigation-bar">
      {LANES.filter((lane) => !hiddenLanes.includes(lane)).map((lane) => {
        const { title, shortcut, Icon } = LANE_TOGGLES[lane];
        return (
          <IconButton
            key={lane}
            active={shownLane === lane}
            onClick={() => onToggleLane(lane)}
            title={shortcut ? `${title} (${shortcutLabel(shortcut)})` : title}
          >
            <Icon />
          </IconButton>
        );
      })}
      <IconButton title={`Settings (${shortcutLabel("settings")})`} onClick={onOpenSettings}>
        <GearIcon />
      </IconButton>
      <NoticesButton />
    </div>
  );
});
