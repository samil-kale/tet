<p align="center">
  <img src="src/renderer/assets/icon.png" alt="TET" width="128" />
</p>

<p align="center"><em>"Welcome home, Jack."</em></p>

<h1 align="center">TET</h1>

<p align="center">
  <strong>An agent IDE.</strong>
</p>

<p align="center">
  <a href="https://github.com/samil-kale/tet/releases/latest"><img src="https://img.shields.io/github/v/release/samil-kale/tet?style=flat-square&color=blue" alt="Release"></a>
  <a href="https://github.com/samil-kale/tet/actions/workflows/build.yml"><img src="https://img.shields.io/github/actions/workflow/status/samil-kale/tet/build.yml?style=flat-square&label=build" alt="Build"></a>
  <img src="https://img.shields.io/badge/license-MIT-green?style=flat-square" alt="License">
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows-lightgrey?style=flat-square" alt="Platform">
</p>

<p align="center">
  <a href="#install"><strong>Install</strong></a> &bull;
  <a href="#features"><strong>Features</strong></a> &bull;
  <a href="#build-from-source"><strong>Build from source</strong></a>
</p>

---

<p align="center">
  <img src="docs/readme/overview.webp" alt="TET; an agent fixing a bug, with the projects, tabs, branches and changes around it" width="960" />
</p>

## Features

<table>
<tr>
<td width="50%" valign="middle">

### Agents side by side

**Claude Code**, **Codex**, **Antigravity** and **pi** run as the real CLIs in terminal tabs, next to your shells.
Drag a tab to split the view into up to four panes, and drop files and images straight into a
session. So you can burn through tokens even faster.

</td>
<td width="50%">
  <img src="docs/readme/split.webp" alt="Four panes with Claude Code, Codex, pi and a dev server working next to each other" width="100%" />
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Know who needs you

TET shows when a turn is working, waiting for an answer or finished out of sight: on the tab, on
its project and as a desktop notification. Because let's be real: you're watching YouTube.

</td>
<td width="50%">
  <img src="docs/readme/attention.webp" alt="The notifications lane listing a session that waits for an answer and two that finished" width="100%" />
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Worktrees for parallel work

Yes, yes... of course it supports worktrees. Why wouldn't it? Each gets its own row, git lane and
tabs, grouped under its repository. A worktree and its branch are one: created, renamed and
deleted together, then merged back into the branch it started from.

</td>
<td width="50%">
  <img src="docs/readme/worktrees.webp" alt="Two worktrees grouped under their repository, an agent working in one of them" width="100%" />
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### The diff, one click away

A changed file opens in an editor tab as an inline diff you can edit, or side by side.

</td>
<td width="50%">
  <img src="docs/readme/diff.webp" alt="A changed file as an inline diff in an editor tab" width="100%" />
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Commit what you checked

Check the files, let an agent suggest the message, commit and push. No staging area to think
about.

</td>
<td width="50%">
  <img src="docs/readme/commit.webp" alt="The commit dialog filling in a suggested message" width="100%" />
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Git without the detours

Branches, tags, stashes, merge, rebase, fetch, pull, push and discard, each a click or two away,
and a commit graph you can search by message, author or path. Anything beyond that is a job for
your agent.

</td>
<td width="50%">
  <img src="docs/readme/graph.webp" alt="The commit graph of a repository beside an agent's tab" width="100%" />
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Issues, straight to an agent

Read, write and comment on the issues of GitHub or GitLab in a tab. *Send to Agent* starts a
session with the issue as its first prompt, and the two stay linked.

</td>
<td width="50%">
  <img src="docs/readme/issues.webp" alt="An issue in a tab, linked to the agent session that works on it" width="100%" />
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Pull and merge requests

Open one from a branch, follow its checks and comments, approve and merge it. TET tells you when
the checks fail, and your agent can take it from there.

</td>
<td width="50%">
  <img src="docs/readme/pulls.webp" alt="A pull request ready to merge, with its checks, comments and approvals" width="100%" />
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Contacts

The people who write to you, their WhatsApp chats and mails merged in one tab each. Answer there,
hand a message to an agent, or have the agent make an issue of it.

</td>
<td width="50%">
  <img src="docs/readme/contacts.webp" alt="A customer's WhatsApp chat with a screenshot of a wrong total" width="100%" />
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Files and search

An Explorer and a search across the project, an editor for the quick fix, and a Markdown preview
beside the source.

</td>
<td width="50%">
  <img src="docs/readme/files.webp" alt="A Markdown preview beside the Explorer" width="100%" />
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Commands that travel along

Save the commands you keep typing in the repository's `tet.json`, and everyone who clones it has
them one click away.

</td>
<td width="50%">
  <img src="docs/readme/commands.webp" alt="The saved commands of a project beside its running dev server" width="100%" />
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Docker sandboxes, first class

For when you're paranoid or the company you work for is... With
[SBX](https://docs.docker.com/ai/sandboxes/), a project's agents run in a persistent, isolated
microVM, and `sbx` alone is enough: no agent has to be installed on the host. You choose the
skills, paths, ports and network hosts that get in. This won't stop AI from taking over the world,
but at least you can say you tried.

</td>
<td width="50%">
  <img src="docs/readme/sandbox.webp" alt="The SBX settings of a project with two allowed paths" width="100%" />
</td>
</tr>
</table>

**Also in there:**

- **`tet-ctl`**: your agent can control TET autonomously, from opening tabs to merging worktrees.
  So you can watch even more YouTube.
- **Archive**: closing a tab keeps its session. The archive lane reopens or deletes it.
- **Hand over**: pass a session from one agent on to another.
- **Annotate**: mark up what an agent wrote, and send it back.
- **Environment variables**: tokens and passwords go into TET's own dialog, never into the chat.
- **Themes**: several of them, light and dark.

---

## Lightweight by design

### Use Claude Code, Codex, Antigravity or pi, or all of them together.

TET deliberately does only a few things. Tasks that take one or two clicks belong in TET.
For everything else, you have an agent or a shell. The agent does the work; Git is for navigation
and control. TET gives you the real agent CLIs, with a few quality-of-life features around them.

**TET never changes your agents' configuration**

### No monetization

TET is and will stay free and opensource. There will be no functionality behind paywalls, and no
backtracking later on.

### Familiar, yet different

Rather than reinventing the wheel, I built on mature, proven concepts.

TET draws heavily from VS Code and GitHub Desktop, bringing ideas from these already excellent
applications together in a tool designed around working with agents.

---

## Why

**TLDR**: IDEs are dead. Why show the code when the prompt is the thing you are working with?

I've spent more than 15 years working in IDEs, usually with a clear favourite. But as coding
agents became part of my workflow, I spent less time editing code directly and more time moving
between agent sessions. The editor became a place to review the result, mostly through the git
diff.

That created a different set of problems. Which session just finished? Which one is waiting for
an answer? Which project should I review next?

TET is built around that workflow. It keeps agents, terminals and repository state visible in
one place, tells you when a tab needs attention, and keeps the diff one click away. It also
handles the small things that are awkward in a plain terminal, such as dropping files and images
straight into an agent session.

---

## Who is it for?

For everyone who works on many projects at once and easily loses track.
For everyone who still looks at the code before committing.
For anyone who wants a polished tool that isn't just slopped together, but built piece by piece
with a lot of love, and continuously bug-fixed and improved.
Not for Hans. Hans can go to hell.

---

## Get started

### Install

**macOS / Linux**

```sh
curl -fsSL https://raw.githubusercontent.com/samil-kale/tet/development/scripts/install.sh | sh
```

**Windows** (PowerShell)

```powershell
irm https://raw.githubusercontent.com/samil-kale/tet/development/scripts/install.ps1 | iex
```

Then start TET from the Start menu, the desktop icon, or by typing `tet`.

The script installs TET for your user alone: `~/Applications/TET.app` on macOS,
`~/.local/share/tet` on Linux, `%LOCALAPPDATA%\Programs\TET` on Windows. Run it again to
reinstall.

### Requirements

TET always requires:

* `git`

In addition, at least one of the following must be available:

* `claude`
* `codex`
* `pi`
* `sbx`

The startup check tells you what is missing.

### Build from source

```bash
git clone https://github.com/samil-kale/tet.git
cd tet
npm install
npm start
```

---

## Contributing

Issues and pull requests are welcome, except those from Hans. Hans can go to hell.
[AGENTS.md](AGENTS.md) contains the notes used when working on the codebase. Before opening
a pull request, run `npm run typecheck`, `npm run lint` and `npm test`.
App tests on Linux require a display such as `xvfb-run`.

## License

[MIT](LICENSE)
