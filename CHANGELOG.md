# Changelog

Newest release first. Each release's section is what its GitHub Release shows as notes: what
changed for the user, not the commit list.

## 0.36.0 (2027-01-02)

- **Hidden terminals no longer draw.** A terminal whose tab is not on screen is left out of rendering until you come back to it, so agents writing output in the background take less work to display. They run on as before.

## 0.35.9 (2027-01-01)

- **Background commands count as work.** A tab stays marked as working while a command its agent left running in the background still runs, and is marked and notified as finished only once that is done too.
- **Fixes.** A tab that cannot be opened or a saved command that cannot be run now says why in a notification, instead of nothing happening.

## 0.35.8 (2027-01-01)

- **Close keeps the session.** The close button in the bar of an agent's tab now only takes the tab out of its pane, in a split view or not: it stays in the Tabs section with its session running, and a click there shows it again. This replaces the button that moved a tab back to the first pane.
- **Delete with a trash icon.** Where closing an agent's tab deletes its session, in the Tabs section and its menu, the action is now called Delete, and its button there and in the Archive is a trash can. TET asks first only if the session is still active or open in a terminal; a shell's tab closes without asking.
- **Agents read a contact's files.** `tet-ctl contacts-read` now hands over the images, documents and attachments of the messages it reads, except videos and files over 20 MB. An agent sent a contact's message is told to look through the latest messages for context before it answers.
- **WhatsApp media fetched on demand.** TET no longer downloads recent media of a project's contacts by itself, only once it is shown in the contact's tab, sent to an agent or read by one. Media left unopened for long may have expired on WhatsApp by then.

## 0.35.7 (2027-01-01)

- **Remove from Split View.** In a split view, the button at the end of a tab's bar now moves the tab back to the first pane instead of closing it. In the first pane it still closes the tab.
- **Close and Delete.** Closing an agent's tab is now called what it does, in its bar and its menu, since it deletes the session too.
- **Fixes.** The icons of Codex, Antigravity and pi are as large as the shell's, and a section no longer lets the window's background through as it fades in.

## 0.35.6 (2026-12-31)

- **Mark contacts as unread.** A contact can be marked as unread or read from its menu, in its section and on its tab. One marked as unread while its tab is on screen stays so until you come back to it or its messages change.
- **Fewer WhatsApp messages kept.** TET now keeps the newest 100 messages of each WhatsApp chat instead of 5000. Older ones, with the media fetched for them, are deleted from TET for good once the chat's next message arrives; your phone is not touched.
- **Closing asks about active sessions.** Closing a tab whose session is still active now asks first, as it did for one open in a terminal, since closing deletes the session.

## 0.35.5 (2026-12-31)

- **Agent icons as outlines.** The icons of Claude Code, Codex, Antigravity and pi are redrawn as outlines in the same stroke as the shell's, so they look alike side by side.

## 0.35.4 (2026-12-31)

- **Actions in the tab's bar.** The bar above a tab now has what its menu offered: closing, reopening and deleting an issue, pull or merge request, merging a contact into another, and mounting a file or folder in a sandboxed terminal. The menu itself opens from the tab's row in the Tabs section only.
- **A close button on every tab.** Files have one in their bar too, and so does an issue, pull or merge request or contact that is still loading or no longer there.
- **Contacts outside the project.** Those under Other Contacts now open with a click, and any contact can be added to the project or removed from it in its tab's bar. Removing one keeps its tab open, and only a contact in the project can be sent to an agent.

## 0.35.3 (2026-12-30)

- **Delete merge requests.** A GitLab merge request can be deleted, from its menu or with `tet-ctl change-requests-delete`. GitHub does not support this for pull requests.
- **What your account may do.** In issues, pull and merge requests, what your account has no right to is switched off, and its tooltip says why. Comments of others can be edited and deleted where you have the right to.
- **One menu for row and tab.** An issue, pull or merge request or contact offers the same menu in its section and on its tab, with Close, Reopen and Copy Link new for issues and requests. Their tabs also have a close button in the bar.
- **Terminal actions rearranged.** Open in Terminal is now in a terminal's bar as well, beside Hand Over To, which has a new icon. Restart and Annotate are found only in the bar, no longer in the tab's menu.
- **Fixes.** What you type in a terminal appears with less delay.

## 0.35.2 (2026-12-30)

- **Monokai.** A new dark theme, for the window, the terminal and the editor. One Dark's window background is now lighter than its editor, as in the other dark themes.
- **Keep awake in the Navigation Bar.** Whether the computer stays awake while an agent works is now switched by a button above the settings gear, no longer in Settings.
- **Tabs named by their title.** The tab of an issue, pull or merge request shows its number and title, such as "#123 Login fails", and a tab opened by Send to Agent is named the same way. After a restart these tabs and those of contacts have their names at once.
- **Fixes.** A session's name can be longer than 50 characters, and reactions to WhatsApp messages are drawn in grey like the icons.

## 0.35.0 (2026-12-29)

- **Contacts in files of their own.** TET keeps contacts, messages and notes in small files under `~/.tet/contacts`, one per contact and one per month of messages, instead of one database, so a backup or sync takes only what changed. What you have is taken over at the first start, the old database kept beside it as `contacts.db.bak`. Do not go back to an older version afterwards: it starts without your contacts, and the WhatsApp messages it receives are missing here later.
- **One Dark.** A new dark theme, for the window, the terminal and the editor.

## 0.34.3 (2026-12-29)

- **Faster start.** The window and the tabs of your projects appear sooner: TET no longer starts every agent's CLI first to see whether it is installed. One that is installed but fails to run now says so in its tab.

## 0.34.2 (2026-12-29)

- **New tabs on top.** A new tab opens at the top of the Tabs section. After that only a drag moves it: showing it in another pane no longer changes its place.
- **Sessions named by what they are about.** A tab opened by Send to Agent is named after its issue, pull or merge request or contact, such as "Issue: #123 | Login fails", and one resolving conflicts is named so too. A handed over session keeps its name.
- **Lanes follow the window.** The lanes grow and shrink with the window as it is resized, while most of the width gained goes to the tabs.
- **Create Issue removed from contacts.** A contact's message no longer has a button for it, and `tet-ctl contacts-create-issue` is gone. Send the message to an agent and ask it for the issue instead.

## 0.34.1 (2026-12-28)

- **Suggestions from Antigravity.** Antigravity can now suggest commit messages and the text of a pull or merge request, as the other agents do.
- **Pull and merge request options per project.** A new pull or merge request starts with the checkboxes as the project's last one had them. Their defaults are gone from Settings.
- **Shell set apart.** In the New Tab menu the shell stands below the agents, behind a separator, and has a new icon.
- **Fixes.** Antigravity's sessions are listed even while one of its CLIs starts or quits.

## 0.34.0 (2026-12-28)

- **Antigravity as an agent.** Google's Antigravity CLI, `agy`, runs in tabs beside Claude Code, Codex and pi, with its sessions listed, renamed and archived in TET and its tabs marked as working, waiting or finished. It does not run in a Docker sandbox: where SBX is enabled for a project, it opens no new tabs.
- **Tab marks from the agents themselves.** Whether a tab is working, waiting or finished is now what its agent's CLI reports in the terminal. This needs a current version of Claude Code, Codex or pi: an older one that does not report it shows no marks.
- **Idle notification removed.** The setting that reminded you of a Claude Code tab without a new prompt for a while is gone.
- **Checks are kept.** Local Changes remembers which files you checked when you switch to another lane, repository or worktree.
- **Files that are not UTF-8 open read-only.** Saving one from the editor would have damaged it.
- **Fixes.** Discarding a rename or a deletion no longer overwrites a new file at the old path, a merge request on GitLab can be reopened, restarting or handing over a tab after `/clear` takes the current session, and an agent can no longer merge and delete a worktree through `tet-ctl` while another agent in it waits for your answer.

## 0.33.2 (2026-12-26)

- **Active project first.** At the start, TET reads the repository or worktree you last had open before all others, so its git state and tabs no longer wait for theirs.

## 0.33.1 (2026-12-26)

- **Conflicts for an agent.** When a merge, rebase, pull or stash stops on conflicts, its notice and the git lane offer to send them to an agent, which resolves them in a new tab and asks before finishing. Its prompt can be changed in Settings.
- **New tab from an empty pane.** A pane without tabs has a plus that starts one, as the Tabs section does.
- **Close in the terminal's bar.** A terminal's bar now has a button that closes its tab.
- **Ayu themes removed.** Where one was picked, TET uses Dark Modern or Light Modern instead.
- **Fixes.** The Projects section shows its progress bar until the state of every repository and worktree is read, and dialogs and buttons are cased alike throughout.

## 0.33.0 (2026-12-25)

- **Contacts in a database.** Contacts, their messages and notes are now kept in one SQLite file, so a contact's tab reads only the messages it shows.
- **Contacts start empty.** Those kept by 0.31.0 and 0.32.0 are not taken over: names, notes and projects have to be entered again, and mails are read anew. To get WhatsApp's recent chats back, unlink it in Settings and link it again.

## 0.32.0 (2026-12-25)

- **Tabs in a list.** A Tabs section below the projects replaces the tab strip: it lists every agent, shell and file tab of the active repository or worktree, with its status at the row's edge. A session stands in one frame with the open tabs of the issue, change request or contact it is linked to.
- **Lanes on both sides.** Projects and tabs stay on the left, while git, files, issues, change requests, contacts, commands and the archive open on the right, from the Navigation Bar now at the window's right edge. Issues and change requests are left out where the project's host has them switched off.
- **Notifications lane.** The bell at the foot of the Navigation Bar opens the notifications as a lane of their own, with a filter. The status bar is gone.
- **A bar for every terminal.** It names the tab and offers its common actions as buttons: open what the session is linked to, annotate, hand over, rename, clear, restart and archive. Drag it, or the tab's row, to split the view.
- **Annotate below the bar.** The Annotate buttons now hang from the terminal's bar at its right end instead of being moved by hand.

## 0.31.0 (2026-12-24)

- **Contacts.** A new lane lists the people who write to you, their WhatsApp chats and mails merged in one tab per contact. Link WhatsApp or sign in to a mail account in Settings, then add people to a project from Other Contacts, or create a contact by hand. Unread contacts and open notes are listed first.
- **Write to a contact.** Send WhatsApp messages and emails, with files, from the contact's tab, and react to a WhatsApp message. TET sends only what you write there, and never a read receipt.
- **Messages for agents.** Send a contact or a single message to an agent, and later messages into the same session. Where the project has an issue tracker, an agent can make an issue of a message.
- **Notes and done marks.** Post internal notes among a contact's messages, which are never sent, and mark messages and notes as done.
- **Contacts through `tet-ctl`.** Agents can list, read, create and edit contacts and add notes, but send nothing to them.
- **Simpler `tet-ctl`.** One `settings-set <key> <value>` replaces the `settings-set-…` verbs, and `help` lists the verbs by group, with the details of a group or verb on request. The verbs for worktrees now start with `worktrees-`, and `env-profiles` and `sbx-accounts` end in `-list`.
- **Fixes.** The fields beside an issue or change request stay in place while its thread scrolls, a session deleted while TET lists them no longer fails the list, and the status bar no longer shows whether the computer is kept awake; the setting stays in Settings.

## 0.30.3 (2026-12-06)

- **Interrupted Codex turns.** A turn ended with Escape or a declined approval ends in its tab the moment Codex says so, without a mark.
- **Fixes.** A question Codex asks without waiting for its answer marks the tab as waiting until you answer it, and a Claude Code tab ends its turn when Claude Code stops, although a monitor it started watches on.

## 0.30.2 (2026-12-06)

- **Interrupted Claude Code turns.** A turn ended with Escape, Ctrl+C or a declined permission ends in its tab the moment Claude Code says so, without a mark; one that another session or the system stopped counts as finished.
- **Fixes.** A Claude Code tab stays working while a monitor, workflow, teammate, cloud session or MCP task it started runs on, as it does for background agents and shells.

## 0.30.1 (2026-12-06)

- **Keep the computer awake.** While an agent works, and a minute after, TET keeps the computer from sleeping; the status bar shows whether it does. On by default, switched in Settings, whose Appearance tab is now General.
- **Accounts as rows.** Settings and Add Repository list each account as a row with its fields beside the list, and a new one signs in right there.
- **Copy from an issue.** A right click on selected text in an issue's or change request's tab copies it.
- **Fixes.** An agent in a sandbox can open a pull or merge request through `tet-ctl`, and the Settings dialog keeps its own size with wider gaps between labels and fields.

## 0.30.0 (2026-12-04)

- **Environment profiles.** The environment variables in Settings are kept in profiles, and a project and its worktrees run in the one picked from the project's menu, its name drawn in the profile's color. The variables you have become the profile Standard.
- **An agent's folder per profile.** A variable naming an agent's own folder, such as `CLAUDE_CONFIG_DIR` or `CODEX_HOME`, now also decides which sessions TET lists, so projects can run under different accounts.
- **Annotate files.** Comment on a selection in an editor tab, or on a change of a diff, then send all annotations to a running agent from the tab's bar.
- **The host's account in a sandbox.** SBX Settings can pass the account of the project's host to its sandboxes. An Environment row there takes only its own value now, never a variable of TET's, and a project with SBX enabled runs in no environment profile.
- **More for agents through `tet-ctl`.** Open a pull or merge request, archive and reopen tabs, manage environment profiles and pass an account to the sandboxes.
- **Find people by full name.** The pickers and filters for people match the full name beside the login.
- **Fixes.** Rows have one height in every list and a gap between hover and selection, Settings and SBX Settings group their fields, and Escape in Annotate reaches the agent instead of ending it. `tet-ctl` refuses an internal comment where the host has none, instead of posting it for everyone.

## 0.29.5 (2026-12-01)

- **Pull or merge requests from any branch.** The dialog opens one from any local branch, the checked-out one first, and pushes that branch beforehand without checking it out. The Pull Requests section has a button to open one too.
- **Ayu themes.** Ayu joins the dark and the light themes.
- **Copy Link.** An issue's or change request's tab, and the notice of a change request just opened, copy its link with a button.
- **Annotate marks.** An annotation is a delete or a comment; the looks good mark is gone.

## 0.29.4 (2026-11-29)

- **Annotate from the keyboard.** Shift+A starts annotating in an agent tab, Enter sends the annotations and Escape ends.

## 0.29.3 (2026-11-29)

- **Select words and lines in Annotate.** Double click selects a word and triple click a line of the terminal's text.
- **Fixes.** The Annotate island keeps its corner on the window's edge when it starts, its menus line up with it, and the Issues lane marks the row of the focused session's issue.

## 0.29.2 (2026-11-28)

- **Fixes.** Entering Annotate clears the agent's text selection. Send to Agent is disabled while the agent is waiting for an answer, and the delete mark uses an eraser icon.

## 0.29.1 (2026-11-27)

- **Annotate island.** The annotate controls sit in an island you can move, with a button per mark, and a selection stays on its text as the terminal scrolls.

## 0.29.0 (2026-11-27)

- **Annotate an agent's output.** Pick "Annotate" from an agent tab's menu, select text in the terminal and mark it as looks good, delete or a comment. "Send to Agent" types the numbered annotations into the agent's prompt.
- **Fixes.** Task checkboxes in Markdown text look like the app's own, and inline code in an issue's or change request's text is set apart like a name.

## 0.28.0 (2026-11-26)

- **Fixes.** The editor tab's bar spacing matches the bar of an issue's or change request's tab.

## 0.27.16 (2026-11-26)

- **Fixes.** No more separators on the tab strip and an issue's or change request's bar, whose state and number now stand as pills before the title; a change request's branches are bold, the thread's line runs through the avatars' middle, and a text box's format buttons fade out instead of running under the side column. On Windows, deleting a worktree or a project no longer fails now and then while TET is still reading what git ignores in it.

## 0.27.14 (2026-11-25)

- **Fixes.** Thinner separators on the tab strip and editor bar, tighter padding in dialog headers and tracked tabs, and a change request's commit and line counts stay on one line.

## 0.27.13 (2026-11-25)

- **Assignee and reviewer on a new change request.** The new change request dialog picks them from a list and remembers the picks.

## 0.27.12 (2026-11-25)

- **Fixes.** Startup reads a project's id without spawning git and reports the window as drawn sooner.

## 0.27.11 (2026-11-24)

- **Fixes.** The tab strip's edge fades out smoothly while it scrolls.

## 0.27.10 (2026-11-24)

- **Fade instead of ellipsis.** Text too long for its room and rows past a scroller's end fade out instead of being cut off or ending in an ellipsis; fields in dialogs stay unfaded.

## 0.27.9 (2026-11-24)

- **Title bar.** It shows the active project and branch next to the wordmark.
- **Fixes.** Lists and settings panes scroll with a gutter that keeps the row width, and the light theme's app background is lighter.

## 0.27.8 (2026-11-24)

- **Long lists and heavy output.** The commit graph and the issue list draw only the rows in view,
  so long histories and trackers stay responsive, and a terminal flooded with output no longer
  stalls the window.
- **Fixes.** File reads, provider searches and terminal restarts are more robust.

## 0.27.6 (2026-11-23)

- **Clickable notices.** A notice about a tab, an issue or a change request opens it on click.
- **Fixes.** Issue event text and dots line up, and the window shows once its page has drawn.

## 0.27.5 (2026-11-23)

- **Fixes.** Inline rename and edit fields in rows look as before again, with their row fill and fixed input styles.

## 0.27.4 (2026-11-23)

- **Fixes.** The issue filter's trigger shows a focus outline when reached by keyboard, and menu
  separators use the app border color.

## 0.27.3 (2026-11-22)

- **Background gradient.** The accent color fades in from the window's top left behind the title
  bar, navigation bar and status bar, as in IntelliJ. It is on by default and can be switched off
  under Appearance in the settings, or with `tet-ctl settings-set-background-gradient`.

## 0.27.2 (2026-11-22)

- **Fixes.** The model selection has its own entry at the top of the settings' prompts list, which
  no longer shows detail lines, change request facts have a smaller icon and the small font, and
  notices sit slightly higher above the status bar.

## 0.27.1 (2026-11-22)

- **Fixes.** Pull and merge request line counts are colored, the commit and environment dialogs are
  wider, tab separators use the app border color, and section rows keep equal space on both sides of
  the scrollbar.

## 0.27.0 (2026-11-22)

- **Pull and merge requests lane (work in progress).** A new lane lists the repository's pull or
  merge requests, read from its own remote, and opens one in a tab with its review threads, approval
  status, checks and blockers. The view is still being built and changes in the next releases.
- **Paged reading and search.** The Issues and Pull/Merge Requests lanes load further pages as you
  scroll and search their text.
- **Failed notification.** A Claude Code turn that an API error ended is marked as failed.
- **Fixes.** URLs in notices are links, the issue filter menus line up with their box, and tab labels
  fade as they scroll.

## 0.26.4 (2026-11-20)

- **Islands look.** Sections and panes are rounded islands on a common ground, and section titles are
  capitalized. Fields are drawn in the app border and the terminal shares the editor's background in
  every theme.
- **Themes.** The Modern themes are restyled to the Islands look and renamed after VS Code, the
  IntelliJ and Modern light themes have updated terminal colors, and the GameBoy theme is replaced.

## 0.26.3 (2026-11-20)

- **Change request options.** The change request dialog picks its target branch among the remote's
  and offers draft, squash and deleting the branch once merged.
- **Updates on Windows.** An update no longer fails with "resource busy" because a program still runs
  from TET's folder: the updater ends it first, and names what is left when it still cannot replace
  the folder.
- **Fixes.** The Windows install script unpacks the archive on every PowerShell version.

## 0.26.1 (2026-11-20)

- **Pull and merge requests.** The checked-out branch opens a pull or merge request from BRANCHES,
  into its base or else the default branch. TET pushes the branch first, and the text is typed or
  suggested by an installed agent. It can also approve the request, where the host lets its author,
  and set it to auto-merge; the two checkboxes' defaults are in the Settings' Git tab.
- **Renaming a branch renames its upstream.** A branch's rename can also rename it on the remote.
- **Fixes.** Issue errors name the issue and its project.

## 0.25.3 (2026-11-18)

- **Encrypted environment variables.** The values TET keeps are encrypted by the OS, those already
  stored at the next start. Untick Encrypt stored values in the Settings' Environment tab to keep
  them in the clear, for a file shared between machines.
- **Confidential issues.** A new issue can be made confidential where the tracker allows it.
- **Issue attachments.** A link to a file uploaded to an issue saves it with your account's access,
  so attachments of private repositories download too.
- **Restarting after a variable request.** Saving the variables an agent asked for no longer
  restarts its tab: the agent tells you when to.
- **Livelier issue rows.** Rows animate as the tracker adds and removes issues, and a newly added
  row scrolls into view.
- **Fixes.** Issue rows stay within their column with their marker aligned to the text, corner radii
  are consistent, and row sections keep their padding at the scroll edges.

## 0.25.2 (2026-11-15)

- **One session per issue.** An issue has one session and a session one issue: once linked, the
  issue's row, tab and bar offer Open Session, and the session's tab Open Issue. Linking a session
  to another issue moves it there.
- **Fixes.** The issue text box's quote button shows a text quote, set apart from the inline
  formats.

## 0.25.1 (2026-11-13)

- **Sessions linked to issues.** A tab's session can be linked to an issue, and the issue's tab
  lists the sessions linked to it.
- **Quieter project rows.** A project row's actions show only on hover, while its status marks stay
  visible.

## 0.25.0 (2026-11-13)

- **Multi-line commit messages.** The commit message box grows with its text, and the box keeps
  the height you gave it, as do the issue fields.
- **Mark as Unread.** An issue can be set back to unread from the issues list, and the open issue
  always shows its opening date.
- **Issue uploads from sandboxes.** Sandboxed tabs can upload issue files from their repository.

## 0.24.3 (2026-11-10)

- **tet-ctl issues.** Agents can list, read, create and change the project's issues through the
  control channel.
- **Project account in host tabs.** A host tab gets the token of its project's account as the host
  CLI's variables and as git's login for that host, so `gh`, `glab` and git work without asking
  for one. `tet-ctl provider-api` is gone: agents call the tracker with that token themselves.
- **Sandbox variables from TET.** An Environment row of the SBX settings with no value of its own
  takes TET's variable of that name; typing a value sets one for the sandboxes alone. Add from TET
  picks from the variables TET keeps.
- **Changes menu.** Discard Changes joins the changes menu.
- **Fixes.** Saving the layout collapses panes that hold only saved commands, and the value field of
  an environment variable is wider.

## 0.24.2 (2026-11-09)

- **New issue dialog.** The description is written in the same box as in an issue's tab, with Write
  and Preview showing the text as the tracker will render it. New Issue waits until the list has
  been read from the tracker.
- **Fixes.** The issue filter and side menus list the picked options without a heading, marking all
  issues read has its own icon, and a text box keeps its height when switching to Preview and back.

## 0.24.1 (2026-11-09)

- **tet-ctl provider-api.** Agents can call the rest of the tracker's API (GitHub or GitLab, GraphQL
  included) with the account TET holds, with paths taken with or without a leading slash.
- **Fixes.** The issue filter and side menus keep to a sensible width and list the picked options
  under a heading, and the unread mark of an issue sits beside its detail line.

## 0.24.0 (2026-11-08)

- **Issues.** A new ISSUES lane lists a project's GitHub or GitLab issues, read from the tracker
  with an account added in the new Accounts tab of Settings. The list refreshes on its own, and an
  issue the tracker changed since its tab last showed it is marked unread. A repository on the same
  host can be set as the source.
- **Issue tabs.** An issue opens in a tab that shows and edits its title, text, comments (internal
  notes where the tracker has them), state, every field the tracker lists and its time entries,
  with Write and Preview for the text as the tracker will render it. Issues can be created,
  renamed and deleted from the lane.
- **Open in Agent.** An issue's row and tab open a new tab of the agent you pick with the issue as
  its first prompt, which is a setting.
- **tet-ctl for issues.** Agents can open an issue, open it in an agent tab, list the unread ones
  and read or change the issues source.
- **Fixes.** A tab no longer keeps showing a waiting mark after Claude Code or Codex got its
  permission answered or ran the tool. Editor tabs come back with their source and diff state, the
  window rises on Windows when focus is held back, and requirements are checked while the window
  loads.

## 0.23.1 (2026-11-03)

- **Status bar tabs.** The tabs list opens a new tab from its plus and lists the newest first. Its
  button stays while no tab is open.
- **One look for popups.** Menus, the status bar's lists, the notification center and toasts share
  their colors, borders and row sizes. Lists and the new-tab menu slide out from behind the bar they
  belong to, and close the same way.
- **Fixes.** Opening the notification center ends the toasts it lists, and a notice arriving while
  it is open raises none.

## 0.23.0 (2026-11-02)

- **New tabs.** A tab opened from the plus lands behind the pane's last tab, right beside the plus.
- **Fixes.** A tab no longer starts a new process beside one that outlived its stop; a notice asks
  to try again in a moment. Quitting waits only for a running git action like a commit or a push,
  not for a read or a periodic fetch.

## 0.22.9 (2026-10-30)

- **Fixes.** A session's row in the notification center is the same height as in the status list.

## 0.22.8 (2026-10-28)

- **Open in Terminal.** The external terminal gets the tab's own environment variables. Closing a
  tab opened this way asks first, since it deletes the session while the terminal keeps running it.
- **Inline diff.** Shows only the changed line numbers instead of every line's.
- **Notification center.** The status bar calls them tabs instead of sessions, and its rows sit
  tighter.
- **Notices** get a subtle shadow.

## 0.22.7 (2026-10-26)

- **Shell restart.** Restarting a shell tab from its menu clears its output.

## 0.22.6 (2026-10-26)

- **Open in Terminal.** A session's tab menu opens it in the OS's own terminal (not for sandboxed tabs).
- **Archive in the status bar.** It shows the archive's tab count, and its list reopens an archived session; archived sessions show a reopen icon.

## 0.22.5 (2026-10-24)

- **Turn notices.** A finished or waiting session shows its agent's icon at the notice's right edge instead of a title.
- **Status bar.** The marks beside its entries are gone; the tabs and project rows keep theirs.

## 0.22.4 (2026-10-23)

- **Reopen by drag.** An archived tab drags onto a pane to reopen there.
- **Fixes.** Discarding a stash asks to confirm first; a spinning mark no longer flickers the
  scrollbar; the lane menus are trimmed.

## 0.22.3 (2026-10-23)

- **Status bar.** It shows the projects and branches with their marks, and lists the active
  repository's sessions to switch between them.
- **Window state.** The window's size and position are kept between starts, and a crashed child
  process is logged.
- **Archive by drag.** A tab dragged onto the ARCHIVE lane is archived, and the menu of a
  sandboxed tab mounts a file or folder.
- **Fixes.** Remote listing errors show beside the dialog buttons, the SBX file and folder
  pickers open in the project folder, and the model pickers list models by their ids.

## 0.22.2 (2026-10-22)

- **Notices removed by an X.** A notice is dismissed with its X button instead of a click on the
  whole box, and several notices now enter and leave one after another, more slowly.
- **Notice titles.** A title names the kind first and the agent in brackets after it.
- **Fixes.** The status bar's height lines up with the notices above it.

## 0.22.1 (2026-10-22)

- **Working sessions in the notification center.** Each working session is listed there and
  counted in the status bar, and a notice stays while its tab's mark stands.
- **Notices with a title.** `tet-ctl notify` takes a `--title`, and `--in-app` shows the notice
  in the window.
- **Fixes.** A slimmer status bar with the notices lifted above it, and the progress bar's blue
  for marks and modified files in the GitHub themes.

## 0.22.0 (2026-10-21)

- **Notification center.** Every notice and desktop notification is listed in the notification
  center, opened by the status bar's bell; a desktop notification's click shows its tab. Notices
  fade in and out.
- **Archive.** Archived sessions can be renamed in the archive lane, and the status bar shows the
  archive count.

## 0.21.0 (2026-10-20)

- **Tabs survive restarts.** Editor tabs and plain shells, with their output, come back after TET
  restarts, in the strip's order; tabs in the strip can be reordered by dragging.
- **Filters and reordering.** The projects and commands lists filter by name, and archived
  sessions can be reordered by dragging in the archive lane.
- **Fixes.** Denser rows in the archive lane, a faint blue active selection in the light Modern
  theme, context menus stay inside open dialogs, and the split view's sash highlights on hover.

## 0.20.3 (2026-10-19)

- **Fixes.** The git and archive lanes' rows are as dense as the Explorer's; the dark Dracula
  theme's inactive radio hover matches its palette; clicking a Windows notification brings TET's
  window forward while it runs.

## 0.20.2 (2026-10-19)

- **Fixes.** Archived sessions deleted outside TET are pruned and reopened safely; the clone
  dialog's destination starts at the last directory used.

## 0.20.1 (2026-10-19)

- **Status bar.** A status bar across the window's bottom shows the project, its branch and change
  count, and the archived count; settings move beside the lane toggles in the Navigation Bar.
- **Text field context menu.** Text fields and textareas get a Cut, Copy and Paste menu on right
  click.
- **Archive from the tab menu.** The tab menu gains an Archive entry; Close to the Right is gone.
- **Fixes.** Scrollbars shrink to 7px, except the editor tab's, which stays wider; dropdowns and
  checkboxes are drawn in the field colors across the themes; edit rows are ruled lines instead of
  boxes; a change-marking drop target shows as a lighter, tinted outline.

## 0.20.0 (2026-10-19)

- **Navigation Bar.** The lane toggles and settings move into a Navigation Bar at the window's left
  edge; only one lane shows at a time, in a fixed order, with no pinning.
- **Archive lane.** Closing a tab keeps its session archived instead of deleting it, to reopen or
  delete later; the CLOSED lane is now ARCHIVE.
- **Environment, not SBX Variables.** The SBX dialog's Variables tab is now Environment.
- **Fixes.** Count badges center at the tiny size; filter fields share a clear button; a row's
  label keeps its room before its extra text shrinks; Codex's icon is centered and the ARCHIVE
  rows' icons spaced; sandbox ports are read from the right repository when two tabs start
  together; unchanged transcripts are answered from a stat without opening them; SBX mounts,
  ports and MCP loads run concurrently.

## 0.19.2 (2026-10-17)

- **SBX variables only.** The SBX dialog no longer handles secrets; variables are kept in
  `tet.json` as plain environment variable names. sbx 0.48 is the minimum version.
- **Markdown preview alone.** The preview can be shown on its own as well as beside the editor.
- **Fixes.** The suggested commit message is read only from between its commit tags; the search
  field sits below the group dropdown; the SBX dialog is as wide as the other tabbed dialogs.

## 0.19.1 (2026-10-15)

- **Repositories listed at once.** The Add Repository dialog shows the account's last repository
  listing straight away while the current one loads.
- **Fixes.** The editor's selection is tinted over colored text.

## 0.19.0 (2026-10-14)

- **Sandboxes kept in line.** Every sandboxed tab's start brings its sandbox in line with
  `tet.json`, whether TET created it or found it, and says whether it creates, starts or attaches
  to it.
- **Fixes.** A tab whose process ended says how to restart it; the commit field's suggestion wand
  is hidden where no agent can answer; sandbox starts and Saves read sbx's listings in one round.

## 0.18.9 (2026-10-14)

- **MCP servers in sandboxes.** The SBX dialog has a tab for the MCP servers loaded into a
  project's sandboxes, by URL or by a name sbx has registered, with a browser sign-in where one is
  needed; `tet-ctl sbx-set-mcp` sets them too.
- **Skills.** The SBX dialog's Knowledge tab is now Skills, and `sbx-set-knowledge` is
  `sbx-set-skills`.
- **Fixes.** Saving the SBX settings starts no sandbox: each one takes them up when its next tab
  starts. The sandbox listing of newer sbx versions is read.

## 0.18.8 (2026-10-13)

- **Names set apart.** A branch, remote, tag, stash or file path in a menu entry or a question
  stands apart from the words around it, in the editor's font.
- **Fixes.** A sandbox's start shares the readiness check's sbx listing, so the sbx daemon starts
  once.

## 0.18.7 (2026-10-13)

- **Drag into terminals.** Rows of the lanes drag onto a terminal, which types what was dropped: a
  file's or folder's path, else what the row names — a branch, a commit's hash, a project, a saved
  command's line.
- **Smaller downloads.** The archives ship only the en-US Chromium locale.
- **Fixes.** New repositories start on `init.defaultBranch`, else `main`; commit suggesters run
  without tools and read the diff as data; the command dialog is as wide as the settings and SBX
  dialogs.

## 0.18.6 (2026-10-12)

- **Commit suggesters.** The agents that suggest a commit message are a list you can reorder and
  switch on or off; they are asked in order until one answers, and Cancel ends the chain.
- **Filterable dropdowns.** Long dropdowns have a filter field that stays above the scrolling
  options.
- **Fixes.** The commit graph is muted until its state lands, open menus close on a click over the
  titlebar, and the SBX token field uses the row's free room.

## 0.18.5 (2026-10-12)

- **`tet-ctl` for agents.** `tet-ctl help` groups worktrees and the repository under their own
  headings and describes typical flows (handing work to another agent, answering its question,
  working in parallel). `repository-state` is now `repository-get`, `projects-remove` takes
  `--project`, and `tabs-keys` sends `shift-tab`, `backspace` and `ctrl-c`.
- **Fixes.** Sandboxed agents reach their project's SBX settings and variables through `tet-ctl`.

## 0.18.4 (2026-10-11)

- **Saved commands by platform.** A saved command always runs through the platform's shell, and an
  optional `os` field limits it to one platform, replacing the `"shell": true` flag.
- **Safer updates.** An install keeps the old app until the new one is in place.
- **Removed repositories.** A notice tells when a project's repository is gone from disk.
- **Fixes.** Git refs sharing a name with a tag, file access and `tet.json` writes hold up in edge
  cases; pi, the SBX start and the `tet-ctl help` headings are improved.

## 0.18.3 (2026-10-08)

- **SBX setup script.** The SBX settings take a shell script, highlighted as one, that runs as root
  once per sandbox and again after each change; a failure is told at the start and retried next
  time.
- **Sandbox knowledge without plugins.** A sandbox's knowledge carries skills and instructions
  only; pi runs on Docker's current sandbox kit.
- **Editor replace.** The editor's find widget offers replace again.
- **Fixes.** The Claude, IntelliJ and Light Claude themes color a command's options; the GitHub
  and Dracula themes draw the active tab and the working and finished marks in their own colors.

## 0.18.2 (2026-10-06)

- **Start logged.** Each start writes TET's version, process id and path to `errors.log`, to
  trace an update that could not replace the install.

## 0.18.1 (2026-10-06)

- **Graph search.** GRAPH finds commits by message, author or path.
- **No commit over conflicts.** A commit is refused while conflicts stay unresolved, naming the
  files; a deleted conflicted file counts as resolved.
- **Fixes.** Rows in the branch tree, the graph's finds and the worktrees line up under their
  parent's label.

## 0.18.0 (2026-10-06)

- **Commit graph.** The branch tree's header button swaps BRANCHES for GRAPH: HEAD, its upstream and
  the default branch as lanes, read-only, with a commit's files and their diffs against its first
  parent.
- **Fixes.** The stash and Markdown preview icons changed.

## 0.17.3 (2026-10-05)

- **Image diff layouts.** An image diff shows before and after side by side or alone through the
  layout toggle, replacing overlay mode.
- **Fixes.** The Explorer's exclude list no longer hides `node_modules`, Codex no longer gets a
  console-color launcher, and the Files lane has a new icon.

## 0.17.2 (2026-10-05)

- **Tabs in session order.** Tabs are ordered by when their session was created, across all agents;
  tabs not yet listed come last.
- **Fixes.** Agent names are lowercase like the CLIs write them, the tab strip's actions are set off
  by a border, and dialogs are wider.

## 0.17.1 (2026-10-05)

- **Fixes.** Errors in async handlers and pasted drops are caught instead of lost, renaming a
  folder into itself is refused, and a failed update report no longer breaks the check.

## 0.17.0 (2026-10-04)

- **Bundled fonts.** TET ships Inter and JetBrains Mono, so the UI and terminals look the same on
  every platform, at a slightly smaller, tighter size.
- **Lanes in settings.** Pins and order of the side views are kept in settings and can be set
  from the window or with `tet-ctl`.
- **More settings through `tet-ctl`.** The git checkbox defaults and the Explorer's settings
  (now in `settings.json`, with a plain `exclude` list) are settable by verb.
- **Fixes.** Icons and marks drawn at Lucide's grid, dialog fields spaced alike, SBX governance
  banner aligned, Windows toast notifications repaired.

## 0.16.5 (2026-10-04)

- **Side views reorder by dragging.** The strip's toggles and the side columns can be dragged
  into a new order; a pinned column moves by its header.

## 0.16.4 (2026-10-03)

- **Tidier views.** Icons are drawn at one consistent size, and the Explorer, the changes list
  and the COMMANDS no longer show a placeholder when empty.

## 0.16.3 (2026-10-03)

- **Git settings.** A new Git tab in the settings decides how git's checkboxes start: new changes
  checked for commit, "Also push", and deleting a branch, tag or worktree on the remote too. Push
  starts unchecked when there is no remote.
- **Sandboxed tabs marked.** A tab running in a sandbox shows a shield badge over its icon.

## 0.16.2 (2026-10-03)

- **Faster updates.** An update is prepared while tet runs; quitting only puts it in place.
- **Simpler Add Repository.** The dialog has no separate create mode: adding a folder that does
  not exist yet creates and initializes it.
- **Fixes.** The folder picker opens at the field's path, or the last folder used; the Explorer's
  file walk and search no longer slow down the window.

## 0.16.1 (2026-10-02)

- **Merged branches marked.** The branch tree shows a branch already merged with a dimmed
  purple icon.
- **Fixes.** A file without changes opens in the plain editor instead of an empty diff; a side
  column sliding in no longer jumps before the slide ends.

## 0.16.0 (2026-10-02)

- **Diff view options.** A diff shows side by side or inline, and can collapse its unchanged
  regions; the Markdown preview steps aside while a diff is open.
- **Agents read and type into tabs.** `tet-ctl tabs-output` returns what a tab's terminal shows,
  a fullscreen TUI's screen included, and the new `tabs-text` types text into a tab as one paste.
- **Fixes.** pi runs fullscreen by default; overlong sbx error lines are cut to their end;
  side view icons are redrawn and centred.

## 0.15.2 (2026-10-02)

- **Diff preview from the changes list.** A single click on a changed file opens its diff as a
  preview tab; a double click keeps it open.

## 0.15.1 (2026-10-01)

- **Side views as columns.** The projects, git and files are each a side view of their own,
  shown one at a time from the strip's toggles; a view pinned from its header's menu stays open
  beside the others.
- **Git status letters.** The changes list marks each file with its git status letter (M, A, D,
  R, ?, C) instead of coloring its name.

## 0.15.0 (2026-10-01)

- **Changes as a tree with checkboxes.** The changes list shows its files in a folder tree; commit
  and discard act on the checked files.
- **Claude themes.** A dark and a light Claude theme join the theme list.
- **Centered title on macOS.** The app name stands in the middle of the title bar, as in a native
  macOS window.
- **Sandboxes set their own variables.** `tet-ctl sbx-get` and `sbx-set-variables` answer from a
  sandbox for its own project, and `sbx-set-variables` takes `NAME=value` to store a value.
- **Fixes.** Codex starts without a startup warning; a restarted tab no longer keeps the mouse
  reporting of its previous process; sbx knowledge rows hide agent icons while access is off.

## 0.14.4 (2026-09-30)

- **ODT diffs.** An `.odt` file shows its extracted text in the diff editor.
- **Fixes.** sbx's status and version are read even when it appends a notice to its output; a pi
  session appears with its first user message; terminals report focus loss only when the window
  loses focus.

## 0.14.3 (2026-09-30)

- **Pick who suggests commit messages.** The agent and model that suggest a commit message are
  chosen in the settings' Prompts tab, and can be set through `tet-ctl`.
- **Git init when adding a folder.** Adding a folder without git offers to initialize a
  repository in it.
- **Sandboxed agents reach each other.** An agent in a sandbox can list, drive and read every
  sandboxed tab of its project, the repository's and each worktree's.
- **Shell tabs can be cleared** from their menu.
- **Fixes.** A sandbox whose first start fails is removed again; renaming and handing over are
  offered only for agents with sessions; a sandbox no longer reaches files outside its agent
  folder through links; Shift+Enter behaves per agent; console output no longer doubles its
  trailing newline; disabled fields are dimmed; failures are written to `errors.log` in full.

## 0.14.2 (2026-09-29)

- **Agents merge their worktrees.** Through `tet-ctl worktree-agent-merge`, an agent merges a
  worktree's base into it, fast-forwards the base and deletes the worktree with its branch; on a
  conflict it is told which files to resolve, and where.
- **More settings for agents.** The file editor's keybindings and the OS notifications can be set
  through `tet-ctl`.
- **Fixes.** pi clears its waiting mark once a question is answered.

## 0.14.1 (2026-09-29)

- **Drop files into sandboxed tabs.** A path dropped into a sandboxed tab that the sandbox can't
  see is mounted into it for the rest of the session; a notice says so, or that governance
  refuses it.
- **The Explorer follows the disk.** It re-lists as soon as files change, not only on refresh.
- **Dialogs finish what they started.** While a Save or a git command runs, the dialog's fields
  and Cancel are locked, and a follow-up question is asked only once the run has ended.
- **Update progress.** While a newer version downloads, a notice shows how far it has come.
- **Fixes.** Updates are downloaded through the machine's proxy and certificate store; the sbx
  check at start gives up on a stuck Docker daemon instead of hanging; focus outlines in the file
  tree and the changes list are no longer cut off; sbx path rules ignore case only on Windows.

## 0.14.0 (2026-09-27)

- **Hand a session over to another agent.** An agent tab's menu offers "Hand over to …" for every
  other installed agent: a new tab of that agent reads the session so far and carries on, e.g.
  when the first one reached its usage limit. The first tab stays.
- **Agents give each other work.** Through `tet-ctl`, an agent can open another agent's tab with
  a first prompt (`tabs-create --prompt`), hand a tab's session over (`tabs-handoff`), and press
  keys in another tab to answer its questions (`tabs-keys`, replacing `tabs-send`).

## 0.13.0 (2026-09-27)

> **Breaking changes.** opencode is no longer supported, and tet's own folder `~/.tet` has a new
> layout. Read the first two points before updating.

- **opencode removed.** opencode behaves fundamentally differently from the other agents, which
  makes it impossible to integrate without a lot of workarounds. With opencode 2 already on its
  way, I decided to drop its support. As nobody but me uses tet anyway, this shouldn't be a
  problem.
- **New layout of `~/.tet`.** Everything tet keeps of a project now lies in
  `~/.tet/projects/<id>`, the id stored as `tet.id` in the repository's git config, and a host
  tab's agent setup once per agent in `~/.tet/config`. What that means for an update:
  - Worktrees tet made before, under `~/.tet/worktrees`, are no longer its own: they show greyed,
    don't open, and can't be renamed or deleted from tet. Your files and branches stay.
  - Sandboxed tabs start in new sandboxes. Sessions run in the old ones are no longer listed, and
    the old sandboxes stay in sbx until removed (`sbx ls`, `sbx rm`).
  - `~/.tet/agent-data` is no longer used.

  To move your old worktrees over, start tet 0.13.0, open a shell or agent tab in the project and
  give an agent this prompt:

  ```
  tet changed its data folder. For every worktree of this repository under ~/.tet/worktrees
  (git worktree list): read the project id with `git config tet.id` in the repository, pick a
  new key of 8 random hex digits, and move it with `git worktree move <old path>
  ~/.tet/projects/<id>/worktrees/<key>`. Stop and ask me if one is locked or git refuses. Once
  none is left, delete ~/.tet/worktrees and ~/.tet/agent-data, then tell me to restart tet.
  ```
- **Worktrees go with their project.** Renaming a worktree renames its branch and keeps its
  folder and terminals running. Removing a project deletes the worktrees tet made, with their
  branches, after asking.
- **A broken `tet.json` is never overwritten.** A project whose `tet.json` can't be read isn't
  opened until it is fixed; one broken while open keeps its last readable version, said in a
  notice.
- **Dialogs finish what they run.** A dialog stays up until its save or git command is done.
  Cancel stops what waits on something else: a suggested commit message, the repository listing
  and the sandbox setup and sign-in.
- **Fixes.** Deleting a worktree removes its agents' sessions. Worktrees of one project share
  one periodic fetch, and sandbox saves of one project no longer run over each other.

## 0.12.1 (2026-09-26)

- **Dialogs keep the keyboard.** Tab no longer leaves an open dialog for the terminal or editor
  behind it, and closing a dialog hands the focus back to where it was. Notices show above a dialog
  instead of under its dim.
- **Fixes.** Emoji and symbols such as ⏺ take the width the agents give them, so the cursor no
  longer drifts off the text. Paths dropped or pasted into a shell tab arrive as they are, even with
  `$`, backticks or quotes in them. Suggesting a commit message shows the dialog's progress bar.

## 0.12.0 (2026-09-26)

- **Worktrees belong to their repository.** A worktree takes its main worktree's `tet.json` and
  sandbox settings. Opening a worktree's folder opens its repository too, and closing the
  repository closes its worktrees; a worktree's row deletes it instead of closing it.
- **Docker sign-in with access tokens.** The sandbox settings keep Docker access tokens and sign
  in with one at a click, beside the sign-in through the browser.
- **Restart picks up where you left.** tet reopens the last project and each pane's active tab.
- **Codex and pi run fullscreen.** Resizing their tab redraws in place instead of reprinting the
  transcript, and the right mouse button goes to the agent, which scrolls, selects and copies
  itself.
- **Sturdier updates.** An update installs beside the running version, and a download that was
  cut short continues where it stopped. Starting tet while an update is being put in place waits
  for it.
- **Fixes.** Claude Code tabs stay working while background agents run. Saving sandbox settings
  checks every row before changing anything, and stops when sbx can't answer. The sandbox dialog
  keeps its height across tabs. The Light Gameboy theme's progress bar takes the theme's accent.

## 0.11.6 (2026-09-25)

- **Git asks for logins.** When a fetch, pull, push or clone needs a username and password, tet
  asks for them and hands them to git, which keeps them in its credential helper. Where there is
  none, tet keeps them encrypted itself.
- **Fixes.** On Linux and macOS, quitting through a signal, such as logging out, ends the
  sessions and installs a pending update again. Claude Code's turn ends when it stops, even with
  background tasks still running. Changing a path's access now applies to a sandbox that was
  stopped. Sandboxes are created without sbx's own skills store, which covered the skills folder.
  Deleting a Codex or opencode session that is already gone no longer fails. A dialog shows its
  errors under the field or beside the buttons they concern.

## 0.11.4 (2026-09-23)

- **Agents can configure the sandbox.** `tet-ctl sbx-get` and the `sbx-set-*` verbs read and
  change a project's sandbox configuration: sandboxing itself, ports, paths, hosts, secrets,
  variables, knowledge and the skills folder.
- **Saving keeps what can be applied.** A row the policy forbids or this machine lacks is left
  out, and the rest is saved. A sandboxed tab skips such rows as it starts and says in a notice
  which ones were skipped.
- **Fixes.** Changing a path from read-only to read-write, or back, now applies to the sandbox.
  When sbx refuses something, its reason is shown. Saving removes a sandbox left behind by a
  project that was closed and opened again.

## 0.11.3 (2026-09-23)

- **Sandbox knowledge stays on this machine.** Which skills, plugins and instructions a sandbox
  brings along is no longer written to `tet.json`, since it names this machine's folders. The
  Knowledge tab lists each installed agent with what it brings, and skills can come from a folder
  of your choosing instead. What was set before does not carry over: turn it on again in the
  sandbox configuration.
- **Fixes.** Restarting a saved command clears its old output. An update waits for an install
  still in use instead of giving up, and quitting no longer hangs when Electron stalls. GameBoy's
  active tab loses its underline.

## 0.11.2 (2026-09-22)

- **Shared skills reach every sandbox.** `~/.agents/skills` is brought into the Codex, opencode
  and pi sandboxes even where the agent is not installed on this machine, so the knowledge tab
  works with sbx alone. An agent's own skills, plugins and instructions come along only while it
  is installed here.
- **Fixes.** Under an organization's governance, saving the sandbox configuration removes the
  hosts' rules along with the hosts.

## 0.11.1 (2026-09-22)

- **Variables for sandboxed agents.** The sandbox configuration takes environment variables beside
  the secrets. Their names travel with the project in `tet.json`; their values stay encrypted on
  this machine and are set in every sandboxed tab.
- **Saving asked-for environment variables restarts the tab.** The agent that asked picks the
  values up right away, without a second question.
- **Fixes.** A renamed secret or variable keeps its value; variable names are compared
  case-insensitively on Windows.

## 0.11.0 (2026-09-22)

- **Environment variables for agents.** An agent that needs a token or password asks TET for it,
  and it is typed only into TET's dialog, never the chat. TET keeps it encrypted and sets it in
  every tab it starts; the settings list, edit and remove them.
- **GameBoy theme.** GameBoy joins the light themes, in the window, the terminals and the editor.
- **Switching between light and dark offers a restart.** Picking a theme of the other kind asks
  to restart TET right away instead of waiting for the next start.
- **Fixes.** Pane borders stay one pixel wide at fractional display scales; the requirements list
  names the commands it looks for.

## 0.10.1 (2026-09-21)

- **Dialogs say what they are doing.** Work started from a dialog's button is shown by the
  progress bar in the dialog's own header instead of a spinner inside the button.
- **Fixes.** Every dialog is the same width; saving the sandbox configuration no longer reports
  itself, the closed dialog is the answer.

## 0.10.0 (2026-09-20)

- Search for repository was added. It now finds matches inside files. Results are
  grouped per file.
- **Markdown preview.** A `.md` file opens rendered beside the editor.
- **The editor tab toggles between the diff and the plain file.** A changed file's tab switches
  between monaco's inline diff and the file as it stands.
- **Fixes.** Writing to a terminal whose process has already exited no longer reports an error;
  settings save only what actually changed; a Markdown preview's image follows redirects only
  while they stay on https; and the git pane opens fewer git and sbx processes on refresh.

## 0.9.2 (2026-09-19)

- **Dracula theme.** Dracula joins the dark themes, in the window, the terminals and the editor.
- **Checkboxes and radio buttons in the theme's colors.** They are drawn like VS Code's instead
  of the system's, and the color scheme is picked with VS Code's radio buttons.
- **The commit dialog no longer keeps a message history.** The list of recent and pinned commit
  messages under the message field is gone.

## 0.9.1 (2026-09-18)

- **Worktrees say when git is too old.** Creating and renaming a worktree needs git 2.48 or
  newer; with an older git, both menu entries say so instead of failing halfway.
- **Sandboxed agents open only files of their repository.** A file an agent in the sandbox asks
  the editor to open is refused when it is missing or leads, through a link, outside the
  repository.

## 0.9.0 (2026-09-18)

- **Worktrees.** A worktree is added from the branch tree at the default branch, together with
  its own branch, and opens as a project of its own, indented under its repository in the
  sidebar. It is renamed and deleted together with its branch and remembers the branch it came
  from, shown in its project row.
- **Secrets for sandboxed agents.** The sandbox settings take secrets — a name, the hosts it is
  for and its value — which sbx's proxy injects into requests to those hosts, so the agent never
  sees the value. Values are kept encrypted on this machine, never in `tet.json`, shown masked
  once stored, and a rebuilt sandbox gets them back.
- **The sandbox settings say what the policy refuses.** Paths and secret hosts that sbx's policy
  (or your organization's) would not allow are marked in red, on the row and on its tab; tabs that
  can't be used are disabled with the reason instead of hidden.
- **Colored saved commands.** A saved command can be given a color from the terminal's bright
  palette.

## 0.8.11 (2026-09-17)

- **Sandbox ports are actually published.** Ports from the sandbox settings are compared against
  what the sandbox itself has published, so one that sbx refused earlier, or that was configured
  before the sandbox existed, is tried again at the next Save — and a newly created sandbox gets
  its ports right away.
- **Windows runs the program that comes first on PATH.** A command is resolved the way cmd.exe
  resolves it, folder by folder, so a `.cmd` shim placed in front of a program wins over an `.exe`
  further down PATH.
- **`tet-ctl help` reads better.** Its verbs are grouped by the question they answer, and a tab
  running in a sandbox is listed only what it may actually run there.

## 0.8.10 (2026-09-17)

- **Batch files run again on Windows.** Saved commands that start a `.cmd` file reading its own
  arguments, such as Maven's `mvn`, no longer fail with exit code 255.

## 0.8.9 (2026-09-17)

- **Several editor tabs.** Files open in a preview tab that the next file replaces; an edit,
  "Keep Open" or a double-click in the Explorer keeps it, and the next file gets a tab of
  its own.
- **The git pane works like GitHub Desktop.** Fetch and pull move local branches that are only
  behind their upstream, pull no longer refuses a diverged branch, push goes to the branch's own
  upstream, and deleting the checked-out branch switches to the default branch first. Remote
  branches can be deleted from their row, rebasing commits already pushed asks first, and stash
  actions hit the right stash even after one was made in a terminal.
- **Agents know about `tet-ctl`.** Every agent learns of `tet-ctl` through its system prompt, and
  `tabs-output` reads what any tab of the same project printed, agent or shell.
- **Sandboxes stay in their project.** `tet-ctl` from a sandboxed tab sees only its own project
  and cannot open tabs that would run on the host.
- **Clearer SBX settings.** The dialog names the organization governing the SBX policy, marks
  allowed paths the policy would refuse, and reports a failing sbx daemon instead of asking you to
  sign in.
- **Fixes.** AltGr combinations no longer trigger tab shortcuts, saving Settings no longer
  overwrites a setting `tet-ctl` changed meanwhile, a tab opened while its agent was missing starts
  once the agent is installed, and clones with a provider account work where the temp folder is
  `noexec`.

## 0.8.8 (2026-09-16)

- **Sandboxed tabs open faster.** The checks a sandboxed tab makes before it starts now run at
  the same time instead of one after another, and the sandbox is woken while they run, so an
  agent tab in a project with `sbx` reaches its prompt noticeably sooner.
- **Hooks survive a rebuilt sandbox.** After a sandbox was rebuilt, or removed outside tet with
  `sbx rm`, `prune` or `reset`, the next agent started in it ran without tet's hooks, so its tab
  showed no turn marks. The sandbox is set up again from scratch.

## 0.8.7 (2026-09-16)

- **Sandboxed projects start quicker.** A sandbox's bind mounts are applied several at a time
  instead of one after another, so opening a project with `sbx` takes noticeably less time.

## 0.8.6 (2026-09-16)

- **`tet.json` edits keep your formatting.** Adding folders, excludes, commands or sandbox
  settings changes only the affected keys; comments, trailing commas and layout stay as written.
- **Arguments reach Windows shims literally.** Agents and commands started through a `.cmd` shim
  receive arguments containing `&`, `>`, `%` or quotes unchanged, and stopping one ends the
  program behind the shim as well.
- **Safer file writes.** Settings, generated agent configuration and shell transcripts are written
  atomically, so a crash or a concurrent reader never sees a half-written file.

## 0.8.5 (2026-09-15)

- **Trees laid out as in VS Code.** The Explorer and the git pane's branch tree share VS Code's
  row geometry: chevrons, file labels, file marks and section headers line up and are sized alike.
- **Buttons with the theme's border.** Buttons draw the border each VS Code theme defines, and
  the tab strip's action separators use the panel border.
- **Quieter icons.** Icons in the side pane are dimmed a little further.

## 0.8.4 (2026-09-15)

- **IntelliJ themes.** Dark IntelliJ and Light IntelliJ join the list, with IntelliJ's syntax
  colors in the editor.
- **Light Modern as in VS Code.** The light theme is back to VS Code's blue accent and terminal
  colors.
- **Theme changes reach running projects.** Agents of projects already open pick up a newly
  chosen theme for the tabs they start next.
- **`tet-ctl` fixes.** `editor-state` returns the editor's current text, and `tabs-start`,
  `tabs-restart` and `tabs-wait --status` report an error instead of silently doing nothing.

## 0.8.3 (2026-09-15)

- **Explorer file icons as in VS Code.** Files show the icons of VS Code's Seti theme, picked by
  the same file names and extensions VS Code uses.

## 0.8.2 (2026-09-15)

- **Light and dark themes are chosen apart.** Settings picks a color scheme and one theme for
  each kind; switching to a theme of the kind already on screen applies at once, without a
  restart.
- **New themes.** Dark GitHub and Light GitHub join the list, and Dark Slate gets its own syntax
  colors.
- **Colored file marks in the Explorer**, after the Seti icon colors VS Code uses.
- **The editor follows the disk.** A file open in the editor tab reloads when something else
  writes it, and no longer shows a stale version after a pull or reset.
- **The Explorer re-lists itself** when a file or folder appears or goes, ignored ones included.
- **More for agents in `tet-ctl`.** New verbs drive and inspect tabs, the editor, the Explorer
  and notices.
- **No more lost work.** Discarding or committing a path with `[`, `*` or `?` in its name no
  longer touches other files, renaming a compacted Explorer folder puts it in the right place,
  and editing saved commands while switching projects no longer overwrites another project's list.
- **Fixes.** Commit messages can be suggested before the first commit, renames that only change
  case work, AZERTY keyboards reach the tab shortcuts, and sandboxed pi and opencode sessions list
  and rename correctly.

## 0.8.1 (2026-09-14)

- **Notices stay long enough to read.** Info, warning and error notices stand for 10, 12 and 15
  seconds, and wait while the pointer is on them or the window is out of focus.
- **Settings and the add-repository dialog get a close button** in their tab strip.
- **Calmer side pane.** Switching between the git and files views fades in, and the Explorer no
  longer flashes its progress bar for a listing that finishes at once.
- **Long dropdowns scroll** instead of opening over their own field.

## 0.8.0 (2026-09-14)

- **TET keeps its data in `~/.tet`.** Settings, the project list, provider accounts and logs now
  live in one folder on every platform. Nothing is carried over from the old location: add your
  projects and sign in to your providers again after updating.
- **Sandboxed tabs never run on this machine.** When sbx is not ready, a sandboxing project's tab
  stops with an error instead of starting the agent outside the sandbox.
- **The SBX dialog says what the policy is missing.** Instead of a plain wall, it lists the rules a
  sandboxed tab needs that the network policy does not allow yet.
- **Faster terminal drawing.** Terminals render through WebGL, falling back to the previous
  renderer where that is not available.

## 0.7.1 (2026-09-14)

- **Files get their own side pane.** The Explorer has its own toggle beside the git one instead
  of sharing the git pane; the toggle of the view that is open is marked blue.
- **New tabs find their own session.** Agent tabs started at the same time no longer risk picking
  up each other's session, and a tab closed right after its first prompt takes its session with it.
- **A dead connection no longer hangs a fetch.** Git gives up on a connection that stays silent
  for about a minute, and the background fetch is stopped when it takes too long.
- **Sandboxes on Windows find TET's files** even when a folder's letter case on disk differs from
  the path TET asked for.
- **Updates are more robust.** A failed update puts the old version back even while a virus
  scanner holds its files, and leftovers of an earlier update no longer get in the way of the next.
- **The editor's save button** sits at the start of its bar, like the tab strip's actions.

## 0.7.0 (2026-09-14)

- **Installed by a script, no npm needed.** On macOS and Linux run
  `curl -fsSL https://raw.githubusercontent.com/samil-kale/tet/development/scripts/install.sh | sh`,
  on Windows `irm https://raw.githubusercontent.com/samil-kale/tet/development/scripts/install.ps1 | iex`.
- **Files open in an editor tab.** Double-click a changed file or ctrl-click a path in a terminal,
  and it opens in the project's editor tab; the next file reuses it.
- **Split by dragging.** The layout picker is gone: drag a tab onto the right side or the lower left of
  the terminals to split them.
- **The branch tree remembers what you folded.** Only local branches are open at first.

## 0.6.0 (2026-09-13)

- **A turn cut short counts as ended.** A Claude Code turn interrupted with Escape no longer
  leaves its tab spinning.
- **Startup notices are no longer lost.** A message from the first seconds of a start now waits
  until the window can show it.

## 0.5.1 (2026-09-13)

- **Installer no longer blocked by Sophos.** Opened from a browser, the Windows installer was
  stopped as "Lockdown" by Sophos' exploit protection. It no longer checks for a running TET,
  so close TET yourself before installing over it.
- **Editing basics in the editor.** Toggle comments, matching brackets are highlighted, and
  brackets and quotes close as you type.

## 0.5.0 (2026-09-12)

- The diff and the editor are one widget now: the file stands there whole, with the changes
  marked in place and its right-hand side editable, so reading a change and making one no longer
  mean two different views. Whitespace-only changes are never counted, the strip beside the
  scrollbar shows where the changes sit and scrolls there on a click, and HEAD's side is read the
  way git would check it out, so it reads like the file rather than like its stored bytes. An
  image still shows both versions side by side or over each other; a deleted, binary or very
  large file opens read-only. The old whitespace toggle and the folded gaps are gone with the
  view they belonged to.
- An open diff keeps its base in step: committing or checking out under it no longer leaves the
  file marked as changed against what HEAD held before.
- The changes list commits what is selected in it, from its context menu — the whole message
  prompt as before, only for the files you picked. Discarding works on the selection too;
  stashing stays all-or-nothing.
- No toast for the tab you are looking at, and the marks follow the same rule: a turn that ends
  in a visible tab of the project in front of you, in a focused window with no dialog over it,
  leaves neither a toast nor a speech bubble. Ends it behind a dialog, in another window or with
  tet minimized, and both stand until you are back.
- A click on a toast brings tet forward and puts the tab it is about in front, whether the toast
  is still on screen or already in the notification center. While tet is not in front, the
  taskbar entry (dock icon on macOS) asks for a look until it is.
- A toast the system refuses to show is no longer silent: the reason goes to `errors.log` in
  TET's data folder, which is where a notification switched off in the OS shows up.
- Closing a tab whose agent session is already gone works instead of failing and putting the tab
  back.

## 0.4.0 (2026-09-10)

- Agent tabs can run inside a Docker sandbox (sbx), opt-in per project from the project row's
  "SBX Settings": Claude Code, Codex, opencode and pi each start in a container that sees the
  repository and nothing else, with the ports, the allowed folders and single files, and the
  skills, plugins and instructions to mount picked in the dialog and stored in the project's
  own `tet.json`. Past sessions of a sandboxed agent are listed, resumed, renamed and deleted
  like any other, `tet-ctl` works from inside, and a project whose agent isn't installed on the
  machine at all can still be worked in through the sandbox. Where sbx isn't ready the tab
  falls back to a plain local run instead of failing, and an organization-managed policy is
  said out loud in the dialog rather than silently ignored.
- Both ends of a turn now travel over tet's control channel instead of files on disk: the
  working, waiting and finished marks are quicker and no longer overtake each other, a question
  asked asynchronously keeps standing until it is really answered, opencode takes its question
  mark back when a permission is answered, and a question that outlives its turn no longer
  leaves a bubble beside it.
- Desktop notifications go through Electron's own notifier.
- The idle reminder registers its hook only when the switch is on, so nothing is run per idle
  prompt while it is off.
- Cloning and the provider accounts ask GitHub and GitLab through Chromium's network stack,
  which is what makes them work behind a system proxy.
- Every agent draws in tet's theme; the per-agent theme switches in Settings are gone.
- The project row's changes icon toggles the git pane when its project is already selected.
- Right-clicking a project opens its menu without selecting it.
- The saved commands' wand is gone, and with it its prompt in Settings.
- opencode sessions are listed from the plugin's own records, so opening the list no longer
  boots an `opencode` process.
- Codex takes Ctrl+C again: an empty composer quits it, a full one is cleared.
- A window whose renderer dies is loaded again instead of staying blank.
- Startup spreads its requirement checks out, so the first frame comes up sooner.

## 0.3.10 (2026-09-06)

- pi (pi.dev) joins Claude Code, opencode and Codex as a fourth agent: a terminal tab of its
  own, past sessions listed, resumed, renamed and deleted from the tab's menu, the working /
  waiting / finished marks on tab and project row, desktop notifications, and tet's theme
  applied for the run when the Appearance tab says so.
- The two questions tet asks an agent in the background (the commit message's, the saved
  commands wand's) are editable in a new Settings → Prompts tab, and through
  `tet-ctl settings-set-prompt`. A question left untouched keeps following tet's own text as it
  improves.

## 0.3.9 (2026-09-06)

- A new "Dark Slate" theme, a blue-grey take on the dark palette, in Settings → Appearance.
- Split view: switching between presets keeps the dividers where they are, only adding or
  removing a sash. The snap preview shown while dragging a tab now lands exactly where the
  dropped pane will.
- The diff dialog's editor no longer draws a shadow along a scrolled edge.

## 0.3.8 (2026-09-05)

- A project row shows a dot next to its name while the repository has uncommitted changes.
- Closing several tabs at once could leave one of their sessions behind, back as a tab on the
  next start. It no longer does.
- A progress notice dismissed early no longer clears the one shown after it.
- Menus, dialogs and notices take their shadow from the theme instead of a fixed black.
- The "Still waiting" notification switch says that it applies to Claude Code only.
- `tet-ctl` reaches the app over a loopback TCP port instead of a named pipe or socket file.
- The event loop log in `userData` is kept across sessions and rotated once it grows past a
  size limit.

## 0.3.7 (2026-09-05)

- Linux installers are back: the release build's test that kept 0.3.6's AppImage and `.deb`
  from being published no longer depends on what the build machine's shell prints at startup.
  Otherwise the same as 0.3.6.
- Release notes come from this changelog.
