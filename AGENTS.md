# AGENTS.md

## What this is

TET is a git workspace for coding agents: Electron + React + xterm.js, several repositories open
at once, each with its own git lane and its own agent and shell tabs. Git is for navigation and
control of the repository state; the work happens in the tabs, so anything git can't do in two
clicks belongs in an agent or a shell, not in a new dialog.

This file holds rules of conduct, cross-file invariants and where things live. A reason that fits
one file is a comment at that site, not an entry here. Adding here means cutting.

Comments, here and in code, say what holds and why, in a sentence: never how it was found, what
was measured, history, dates, version numbers or links, nor a list that only copies the code (name
its source instead). An agent's tested version is its `install.verifiedVersion` alone. The one
exception: code carrying an older version for a while (a migration, a legacy fallback) says so with
the date it goes.

References:
- **GitHub Desktop** for the git half (shapes, not scope).
- **VS Code** for the UI: classic layout, Dark Modern's palette, tab semantics, theme names.
- **IntelliJ** where VS Code has no answer, and for the git lane's tree: the commit view's
  checkboxes, tree headers, toolbar spacing, its themes, its font (JetBrains Mono for terminals and
  editor), an issue's text rendered from its Markdown (`tracked-text.ts`).
- **Monaco** for the editor tab.
- VS Code's **GitHub Pull Requests and Issues** for the rest of the Issues and change requests
  lanes and their tabs. An issue's tab writes its title, text, comments, state and fields, uploads
  what the tracker takes from a token (`uploads`), and makes and deletes issues; a change request's
  tab writes the same, approves and merges. Nothing else until asked. A field is whatever the
  tracker lists (`TrackedField`), read by `GitProviderIssues.read`, set by its `listOptions` and
  `setField`: a new one is an entry of a provider, never a view.

## Do not restart the app yourself

Build and typecheck freely, but ask the user to restart — and before anything that tears down a
project's tabs.

## Where things live

- `src/` is one folder per process — `main/`, `renderer/`, `preload/`, `cli/` — plus `shared/`,
  the only folder imported across them (`no-restricted-imports` in `eslint.config.mjs`), and only
  for what two processes use; its types lie by area in `shared/types/`.
- `src/main/` is layered: an area imports the areas of its own layer it is allowed and every layer
  below, never one above (`MAIN_LAYERS` in `eslint.config.mjs`), bottom first:
  0. `util/`: helpers of no area — the platform, starting processes, running a module in a
     `utilityProcess` of its own, logging, reading `.git` without git.
  1. `store/`: what TET keeps and reads back — projects, settings, environment variables,
     `tet.json`, the data folder's layout — and what resolves against it: a repository's or
     worktree's folder, the saved theme, pasted content. A store of one area stays in it
     (`sbx-local.ts`, `providers/accounts.ts`).
  2. The areas, apart from each other but `sbx/` using `agents/`: `git/` (the git process and
     everything talking to it, and the Explorer's walk and search in their own process), `agents/` (each agent and what drives one: hooks, readiness, PATH,
     the install check, asking), `sbx/` (the `sbx` CLI), `providers/` (each host a folder, a file per
     group of `GitProvider` as `AgentDefinition`'s), `update/` (the auto-update), `contacts/` (the
     contacts, each one person's WhatsApp chat and mails, read and written over the linked WhatsApp
     account and the mail account by a `utilityProcess` of its own).
  3. `terminals/`: pty, sessions, where a tab runs and the side it runs on (`TabSide`), its
     control token. Flat beside it `ops.ts`: what the services of layer 5 do for both transports, as types.
  4. `ctl/` (`tet-ctl`): drives the tabs through `ControlTerminals`; the caller's side
     (`CallerSide`) extends the tab's.
  5. The services both transports share, flat but `change-requests/`: `projects.ts`,
     `requirements.ts`, `issues.ts` (the issue tracker), `change-requests/` (making, reading and
     writing pull or merge requests on the repository's own remote; `watch.ts` tells of them) and
     `tracked.ts`, what both do alike, by `TrackedKind` (`trackedOps`, their sessions), and
     `contact-sessions.ts`, a contact's message sent to an agent as an issue is.
  6. The wiring: `ipc/` (the `TETApi` handlers, registrars by area, each taking only the
     singletons it touches) and, flat, the startup (`main.ts`, `uncaught.ts`), the window
     (`window.ts`) and `settings-access.ts`.

  Files that belong together are a folder; one that stands alone stays flat in its layer. A new
  folder or flat file joins a layer in `eslint.config.mjs`, or lint refuses to run.
- Every IPC channel is typed in `src/shared/ipc.ts`, off `TETApi`, and used only through its
  wrappers — `handle`/`on`/`once` (`src/main/ipc/channels.ts`) and `window.ts`'s `send` in main,
  `invoke`/`send`/`subscribe` in the preload — never a bare `ipcMain`, `ipcRenderer` or
  `webContents.send` call with a string.
- `src/renderer/` is layered the same way (`RENDERER_LAYERS`), bottom first:
  0. Flat helpers of no view (`platform.ts`, `paths.ts`, `identity.ts`, `resolved-ref.ts`,
     `ref-lifetime.ts`, `shortcuts.ts`) and `themes/` (the stylesheets and the colors built from them).
  1. `ui/`: views and hooks of no feature — dialogs' frame, fields, menus, the tree row and the
     tree it lists, icons — and, in `annotate/`, what a terminal's and an editor's annotations share.
  2. `editor/`: the editor tab — monaco + shiki, the tab's model and opening a file in one; in
     `tracked/` an issue's or change request's tab, and what the Issues and change requests sections
     share of them; in `contact/` a contact's tab, and what the Contacts lane shares of it.
  3. `tabs/`: the Tabs section and the tab area — panes, split view, the terminals (xterm, link
     providers), hosting editor tabs beside them (`pane-tab.ts` tells terminals and editors apart).
  4. `git/`: running a git action from the views above it (`run-action.ts`), and the questions and
     login every one of them asks alike.
  5. `lanes/` and `dialogs/`, apart from each other. Each lane is a folder of `lanes/` (one per
     `LANES` entry; `files/` also holds Seti's file icons) and imports no other lane; beside them,
     their state (`use-lanes.ts`) and the Navigation Bar that toggles the right ones (`NavigationBar.tsx`).
  6. The shell, flat: `App`, `Startup`, `StartupMascot`, `main.tsx`, `styles.css`, and what feeds `App` from main
     (`use-ref-feeds.ts`). `assets/` holds the app icon, for the window and the packages, and the
     fonts the app ships with their licenses (`fonts/`).
- Each agent is a folder under `src/main/agents/`, described by one `AgentDefinition` (`agent.ts`
  documents every field), grouped by what it can do — `install`, `terminal`, `ask`, `sessions`,
  `turns`, `host`, `sandbox` — each present whole or not at all: whether an agent can do something
  is whether it has the group (`hasSandbox`), never a list of ids. Shared code imports only the
  registry (`agents/index.ts`), `agent.ts`'s types and the agent-neutral files beside them, never an
  agent's own folder. A new agent must fit the data model (below) and is a new folder and one
  registry entry, nothing else (its icon is data, `icon`). No code outside `agents/` names an agent
  (user-facing text may) but the shell, which TET runs saved commands and plain terminals in. What
  no group covers extends the groups, never a branch on an id.
- **A project is its repository and its worktrees** — the words for them, in code, texts and
  comments alike. The repository is the folder the user opened, holding `.git`; never call it a
  worktree (nor "main worktree"), and there is no noun for both: where one of them is meant — where
  tabs, git and the Explorer run — it is addressed by a `ProjectRef { projectId, worktree? }`
  (without `worktree`: the repository), resolved to its folder and name as a `ResolvedRef` (main's: `RuntimeRef`), and
  said as "the repository or a worktree". A worktree has no id of its own; one string
  (`refKeyOf`, a `refKey` where held) only where a single key is unavoidable. A bare `key` is a
  worktree's folder key alone. The one whose tabs are shown is the active one (`activeRef`).
- A project needs git — a folder without it is refused. Its id is `tet.id` in the repository's own
  git config (`projects.ts`'s `resolveProjectId`), shared by its worktrees.
- `tet.json` in a repository's root describes the project and travels with it (`PROJECT_FILE`,
  `src/main/store/tet-json.ts` documents its fields). Missing means nothing configured, broken never
  does; nothing writes over a broken file. A worktree has none of its own: it takes its project's
  (`configRoot`) and changes nothing of it.

## Data model: `~/.tet`

Everything TET keeps lives here (`data-root.ts`, `project-dirs.ts`). The layout is fixed: every
change, and every agent added, fits it. The one file TET writes elsewhere is sbx's first-run marker
(`Platform.sbxFirstRunMarker`). Chromium's own profile stays in Electron's `userData`.

```
~/.tet/
  settings.json  environment.json  projects.json  sbx-local.json  *-accounts.json  git-logins.json
  repos-cache.json
  errors.log
  bin/                             tet-ctl, first on every tab's PATH
  askpass/                         for TET's git runs and its host tabs
  update/
  config/<agent>/                  a host tab's setup, once per agent (HostSetups)
  contacts/                        the contacts, their messages and notes (contacts.db, SQLite), each address's fetched media, the notes' files, the linked WhatsApp's keys (whatsapp/auth/)
  projects/<id>/                   id: the repository's `tet.id`
    archive.json                   the sessions kept archived in the repository and its worktrees
    issues-seen.json               each issue's update as its tab showed it, and since when others count as unread
    issue-sessions.json            the session linked to each issue, in the repository or a worktree
    change-requests-seen.json      the same of the change requests, and whose checks their tab showed failed
    change-request-sessions.json   the session linked to each change request
    contact-sessions.json          the session linked to each contact, by TET's id of it
    drops/                         pasted or dropped content without a path, for host tabs
    sandboxes/repository/<agent>/  the repository's sandbox of the agent, mounted whole
      sessions/                    the host side of its session mounts
      handovers/                   another agent's session a tab here takes over, copied
      drops/                       pasted or dropped content without a path, for its tabs
    sandboxes/<key>/<agent>/       a worktree's
    worktrees/<key>/               a worktree TET made
```

- **Machine-wide or per project, nothing between.** The top level holds what is global or secret;
  `projects/<id>/` only what a sandbox may see — never a setting, a token or an sbx value; its JSON
  files hold session ids and issue or change request numbers or contact ids with timestamps alone
  (a contact's addresses, name and messages stay in `contacts/`). Removing a project deletes its folder.
- **A sandbox sees its agent folder, and nothing else of `~/.tet`** — but the worktree it runs in,
  and a worktree or path handed to it (dropped, or by `worktrees-agent-merge`), mounted as a drop.
  What a sandboxed tab needs from TET lies in `sandboxes/<repository|key>/<agent>/`, mounted whole;
  nothing of TET's gets a mount of its own (the one exception in the sbx section).
- **One thing, one name, on both sides.** What host and sandboxed tabs both keep is a folder of the
  same name: `projects/<id>/<name>/` for the project's host tabs (`config/<agent>/` if it knows no
  project), `<agent folder>/<name>/` for sandboxed ones.
- **Split only where a sandbox forces it.** Repository, worktree and agent divide `sandboxes/`
  alone; a folder beneath `projects/<id>/` or an agent folder is flat, its entries kept apart by
  their names (one subfolder per entry where it goes as a whole, as `handovers/`).
- **What exists is handed over, never copied.** A host tab gets the original path; one outside a
  sandboxed tab's sight is mounted rw at its container path (`mountDropped`), never written into
  `tet.json`. Only what has no path of its own (a browser's drop, a pasted image) is written, into
  `drops/` on either side; a handover copies what sits in another agent's store.
- **Sessions stay the agent's own.** TET lists them from the agent's own store, per repository or
  worktree (`SessionProvider`), and keeps only ids: which are archived (`archive.json`; shown in the
  Archive lane instead of as a tab, until reopened or deleted) and which are linked to an issue or
  change request (the `*-sessions.json`).
- **An agent that cannot fit is not added**: one needing project data on the host, session records
  kept by TET, or a running process to list its sessions. Bending the model for one agent is the
  user's call.

## Never assume the agents behave alike

The agents are different products in the same kind of tab, alike in nothing: readiness, how
Ctrl+C quits, colors, turn reports, resize redraw, how a pasted path is quoted (`quotePath`). So
anything about how a CLI is driven is an `AgentDefinition` field with a value per agent (or what its
`host.prepare` returns, e.g. the env that makes a resize redraw in place), found through this same
pty for that agent, never taken from another. The right mouse button alone is decided per click, by
the terminal's mouse mode (`terminal-views.ts`), not per agent.

## Never touch the user's agent configuration

Everything TET generates for an agent lives under `~/.tet` (the data model above) and is pointed
at from outside. `host.prepare` and `sandbox.prepare` are the only places an agent writes
configuration; beyond them it touches only its own sessions: when the user renames or deletes one,
and every one of a worktree it deleted, once its folder is gone (`removeAllSessions`).

## Cross-platform

Must work on Windows, Linux and macOS; no OS-specific behaviour without an equivalent for the
others.

- **What differs between them is a `Platform` member** (`src/shared/platform.ts`), named by what it
  means (`pathsIgnoreCase`, `spawnsThroughCmd`), never by which OS it is. Main reads `PLATFORM`
  (`host-platform.ts`), the window its own (`renderer/platform.ts`); nothing else asks for
  `process.platform` or `navigator.platform`. The id is data alone (tet.json's `os`, the app's
  info); only `install.test.ts`, testing each OS's own installer, branches on it. A new difference
  extends the interface.
- Paths through `path.join`; every agent, shell tab and `sbx` spawn through `resolveCommand`
  (`src/main/util/process.ts`), never `shell: true`.
- Every HTTP request goes through Electron's `net.fetch`, never the global `fetch`; code the tests
  run under node takes it as a parameter defaulting to `net.fetch` (`resumableDownload`). One that
  reads a redirect instead of following it uses `net.request`, the same stack. The one exception is
  the contacts process (`contacts-host.ts`): Baileys opens its own WebSocket and fetches media
  itself, ImapFlow and nodemailer their own TLS sockets.
- A file another process reads (hook settings, launchers) is written beside the target and renamed
  into place.

## Read structure, never messages

What a CLI tells TET is read from its exit code or its `--json` (`sbx policy ls --json`'s
`organization`), never from the words of an error or of human-facing output. Text is matched only
where the tool offers nothing else (git has no error codes: `AUTH_FAILURES`, under `LC_ALL=C`), said
in a comment at that site.

## Git

- Git is never reimplemented and never run from the renderer. `src/main/git/git.ts` wraps the CLI
  in its own `utilityProcess` (`git-host.ts`, via `git-client.ts`): nothing in `git.ts` or
  `git-host.ts` imports electron, everything crossing the boundary survives a structured clone.
- Count git invocations: anything added to the refresh path must earn its process (the budget is
  commented at `git.ts`'s `readState`).
- `Repository` is the single source of truth for the git lane and the tabs; every git command
  that changes an open repository goes through `Repository.runAction` (renderer:
  `git/run-action.ts` — `useBranchActions` for branch commands, `useFileAct` for the changes list
  and the Explorer). Reads run beside it, and so does the periodic fetch, which actions wait on.
- Remote commands run with `NETWORK_ENV`. **TET writes into no credential helper itself**: a login
  typed into TET reaches git through askpass (`GitLoginStore.run`), and git stores it in the
  user's helper; where there is none, TET keeps it sealed in `~/.tet/git-logins.json`.
- TET never diffs: it hands monaco's diff editor two texts (`Repository.readFile`).
- **A linked worktree is a worktree and belongs to its project; it is not a project.** It only
  behaves like one in places (its own row, tabs and git lane): never design from "a worktree is a
  project". TET makes its worktrees at `~/.tet/projects/<id>/worktrees/<key>`; the key is given once
  and never changes. Each opens with its project, listed under its row (`Project.worktrees`) and in
  the branch tree's Worktrees (`RepositoryState.worktrees`), both read off the disk. One made
  elsewhere (plain `git worktree add`) has no key: shown greyed, never opened, renamed or deleted by
  TET. A worktree and its branch are one: made together at the default branch (`worktreeBase`),
  named by the branch, deleted together, never switched; renaming it renames the branch alone. Its
  base is TET's own `branch.<name>.base`, as `createBranch` records any branch's. Removing a project
  deletes the worktrees TET made, with their branches.

**Scope.** Everything the git lane does fits in a context menu, an icon button or a question. Of
that, GitHub Desktop's set: the branch tree (branches, remotes, tags, stashes), checkout, branch
create/rename/delete, tag create/delete, merge and rebase onto a branch, abort, per-file diff,
discard, `.gitignore`, fetch/pull/push, commit of the checked changes (IntelliJ's checkboxes, no
staging), the read-only commit graph (VS Code's "Auto": HEAD, its upstream and the default branch;
a commit's files diffed against its first parent; searched by message, author or path), stash of
all and apply/pop/drop, remote URL, worktrees (add, rename, delete), init and clone (via
`GitProvider`), a commit message suggested by an installed agent, and a pull or merge request of a
local branch, the checked-out one first (`change-requests/create.ts`). Where Desktop differs from
git's defaults, follow Desktop. The project row's entries are repository-wide and never touch the
working tree — but a worktree's own row, which is that tree, and its merge into the base, run where
the base is checked out.

Don't add without being asked: staging or per-line staging, history beyond the graph, cherry-pick,
revert, squash, reorder, bisect, submodules, conflict resolution beyond aborting, discarding
single lines, pull with rebase, force push. A command needing a list, a message field or a
per-line decision is for an agent.

## UI rules

- **Layout**: lanes left and right of the tab area (`LANES`, by side, in that fixed order), none of them
  a tab. Left: the projects (with their worktrees) and below them the Tabs section, toggled by shortcut
  alone. Right, toggled by the Navigation Bar at the window's right edge (`NavigationBar.tsx`, full
  height, at its foot settings and below it the bell of the notifications'
  lane): git, files, the project's issues (read from its tracker, written from an issue's tab and the
  section's new issue, rename and delete), its repository's pull or merge requests (read from its own
  remote, written from their tab and opened from the section's new one, as from Branches), the contacts
  (their WhatsApp chats and mails, written to from their tab, one who has not written yet made from the
  section's new one), the commands and the archived tabs (taken out of the Tabs section, their sessions kept), and the notifications. A
  lane the active project has nothing for is left out (`App`'s `hiddenLanes`): issues and change
  requests by what its host has switched on (`tracked.offered`), contacts until WhatsApp is linked or
  email signed in, in Settings. Each side shows one at most; a toggle swaps it in, or closes it where it is shown (`use-lanes.ts`). No pinning, no reordering. Which lane a side shows and its width are the
  window's layout storage. The Tabs section lists the agent, shell and editor tabs of the active
  repository or worktree, in one order, a session's framed with those of what it is linked to
  (`tab-groups.ts`) — VS Code's preview rule, one preview tab each (`editor-tab.ts`); no pane has a tab strip, but every tab a bar naming it (`.editor-bar`).
- **Section titles are the screen's, code names the code's**: Projects `ProjectList`, Tabs `TabList`, Commands
  `CommandList`, Branches `BranchTree` (its header's button swaps it for Graph `CommitGraph`),
  Local Changes `ChangesList`, Search `FileSearch`, Explorer `Explorer`, Issues `IssueList`, Pull Requests or
  Merge Requests (the host's word) `ChangeRequestList`, Contacts `ContactList` (its header's button
  swaps it for Other Contacts, those not in the project, to assign them), Archive `ArchiveList`, Notifications `NoticeList`. Each title heads a
  `Section`, drawn by the list itself or, for the git and files lanes, by `GitLane` and `FilesLane`
  around them — never a "pane".
- **Texts are cased as VS Code's**: Title Case for what names an action, a dialog or a section — a menu
  entry, a button, a link that acts, an icon button's tooltip, a dialog's title ("Rename Session...",
  "Open in External Editor"; articles, conjunctions and prepositions stay lower case but as first or last word).
  Sentence case for all else: field and group labels, checkboxes, options, placeholders, messages, notices,
  and a tooltip that explains (why a button is off, what a double-click does).
- **A section's rows drag onto a terminal**, which types what was dropped: a file's or folder's
  path (`TreeRow`'s `dragPath`), else what the row names (`DragName`, `ui/row-drag.ts`), its kind
  before it where the tab's agent reads prose (`AgentTerminal.labelsDrops`). A new section, or a
  new kind of row in one, comes with an *offer* to add its drag — the user decides. An Issues,
  change requests or Archive row opens instead: the pane or snap zone it drops on takes its tab.
- An issue or change request reaches an agent through "Send to Agent" (its row's menu, its tab's
  menu and bar), a contact from its row's menu and its tab's bar, a contact's message or mail from its row in the tab: a new tab of the agent picked, with it as the
  first prompt. Each has one session per project, and a session one of each kind: once linked, those
  places offer "Open Session" — but a contact's message, whose button then sends it into the
  session ("Send to Session"), typed into its prompt without Enter once it runs — and the session's
  tab "Open Issue", "Open Pull/Merge Request" or "Open Contact". Where the project has an issue tracker, a contact's message also goes to an agent
  that makes an issue of it ("Create Issue with Agent"), its session linked to that issue, never to
  the contact. TET sends on WhatsApp and by mail only what the user writes in the box at the end of
  the contact's tab, and the reaction they pick on a WhatsApp message (a mail to the contact alone, never their Cc): never a read receipt, and every mail
  folder is opened read-only, so no mail turns seen; a sent mail's copy is all it writes there.
  The box's Note tab sends nothing: a note stands among the messages, never counts as the contact's newest one, goes to an agent as
  a message does, and marks the contact's row until it is done.
- **Split view**: up to four panes in fixed presets, reached only by dragging a tab's row or its
  bar onto a snap zone. Every rule is in `src/renderer/tabs/pane-layout.ts`, the state in
  `use-project-layouts.ts`, called from `App`.
- **Everything the user is told is a notice** — `notify()` (`src/renderer/ui/Notices.tsx`; main
  sends `app:notice`) — **unless a dialog on screen says it** (below). No other view keeps a message
  of its own but the Search section, whose failure stands in its header as VS Code's does. A status
  (marks, progress bar) is not a notice. A tab's process that ended unasked says so in its own
  terminal, as a `[TET]` line with how to go on (`terminal-session.ts`).
- **Every question is `confirm`/`prompt` from `Dialog.tsx`**, asked by the view offering the
  action; the main process asks nothing, no native message boxes. Ask only before something
  irreversible: removing a project asks only when it takes worktrees along. Card dialogs are drawn in
  `DialogFrame`. The exception: an agent's `env-request`, answered in `EnvDialog`.
- **A dialog on screen says what concerns it; prefer this to a notice**, where the answer was typed
  (the places: `DialogError`, `ui/Field.tsx`). So **a question runs its own answer** (`useSubmit`,
  `PromptOptions.submit`): the dialog stays up while the action runs, which hands its failure back
  (`ActionResult`). A `confirm` has no field, so it notifies. Where a new failure message goes is the
  user's call: propose those places and ask before building it.
- **Nothing is written until Save**; Cancel and Escape drop edits. Exceptions, acting at once:
  signing in or out of an account (Docker in the SBX dialog, a host's in Add Repository and
  Settings, the mail account in Settings), linking or unlinking WhatsApp, and Add Repository's namespace pick. A setting reaches an agent at its setup
  (`AgentPaths`), so it applies to tabs started afterwards; the theme and the idle reminder redo the
  host setup, once per agent (`HostSetups`).
- **One progress indicator per section** (`ProgressBar.tsx`): a new slow reason feeds the existing
  bar, and nothing spins for progress. Before there is a section, the app icon as ASCII art covers the
  window (`StartupMascot`).
- **The keyboard belongs to the terminal**: TET's key handler runs before xterm and takes nothing
  an agent could have received. Check every new shortcut against `src/renderer/shortcuts.ts`. No
  window shortcut closes a tab.
- **The renderer**: terminal output never goes through React state — the xterm and editor instances
  live outside React (`terminal-views.ts`, `editor-views.ts`), the views around them (a pane's frame
  too) in it. The views under `App` are memoized: hand them stable props (`useCallback`, `useMemo`,
  `identity.ts`).
- **Anything that changes the box xterm measures refits the pty**: hide with `visibility`, frame
  with an overlay, resize only once dragging settles.

### Look

- Colors only from the themes' `--tet-*` variables, named by VS Code's color ids. The layer, its
  rules and exceptions, and how a VS Code theme becomes a TET theme: `src/renderer/themes/THEMES.md`.
- **Islands on a ground**, IntelliJ's: each section of a lane and each pane is an island
  (`--tet-editor-background`, `--island-radius`), standing `--island-gap` apart on the window's
  ground (`--tet-app-background`), which the title bar row and the Navigation Bar
  sit on. No line draws an island or parts two: its fill sets it off the ground, the gap parts
  them, and a sash is that gap.
- **A Markdown text lives in a shadow root** (`markdown-preview.css`), which no rule of `styles.css` reaches: what it shares with the app's look — the pill of a name or label, the task checkbox — is stated there a second time, by design, and a change to one is made to the other.
- Shared sizes are stated once, in `styles.css`'s `.app`; check the neighbouring view before
  inventing one.
- Icons come from Lucide first (`icons.tsx`). The file icons are generated by `scripts/file-icons.js`:
  re-run, never edit.
- Icons and marks are monochrome. The one accent is `--tet-focusBorder`, for anything that marks or
  points — but the Navigation Bar's shown lane, a filled box as IntelliJ's stripe draws it.
  Exceptions: the start's mascot (the app icon's colours), git status letters, the error mark, a notice's severity icon, an editor tab's unsaved
  dot, the file icons, an issue's avatars, a change request's meters and check dots and a contact's
  message marked done and its row's dot for a note not done (the terminal's ANSI green, yellow, red). A theme whose own mark colour differs sets it in place of the accent
  (`THEMES.md`).
- **A git name or a file's path in a sentence is set apart from the words around it** — a branch,
  a remote, a tag, a stash — in every menu entry and every question (message, detail, checkbox,
  field label), through `named` (`ui/named.tsx`), never a span of the caller's own. Plain stay a
  count (`3 files`), what a notice or a progress line says, and every other kind of name (a project,
  an account, a host, a command): ask the user before setting one of those apart.
- **Nothing is cut off hard or ends in an ellipsis; it fades out.** Text too long for its room and
  rows past a scroller's end fade over `--text-fade`, by a mask that runs only while something
  overflows (`text-fade`, `rows-overflow` in `styles.css`, as a tab's label does). A new text class
  joins that rule, a new scroller of rows the other; the mask covers the whole box, so a text with a
  border or an icon beside it is wrapped (`.dropdown-label`). Viewers of content (editor, Markdown,
  images, code field), boxes drawing their own edge (a dropdown's list) and a dialog's scrollers
  are no such scroller.
- Row hover is `--tet-list-hoverBackground`, action button hover `--tet-toolbar-hoverBackground`.
- A disabled control is dimmed, never recolored (opacity 0.4, the default cursor): every new
  control gets that state with it.
- When two things that should look identical don't, measure them (`getComputedStyle` on the built
  stylesheet) instead of guessing.
- **Every text field or textarea gets `useTextContextMenu`** (`ui/use-text-context-menu.ts`)'s
  Cut/Copy/Paste/Select All on right click, since Electron shows none of its own.

## Turns and tab marks

A tab and its project row show *working* (spinner), *waiting for an answer* (question mark) or
*finished out of sight* (speech bubble); at the row's right edge, on a tab one alone, ranked error/missing
> waiting > working > finished.

- **Nothing is read off the terminal or a file.** Every agent reports its turn over the control
  channel as `tet-ctl hook <event>`, addressed by `TET_TAB_ID`: as a hook command, or an extension
  posting the same request. A turn the user cut short is reported only by an agent whose hook can
  tell (`AgentTurns.stopCutShort`); for the rest reconcile ends it by the agent's own session record
  (`AgentSessionInfo.turnEndedAt`) — never starts one, never marks.
- The main process sets the state (`TabSessionManager.hookEvent`); the renderer decides what is
  shown (`useTabMarks`) and clears what was seen (`tabs.seen`).
- A tab is asked to quit (`terminal.quitPresses`) before it is killed.

## The control channel: `tet-ctl`

Lets an agent ask the app for what the filesystem and git can't give (theme, projects, tabs). A
second transport onto the same singletons `ipc/` is handed (`Repository`, the session managers,
`projects.ts`), never a second implementation; a verb may combine them where the window has no
counterpart (`worktrees-agent-merge`). Contract and verbs, each answer typed (`ControlResults`):
`src/shared/ctl.ts`; server: `src/main/ctl/ctl-server.ts`; handlers: the `ctl-*verbs.ts` beside it,
on what `ctl-verb.ts` gives them (`ControlDeps`, `ControlTerminals`, `resolveCallerRef`); CLI:
`src/cli/tet-ctl.ts`.

- **Environment variables** (`src/main/store/environment.ts`): tokens and passwords an agent needs
  are typed only into TET's dialog (`env-request`), never the chat. They lie in profiles, a project
  and its worktrees running in one (`Project.envProfile`); the default is only what a new project gets. One
  naming an agent's home (`SessionProvider.homeEnv`) is read as a project opens and as a profile is
  applied to it (`setProjectEnvProfile`), for the agent's tabs, its sessions and the runs TET makes of
  it alike. The account of the project's host is kept like them: a host tab gets its token as the host
  CLI's variables (`tokenEnv`) and as git's login for that host alone, through askpass after the
  user's helper (`terminals/account-env.ts`). A sandboxed tab gets none of it all but the account the user
  passes on, by its host (`SbxLocalStore.accountHost`): the remote is a sandbox's to rewrite. While SBX is
  enabled a project's host tabs run in no profile either (`projectVariables`).
- A caller is a project, a worktree (`TET_WORKTREE`, its key) and a tab; its ids count only with
  the token made for them (`ctl-token.ts`): a terminal gets its tab's token, never the run's.
- A host caller reaches every project and every one of its tabs; a sandboxed one what runs in a
  sandbox of its project (`ControlVerb.sandbox`, `SANDBOX_CALLER`). **Refuse a sandbox only what it
  cannot do itself**: where it already can and `tet-ctl` doing it changes nothing beyond that, the
  verb answers there.
- **Direction of travel**: every setting in `settings-get` becomes settable through `tet-ctl`. A
  new or extended setting comes with an *offer* to add its key to `settings-set` (`CONTROL_SETTINGS`
  entry, its setter in `ctl-settings-verbs.ts`, `ctl.test.ts` case) — the user decides what an agent
  may change. A verb says the flags it reads (`ControlVerb.flags`): the CLI refuses any other.

## sbx: agent tabs in a Docker sandbox

Opt-in per project (`sbx` in `tet.json`), for every agent but the shell. `src/main/sbx/` drives
the `sbx` CLI.

- **Never falls back to the host**: when sbx isn't ready, a sandboxed tab stays in `error`.
- **sbx alone is enough**: an agent missing on the host still starts in the sandbox
  (`AgentPlaces.sbxOnly`).
- The sandbox never sees the agent's own config directory, and of `~/.tet` only what the data model
  grants it. A worktree's sandbox is its own; under governance one rule, `~/.tet/projects/**`,
  allows TET's folders and its worktrees. TET's own mounts are the `sandboxes/…/<agent>` folder
  alone, but a worktree's repository `.git` (`worktreeMountSpecs`). The user's grants (Allowed
  paths, skills) and drops are theirs, not TET's.
- Generated setup targets where it runs, not the host's platform (`HookTarget`).
- An Environment row takes its value on this machine (`SbxLocalStore.environmentValues`), never TET's
  variables. An agent's home is none, its mounts being at the default one.

## npm scripts

- `npm run compile`, `npm run typecheck`, `npm run lint`, `npm run format` (Prettier;
  `format:check` in CI)
- `npm test` — compile, then node's test runner over `dist-test/`. `test/` mirrors `src/`: one
  file per area or per seam within one, a new test beside what it tests; `e2e/` runs the real
  thing, `helpers/` serves them all, `lint.test.ts` holds `eslint.config.mjs`'s rules to what they
  must let through and refuse. Nothing looks into the window. `e2e/app.test.ts` needs a display
  (`xvfb-run` on Linux); the other e2e files run only on their opt-in variable, said at their top
  (`install.test.ts` writes shortcuts and the PATH entry on Windows).
- `npm start` — typecheck, compile, launch (see "Do not restart the app yourself").
  `--simulate=…` fakes missing commands (`util/simulate.ts`), `--user-data-dir=<dir>` gives a run
  its own profile, `--hide-window` never shows the window.
- `npm run dist` — package this platform's archives into `release/`.
- `node scripts/demo/images.js [name …]` — the README's images (`docs/readme/`), taken of the demo in
  `scripts/demo/`: the real renderer on a made-up `TETApi` (`mock.ts`, `data.ts`), one scene per
  feature (`scenes.ts`). A change of `TETApi` is made in `mock.ts` too; after one that shows in an
  image, offer to retake it. Only made-up projects, people and addresses, never the user's.
- The Linux side is testable from Windows in WSL: clone onto the Linux filesystem, `npm install`
  there, drive the app through `tet-ctl`.

## Releasing

When asked for a release, run it:

0. Ask the user for the version number (AskUserQuestion) — never pick patch/minor/major yourself.
1. Write the release's section at the top of `CHANGELOG.md` — `## <version> (<date>)`, then a
   handful of bullets read off `git log <last tag>..HEAD`: a bold title of a few words, then one or
   two short sentences. **Written against the last release, not the commits**: a feature born and
   refined since the tag is one bullet saying it is there. Only what a user would notice, smaller
   repairs gathered in a closing **Fixes** bullet. Out: refactors, docs, fixes to unreleased work,
   agent version bumps, keyboard and menu details. A change from another developer's merged pull
   request (`gh pr list --state merged`, author not the repository's owner) ends its bullet with
   `Thanks @<login> (#<pr>).` Commit it on its own (`changelog for <version>`) — `npm version`
   refuses a dirty tree. A section is its GitHub Release's notes: a release edited by hand there is
   copied back into `CHANGELOG.md`.
2. `npm version <version>`, then `git push && git push --tags`.

The tag push runs `.github/workflows/build.yml`, which publishes the GitHub Release only when every
platform passed. TET ships as archives installed by `scripts/install.sh`/`install.ps1`: no installer,
no npm package. An update is put in place only after TET quits, never mid-session.
