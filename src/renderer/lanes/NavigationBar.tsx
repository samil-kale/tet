import { memo, useCallback } from "react";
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
  SquareTerminalIcon,
  type IconProps,
} from "../ui/icons";

/** The lanes with a toggle at the bar's top, in `LANES`' fixed order; Notifications has the bell. */
const TOGGLED_LANES = LANES.right.filter((lane) => lane !== "notifications");

/** Their toggles' icons and labels. */
const LANE_TOGGLES: Record<
  (typeof TOGGLED_LANES)[number],
  { title: string; shortcut?: ShortcutId; Icon: (props: IconProps) => React.ReactNode }
> = {
  git: { title: "Git", shortcut: "toggleGit", Icon: GitIcon },
  files: { title: "Files", shortcut: "toggleFiles", Icon: FilesIcon },
  issues: { title: "Issues", shortcut: "toggleIssues", Icon: IssuesIcon },
  "change-requests": { title: "Pull and Merge Requests", shortcut: "toggleChangeRequests", Icon: ChangeRequestIcon },
  contacts: { title: "Contacts", Icon: ContactsIcon },
  commands: { title: "Commands", Icon: SquareTerminalIcon },
  archive: { title: "Archive", shortcut: "toggleArchive", Icon: ArchiveIcon },
};

/** The right lanes' toggles, full height at the window's right edge (VS Code's Activity Bar), at its
 *  foot settings and below it the bell. A lane the active project has nothing for is left out. */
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
  const toggleNotifications = useCallback(() => onToggleLane("notifications"), [onToggleLane]);
  return (
    <div className="navigation-bar">
      {TOGGLED_LANES.filter((lane) => !hiddenLanes.includes(lane)).map((lane) => {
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
      <IconButton className="navigation-bar-settings" title={`Settings (${shortcutLabel("settings")})`} onClick={onOpenSettings}>
        <GearIcon />
      </IconButton>
      <NoticesButton active={shownLane === "notifications"} onToggle={toggleNotifications} />
    </div>
  );
});
