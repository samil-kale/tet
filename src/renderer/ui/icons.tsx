import {
  ArrowDown,
  ArrowUp,
  Bell,
  Bold,
  BookOpen,
  BookText,
  Building2,
  CaseSensitive,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  CircleAlert,
  CircleDot,
  CircleSlash,
  CircleX,
  Code,
  Coffee,
  Columns2,
  Copy,
  Download,
  Eraser,
  FaceSlightlySmilingPlus,
  File,
  FileCode,
  FileInput,
  FilePlus,
  FolderGit2,
  FolderInput,
  FolderPlus,
  GitBranch,
  GitGraph,
  GitCommitHorizontal,
  GitCompare,
  GitPullRequest,
  Globe,
  GripVertical,
  Heading,
  Highlighter,
  Info,
  Italic,
  Landmark,
  Link,
  List,
  ListCheck,
  ListChecks,
  ListOrdered,
  ListTree,
  ListX,
  LoaderCircle,
  Mail,
  Merge,
  LogIn,
  MessageCircle,
  MessageCircleCheck,
  MessageCircleQuestionMark,
  MessageCircleX,
  MessageSquareText,
  Package,
  Package2,
  Paperclip,
  Pencil,
  Play,
  Plus,
  Power,
  PowerOff,
  RefreshCw,
  Regex,
  RotateCw,
  Save,
  Search,
  Send,
  Settings,
  Shield,
  SquareArrowOutUpRight,
  SquareArrowRight,
  SquareCheck,
  SquareCode,
  StickyNote,
  SquareSparkles,
  SquareSplitHorizontal,
  SquareTerminal,
  Tag,
  TextQuote,
  Trash2,
  Undo2,
  User,
  UserMinus,
  UserPlus,
  Users,
  WholeWord,
  X,
  type LucideIcon,
} from "lucide-react";
import type { NoticeSeverity } from "../../shared/types/app";
import type { TimelineKind } from "../../shared/types/contacts";

export interface IconProps {
  className?: string;
}

/** The share of its 16-unit box every icon's drawing is cut to cover. */
const TARGET_EXTENT = 12.8;
const GRID = 16;

/**
 * Fits an icon by how much of its grid it draws on, since icons cover their grids unequally. Each
 * declares its extent — the side of its drawing's bounding box, half a stroke included — and the
 * viewBox is cropped to put that extent at TARGET_EXTENT. `strokeWidth` scales by the same factor,
 * or the crop would thicken every enlarged stroke. One meant to read smaller or larger than its
 * neighbours declares a wider or narrower extent, saying why at its site.
 *
 * An extent is the **geometric mean** of the box's sides, capped at about 87% of the box in the
 * long axis so a long thin icon does not outgrow its place.
 *
 * The box is `--icon-size`, stated in CSS. A new icon comes from lucide-react first (`Lucide`); a
 * hand drawing (`Svg`, or `FillSvg` for a fill-only one) is for what Lucide has no match for.
 */
function geometry(extent: number, cx: number, cy: number, grid = GRID, stroke = 0) {
  // The extent's share of the side is TARGET_EXTENT's of the 16 box, whatever the drawing's grid.
  const side = (extent * GRID) / TARGET_EXTENT;
  return {
    viewBox: `${cx - side / 2} ${cy - side / 2} ${side} ${side}`,
    strokeWidth: (stroke * side) / grid,
  };
}

/** `Svg`'s box for a fill-only icon on its own grid (git's mark). */
export function FillSvg({
  className,
  extent,
  cx,
  cy,
  children,
}: IconProps & {
  extent: number;
  cx: number;
  cy: number;
  children: React.ReactNode;
}) {
  return (
    <svg
      className={className}
      // Fallback only, as `Svg`'s.
      width="14"
      height="14"
      viewBox={geometry(extent, cx, cy).viewBox}
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

/**
 * `extent` and the centre `cx`/`cy` are the drawing's, on its `grid` (the 16 grid unless it says
 * otherwise). Also the agent icons' box (agent-icons.tsx).
 */
export function Svg({
  children,
  className,
  extent,
  cx = 8,
  cy = 8,
  grid = GRID,
  stroke = 1.5,
}: IconProps & {
  children: React.ReactNode;
  extent: number;
  cx?: number;
  cy?: number;
  grid?: number;
  /** The drawing's own stroke on its grid, scaled by the crop. */
  stroke?: number;
}) {
  const { viewBox, strokeWidth } = geometry(extent, cx, cy, grid, stroke);
  return (
    <svg
      className={className}
      // Fallback only: CSS `--icon-size` renders over these in a flex container; keep them equal.
      width="14"
      height="14"
      viewBox={viewBox}
      // A drawing wider than the box reaches past it uncut.
      overflow="visible"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

/**
 * A lucide-react icon as Lucide draws it: its whole 24-unit grid and its stroke of 2, filling the
 * box. One that must read otherwise is cropped like `Svg`: an `extent`, centred unless `cx`/`cy`
 * say otherwise, and a heavier `stroke` if it says so. The extents hold for the paths lucide-react
 * ships.
 */
function Lucide({
  icon: Icon,
  className,
  extent,
  cx = 12,
  cy = 12,
  stroke = 2,
}: IconProps & {
  icon: LucideIcon;
  extent?: number;
  cx?: number;
  cy?: number;
  stroke?: number;
}) {
  // `size` is the fallback only, as `Svg`'s; a `viewBox` overrides lucide's own.
  if (extent === undefined) {
    return <Icon className={className} size={14} />;
  }
  const { viewBox, strokeWidth } = geometry(extent, cx, cy, 24, stroke);
  return <Icon className={className} size={14} viewBox={viewBox} strokeWidth={strokeWidth} />;
}

/** Stroked heavier to lead a row. */
export function PlusIcon(props: IconProps) {
  return <Lucide {...props} icon={Plus} extent={14.79} stroke={2.3} />;
}

/** Drawn one pixel under the shared size, and half a pixel below the middle. */
export function CloseIcon(props: IconProps) {
  return <Lucide {...props} icon={X} extent={15.4} cy={11.31} />;
}

/** A tab's bar's "Close", as large as the bar's other buttons and centred as they are. */
export function BarCloseIcon(props: IconProps) {
  return <Lucide {...props} icon={X} extent={13} />;
}

/** In place of `BarCloseIcon` where a tab's bar takes it out of the split view: Lucide's circle-x with a
 *  larger cross, one notch above the shared size: it reads too small beside the bar's other icons. */
export function LeaveSplitIcon(props: IconProps) {
  return (
    <Svg {...props} extent={18} cx={12} cy={12} grid={24} stroke={2}>
      <circle cx="12" cy="12" r="10" />
      <path d="m16.5 7.5-9 9M7.5 7.5l9 9" />
    </Svg>
  );
}

/** Shows a row can be dragged to another place. */
export function GripIcon(props: IconProps) {
  return <Lucide {...props} icon={GripVertical} />;
}

/** A row's switch while the row is on. */
export function PowerIcon(props: IconProps) {
  return <Lucide {...props} icon={Power} />;
}

/** A row's switch while the row is off. */
export function PowerOffIcon(props: IconProps) {
  return <Lucide {...props} icon={PowerOff} />;
}

/** Sign in with an SBX access token. */
export function LogInIcon(props: IconProps) {
  return <Lucide {...props} icon={LogIn} />;
}

/** The SBX access token signed in with. */
export function CheckIcon(props: IconProps) {
  return <Lucide {...props} icon={Check} />;
}

/** A contact's message marked done, drawn a little larger: its box reads small beside Send to
 *  Agent's. */
export function DoneIcon(props: IconProps) {
  return <Lucide {...props} icon={SquareCheck} extent={16.5} />;
}

/** React to a contact's WhatsApp message, drawn a little smaller than Done beside it. */
export function ReactIcon(props: IconProps) {
  return <Lucide {...props} icon={FaceSlightlySmilingPlus} extent={18} />;
}

/** Mark all issues or change requests as read. */
export function ListCheckIcon(props: IconProps) {
  return <Lucide {...props} icon={ListCheck} extent={17.5} />;
}

/** A project, or a tab, sandboxed by sbx. A tab's badge sizes its own box. */
export function ShieldIcon(props: IconProps) {
  return <Lucide {...props} icon={Shield} />;
}

/** sbx's policy governed by an organization. */
export function LandmarkIcon(props: IconProps) {
  return <Lucide {...props} icon={Landmark} />;
}

/** The project row's mark for uncommitted changes. */
export function ChangesIcon(props: IconProps) {
  return <Lucide {...props} icon={GitCompare} />;
}

const SEVERITY_ICONS: Record<NoticeSeverity, LucideIcon> = {
  error: CircleX,
  warning: CircleAlert,
  info: Info,
};

/** Notice severities in a shared circle, so the shape carries the meaning as well as the color. */
export function SeverityIcon({ severity, ...props }: IconProps & { severity: NoticeSeverity }) {
  return <Lucide {...props} icon={SEVERITY_ICONS[severity]} />;
}

/** The notifications lane. */
export function BellIcon(props: IconProps) {
  return <Lucide {...props} icon={Bell} />;
}

export function BranchIcon(props: IconProps) {
  return <Lucide {...props} icon={GitBranch} />;
}

/** Branches' switch to the commit graph. */
export function GraphIcon(props: IconProps) {
  return <Lucide {...props} icon={GitGraph} />;
}

/** An archived session's reopen button. */
export function ReopenIcon(props: IconProps) {
  return <Lucide {...props} icon={SquareArrowOutUpRight} extent={17.5} />;
}

/** The projects lane, and the Contacts section's switch to the project's contacts, drawn a little
 *  larger: its box reads small beside the other lanes. */
export function ProjectsIcon(props: IconProps) {
  return <Lucide {...props} icon={SquareCode} extent={17.5} />;
}

export function WorktreeIcon(props: IconProps) {
  return <Lucide {...props} icon={FolderGit2} />;
}

/**
 * Git's mark as a hollow outline (`git-alt`): one filled path on a 32-unit grid. Nearly the whole
 * box, as a diamond inks half its bounding box; larger would clip the tips.
 */
export function GitIcon(props: IconProps) {
  return (
    <FillSvg className={props.className} extent={22.75} cx={16} cy={16}>
      <path
        fill="currentColor"
        d="M16 2c-.504 0-.996.184-1.375.563l-2.813 2.843c-.152.082-.28.2-.374.344l-8.876 8.875a1.947 1.947 0 0 0 0 2.75l12.063 12.063a1.955 1.955 0 0 0 2.75 0l12.063-12.063a1.947 1.947 0 0 0 0-2.75L17.374 2.562A1.92 1.92 0 0 0 16 2m0 2.031L27.969 16L16 27.969L4.031 16l8.282-8.281l1.75 1.75A2 2 0 0 0 14 10c0 .738.402 1.371 1 1.719v8.562c-.598.348-1 .98-1 1.719a1.999 1.999 0 1 0 4 0c0-.738-.402-1.371-1-1.719v-7.843l3.063 3.062A2 2 0 0 0 22 18a2 2 0 0 0 1.999-2a2 2 0 0 0-2.5-1.938L17.937 10.5A2 2 0 0 0 16 8a2 2 0 0 0-.53.063l-1.75-1.75z"
      />
    </FillSvg>
  );
}

export function SearchIcon(props: IconProps) {
  return <Lucide {...props} icon={Search} />;
}

/** The search field's "Match Case", VS Code's `Aa`. */
export function CaseSensitiveIcon(props: IconProps) {
  return <Lucide {...props} icon={CaseSensitive} />;
}

/** "Match Whole Word", VS Code's underlined `ab`. */
export function WholeWordIcon(props: IconProps) {
  return <Lucide {...props} icon={WholeWord} />;
}

/** "Use Regular Expression", VS Code's `.*`. */
export function RegexIcon(props: IconProps) {
  return <Lucide {...props} icon={Regex} />;
}

/** The Graph's search in commit messages. */
export function MessageIcon(props: IconProps) {
  return <Lucide {...props} icon={MessageSquareText} />;
}

/** The Graph's search in authors, and the Contacts section's switch to their names. */
export function UserIcon(props: IconProps) {
  return <Lucide {...props} icon={User} />;
}

/** The Issues and change requests sections' account to add, and a contact's bar's "Add to Project". */
export function UserPlusIcon(props: IconProps) {
  return <Lucide {...props} icon={UserPlus} />;
}

/** The Graph's search in paths. */
export function PathIcon(props: IconProps) {
  return <Lucide {...props} icon={File} />;
}

export function ChevronIcon({ expanded, ...props }: IconProps & { expanded: boolean }) {
  return <Lucide {...props} icon={expanded ? ChevronDown : ChevronRight} />;
}

/** A tab's working mark (`TabMark`), turning about its centre inside the svg (`.spinner`): a CSS
 *  rotation of the box wobbles wherever the box lies on a fractional pixel. */
export function SpinnerIcon({ className, ...props }: IconProps) {
  // Its arc lies at radius 9, inside the radius 10 of the circles and bubbles beside it (the other
  // marks, the severity icons): cropped by 9/10 of the 24 grid to their size, at their stroke.
  return <Lucide {...props} className={[className, "spinner"].filter(Boolean).join(" ")} icon={LoaderCircle} extent={17.28} />;
}

/** Drawn two pixels under the shared size. */
export function PlayIcon(props: IconProps) {
  return <Lucide {...props} icon={Play} extent={22.43} cx={13} />;
}

export function TagIcon(props: IconProps) {
  return <Lucide {...props} icon={Tag} />;
}

export function CommitIcon(props: IconProps) {
  return <Lucide {...props} icon={GitCommitHorizontal} />;
}

/** A pull or merge request, on either host. */
export function ChangeRequestIcon(props: IconProps) {
  return <Lucide {...props} icon={GitPullRequest} />;
}

/** Copies a link (`CopyLinkButton`). */
export function CopyIcon(props: IconProps) {
  return <Lucide {...props} icon={Copy} />;
}

export function StashIcon(props: IconProps) {
  return <Lucide {...props} icon={Package} />;
}

/** Discard, as IntelliJ's rollback. */
export function DiscardIcon(props: IconProps) {
  return <Lucide {...props} icon={Undo2} />;
}

/** Drawn larger than Lucide's own. */
export function ArrowUpIcon(props: IconProps) {
  return <Lucide {...props} icon={ArrowUp} extent={16.7} />;
}

/** Drawn larger as `ArrowUpIcon`. */
export function ArrowDownIcon(props: IconProps) {
  return <Lucide {...props} icon={ArrowDown} extent={16.7} />;
}

/** A model's suggestion. */
export function SquareSparklesIcon(props: IconProps) {
  return <Lucide {...props} icon={SquareSparkles} />;
}

/** Fetch. */
export function SyncIcon(props: IconProps) {
  return <Lucide {...props} icon={RefreshCw} />;
}

/**
 * A session stopped on an unanswered question, on its tab and project row. Shares the mark slot
 * with the bubble and the spinner, so it must differ from them at a glance.
 */
export function QuestionIcon(props: IconProps) {
  return <Lucide {...props} icon={MessageCircleQuestionMark} />;
}

/**
 * What cannot work as it stands in a dialog: its row or tab (`RowMark`, `SwitchTab.mark`). Its own
 * color, not `--tet-focusBorder`: see `.tab-mark-error`.
 */
export function CircleAlertIcon(props: IconProps) {
  return <Lucide {...props} icon={CircleAlert} />;
}

/** A tab whose agent cannot start, among the other tab marks' bubbles. Its own color, as
 *  `CircleAlertIcon`. */
export function TabErrorIcon(props: IconProps) {
  return <Lucide {...props} icon={MessageCircleX} />;
}

/** A finished turn nobody has seen yet. */
export function CommentIcon(props: IconProps) {
  return <Lucide {...props} icon={MessageCircleCheck} />;
}

export function RemoteIcon(props: IconProps) {
  return <Lucide {...props} icon={Globe} />;
}

export function GearIcon(props: IconProps) {
  return <Lucide {...props} icon={Settings} />;
}

/** The computer is kept awake while an agent works. */
export function KeepAwakeIcon(props: IconProps) {
  return <Lucide {...props} icon={Coffee} />;
}

/** It may sleep: Lucide's cup without its steam, which Lucide has none of, on the same grid so that
 *  the cup stays in place as it is switched. */
export function KeepAwakeOffIcon(props: IconProps) {
  return (
    <Svg {...props} extent={19.2} cx={12} cy={12} grid={24} stroke={2}>
      <path d="M16 8a1 1 0 0 1 1 1v8a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1h14a4 4 0 1 1 0 8h-1" />
    </Svg>
  );
}

/** The files lane. */
export function FilesIcon(props: IconProps) {
  return <Lucide {...props} icon={FileCode} />;
}

/** The issues lane, and a contact's message's Create Issue. */
export function IssuesIcon(props: IconProps) {
  return <Lucide {...props} icon={CircleDot} />;
}

/** A file for an issue's text. */
export function PaperclipIcon(props: IconProps) {
  return <Lucide {...props} icon={Paperclip} />;
}

/** An issue's title or text to change. */
export function PencilIcon(props: IconProps) {
  return <Lucide {...props} icon={Pencil} />;
}

/** An issue, a comment or a time entry to delete. */
export function TrashIcon(props: IconProps) {
  return <Lucide {...props} icon={Trash2} />;
}

/** The Issues section's source and a text box's link, drawn a little smaller: its diagonal reads large
 *  beside the bar's other buttons. */
export function LinkIcon(props: IconProps) {
  return <Lucide {...props} icon={Link} extent={22} />;
}

/** An issue or change request to close. */
export function CloseStateIcon(props: IconProps) {
  return <Lucide {...props} icon={CircleSlash} />;
}

/** An issue or change request to reopen. */
export function ReopenStateIcon(props: IconProps) {
  return <Lucide {...props} icon={CircleDot} />;
}

/** The Contacts lane, and a contact's tab. */
export function ContactsIcon(props: IconProps) {
  return <Lucide {...props} icon={Users} />;
}

/** The Contacts section's switch to their companies. */
export function CompanyIcon(props: IconProps) {
  return <Lucide {...props} icon={Building2} />;
}

/** The Contacts section's switch to those not in the project. */
export function OtherContactsIcon(props: IconProps) {
  return <Lucide {...props} icon={BookText} />;
}

const CHANNEL_ICONS: Record<TimelineKind, LucideIcon> = {
  whatsapp: MessageCircle,
  mail: Mail,
  note: StickyNote,
};

/** The channel a contact writes on, by a message, an address or a row of its channels; `sticky-note`
 *  for the user's note. */
export function ChannelIcon({ channel, ...props }: IconProps & { channel: TimelineKind }) {
  return <Lucide {...props} icon={CHANNEL_ICONS[channel]} />;
}

/** A contact merged into another. */
export function MergeIcon(props: IconProps) {
  return <Lucide {...props} icon={Merge} />;
}

/** A contact's bar's "Remove from Project". */
export function UserMinusIcon(props: IconProps) {
  return <Lucide {...props} icon={UserMinus} />;
}

/** A message's media, fetched to show. */
export function DownloadIcon(props: IconProps) {
  return <Lucide {...props} icon={Download} />;
}

export function ArchiveIcon(props: IconProps) {
  return <Lucide {...props} icon={Package2} />;
}

/** The Explorer header's "New File...". */
export function NewFileIcon(props: IconProps) {
  return <Lucide {...props} icon={FilePlus} />;
}

/** The Explorer header's "New Folder...". */
export function NewFolderIcon(props: IconProps) {
  return <Lucide {...props} icon={FolderPlus} />;
}

/** A tree header's "Collapse All", as IntelliJ's. */
export function CollapseAllIcon(props: IconProps) {
  return <Lucide {...props} icon={ChevronsDownUp} />;
}

/** A tree header's "Expand All", as IntelliJ's, drawn larger than Lucide's own. */
export function ExpandAllIcon(props: IconProps) {
  return <Lucide {...props} icon={ChevronsUpDown} extent={17.38} />;
}

/** Every filter field's "Clear" (FilterField). */
export function ClearIcon(props: IconProps) {
  return <Lucide {...props} icon={ListX} />;
}

/** "Send to Agent", an issue's or change request's bar and the annotate bar's. */
export function SendIcon(props: IconProps) {
  return <Lucide {...props} icon={Send} />;
}

/** A terminal's bar's "Annotate", cropped until its flat, open drawing reads as large as the pencil
 *  and the eraser beside it: as wide as the box lets it. */
export function AnnotateIcon(props: IconProps) {
  return <Lucide {...props} icon={Highlighter} extent={17} cx={12.5} />;
}

/** A terminal's bar's "Hand Over To". */
export function HandOverIcon(props: IconProps) {
  return <Lucide {...props} icon={SquareArrowRight} />;
}

/** A sandboxed terminal's bar's "Mount File...". */
export function MountFileIcon(props: IconProps) {
  return <Lucide {...props} icon={FileInput} />;
}

/** A sandboxed terminal's bar's "Mount Folder...". */
export function MountFolderIcon(props: IconProps) {
  return <Lucide {...props} icon={FolderInput} />;
}

/** A terminal's bar's "Restart". */
export function RestartIcon(props: IconProps) {
  return <Lucide {...props} icon={RotateCw} />;
}

/** The annotate island's "Delete", and a terminal's bar's "Clear", one notch above the shared size:
 *  it fills its 24-unit grid edge to edge, so its crop (18 of a full 19.2) leaves it just inside the
 *  box. */
export function EraserIcon(props: IconProps) {
  return <Lucide {...props} icon={Eraser} extent={18} />;
}

/** Local Changes' "View as List", and a text box's bullet list. */
export function ListIcon(props: IconProps) {
  return <Lucide {...props} icon={List} extent={17.5} />;
}

/** Local Changes' "View as Tree". */
export function ListTreeIcon(props: IconProps) {
  return <Lucide {...props} icon={ListTree} extent={17.5} />;
}

export function SaveIcon(props: IconProps) {
  return <Lucide {...props} icon={Save} />;
}

/** The Markdown preview beside the editor. */
export function SquareSplitHorizontalIcon(props: IconProps) {
  return <Lucide {...props} icon={SquareSplitHorizontal} />;
}

/** The Commands lane. */
export function SquareTerminalIcon(props: IconProps) {
  return <Lucide {...props} icon={SquareTerminal} />;
}

/** The Markdown preview alone. */
export function BookOpenIcon(props: IconProps) {
  return <Lucide {...props} icon={BookOpen} />;
}

/** The editor tab's diff toggle. */
export function CompareIcon(props: IconProps) {
  return <Lucide {...props} icon={GitCompare} />;
}

/** The editor tab's side-by-side toggle. */
export function SideBySideIcon(props: IconProps) {
  return <Lucide {...props} icon={Columns2} />;
}

export function HeadingIcon(props: IconProps) {
  return <Lucide {...props} icon={Heading} />;
}

export function BoldIcon(props: IconProps) {
  return <Lucide {...props} icon={Bold} />;
}

export function ItalicIcon(props: IconProps) {
  return <Lucide {...props} icon={Italic} />;
}

export function QuoteIcon(props: IconProps) {
  return <Lucide {...props} icon={TextQuote} />;
}

export function CodeIcon(props: IconProps) {
  return <Lucide {...props} icon={Code} />;
}

/** A text box's numbered list. */
export function ListOrderedIcon(props: IconProps) {
  return <Lucide {...props} icon={ListOrdered} />;
}

/** A text box's task list. */
export function ListChecksIcon(props: IconProps) {
  return <Lucide {...props} icon={ListChecks} />;
}
