# How it works

Every moving part of the tracking setup, where it runs, what starts it, and what it needs. Adding a project is [RUNBOOK.md](RUNBOOK.md); this page is for understanding the setup and fixing it.

## The pieces

```
              agents (any: Claude, Codex, Cursor…) follow AGENTS.md → Work tracking
                                     │ open, label, comment, close
                                     ▼
                            GitHub issues (the source of truth)
                  ┌──────────────────┴────────────────────┐
     read what    │                                       │ read, check, comment
     changed      ▼                                       │
   Jira mirror ◄── devbox timer, every 10 minutes    morning brief ◄── devbox timer, 08:00 Kyiv, workdays
   (devbox: a script, no session)                    (devbox: a Claude session per active project)
                  │                                       │
                  ▼                                       ▼
         Jira (one project per project,          Telegram (one message, all projects,
         read-only for the team)                 each with a session id to resume)

   unattended runs ◄── devbox timer, 02:00 Kyiv, workdays
   (devbox: a worktree and a Claude session per `gate:auto` issue of the user's; each ends in a
   pull request or a stop, and the morning brief reports them)

   standup digest ◄── devbox timer, 15:30 Kyiv, workdays
   (devbox: one Claude session for all projects, no tools → Telegram, a few bullets)

   The times are the settings file's (brief-at, runs-at, standup-at); these are the
   example's.
```

| Piece | Lives in | Started by | Needs |
| --- | --- | --- | --- |
| Rules for agents | each repo's `AGENTS.md`, between the `agent-tracking` markers, plus its own "Work tracking in this repo" section. In a repo shared with other people, a file of their own that the start of `AGENTS.md` points to ([below](#a-repo-shared-with-other-people)) | read by every agent at session start | nothing |
| Jira mirror | `jira-sync/` here, run on the devbox | the devbox timer, every 10 minutes, every day | the settings file (`jira-every`, and a `jira <project> <KEY>` line per project); `~/.config/agent-tracking/jira.env` (the Jira site, email and API token) |
| Cleanup on close | `.github/workflows/tracking-on-close.yml` in each repo | an issue closing | nothing |
| Morning brief | `brief/` here, run on the devbox | the devbox timer, 08:00 Kyiv, Monday to Friday | `claude` logged in; the settings file `~/.config/agent-tracking/config`; `~/.config/agent-tracking/telegram.env`; a checkout of each repo |
| Unattended runs | `dispatch/` here, run on the devbox | the devbox timer, 02:00 Kyiv, Monday to Friday | the same as the brief |
| Standup digest | `standup/` here, run on the devbox | the devbox timer, 15:30 Kyiv, Monday to Friday | the same as the brief |
| PR ↔ issue check | `.github/workflows/tracking-issue-link.yml` in each repo | every PR | nothing; it only warns, never fails |
| Labels | `labels.tsv` here, plus each repo's `.github/tracking-labels.tsv` | `labels.sh`, by hand | `gh` |

The brief, the standup digest, the unattended runs and the Jira mirror all run from this checkout on the devbox, so a change to them lands with `git pull`. Templates (workflows, the AGENTS.md block) are copied into each repo by `install.mjs` and need a re-install and a PR per repo. A re-install keeps what a repo made of them: an action the repo pinned to a commit stays pinned, and a workflow or a rules block that differs from the kit's only in indentation (the repo's formatter) is left as it is. Anything else written inside the rules block is replaced, so a repo's own rules go into its "Work tracking in this repo" section.

## Whose work

In every repo the user's work is **the issues assigned to them and the pull requests they opened**. The brief, the standup digest and the unattended runs read that and nothing else, which is what lets the same setup run in a repo the user owns alone and in one they share with a team.

- **Who the user is** is the account of the GitHub token the scripts run with (`GET /user`), the same one the agents open issues with. Nothing names it in the settings file; `node dispatch/dispatch.mjs` prints it with the settings.
- **Agents assign every issue they open** (`gh issue create --assignee @me`), and one that has nobody when they start on it. They assign every pull request they open too (`gh pr create --assignee @me`), so it is in the user's "Assigned to me" list on GitHub. That is a rule of the block in `AGENTS.md`.
- **An issue with no assignee is nobody's.** One the user or their agents opened is a slip: the brief lists it among its facts until it is assigned, and no unattended run takes it (the queue printout names the ones that would otherwise start). One somebody else opened goes into the brief's last lines.
- **Besides yours.** The brief ends with two or three lines on what other people did in the repo since the last one: what they merged, opened or are in the middle of, and issues that nobody has. The standup digest leaves it out: it is what the user says about their own work.

Moving a repo that was tracked before this rule: assign its open issues, its closed issues that still carry `verify` and the ones closed in the last days, before pulling this version of the kit on the devbox ([RUNBOOK](RUNBOOK.md#assigning-the-work-in-a-project-that-is-already-installed)). Until then the brief finds none of them to be the user's and says so in one line.

## A project of several repos

A project is usually one repo. One whose parts are separate repos (a frontend in one, its service in another) is written in the settings file as a `project` line with its repos indented below it, and is then one project everywhere:

- **Issues stay where the work is.** There is no home repo. Each repo's own "Work tracking in this repo" section names the others and says which one an issue goes to when the work is not clearly in one repo's code. A pull request in a different repo from its issue names it in full, `Fixes owner/repo#12` or `Refs owner/repo#12`, and GitHub closes the issue across repos on the merge.
- **One section in the brief**, written by one session that starts in the first repo's checkout and can read the others (`claude --add-dir`). The material has a part for each repo, and an issue is written with its repo's short name, `web-front#12`, which the Telegram message links to the right repo.
- **One line in the standup digest**, with the same `web-front#12` form.
- **One daily limit for the unattended runs** and one place in the order. Each run works in the repo its issue is in, and is recorded with that repo. With `orca off` its worktree is `<runs-worktrees>/<project>/<repo>/<issue>`.
- **One Jira project.** The project's `jira` line in the settings file names it, for all its repos. A Jira issue ends its title with its repo and number, `(web-front#12)`, and carries the labels `gh-12` and `repo-web-front`, so the #12 of one repo is never taken for the #12 of another.
- **State is kept under the project's name** (`~/.local/state/agent-tracking/brief/<project>/`, `…/dispatch/<project>/`). A project of one repo is named after its repo, so nothing moves for it.

The settings file holds nothing else about a repo. How each is checked, released and deployed, and who else works in it, is written in that repo's own `AGENTS.md`, where the agents working in it read it.

## When a merge does not close the issue

GitHub closes the issue a pull request fixes (`Fixes #12`) only when the merge is into the repo's default branch, and an issue of another repo only when the one who merges may close it. Two kinds of repo fall outside that: one whose pull requests are merged into a staging branch first, and a project of several repos where somebody else merges. The finished issue would stay open, in every list and in the queue of the night runs.

So the brief, the standup digest and the night runs each begin by closing those (`merged.mjs`), with the user's own token:

- **Which:** an open issue assigned to the user, in a repo of the project, that a pull request of the user's merged in the last 14 days says it fixes. `Refs` closes nothing.
- **How:** a comment that names the pull request and the branch it went into, then the close. The repo's cleanup workflow and the Jira mirror follow as for any close.
- **Not again:** an issue that was closed after the merge and is open again was reopened for a reason, and stays open.
- **Not yet:** a pull request merged into the branch of another open pull request closes nothing until that one is merged.
- **When:** at the next of the three, so within hours of the merge. `node dispatch/dispatch.mjs` says what it would close and closes nothing.

What "merged" means for the work (on a test server, in production) is each repo's own matter, written in its own rules. Here it only means the user's part is done.

## A repo shared with other people

`AGENTS.md` in such a repo belongs to everyone who works there, and the tracking rules are for the user's work only. `node install.mjs <repo> --rules-file AGENTS.tracking.md` therefore:

- writes the rules, with the repo's own "Work tracking in this repo" section, into `AGENTS.tracking.md`, under a short part on what a shared repo means (leave other people's issues, pull requests, branches and labels as they are);
- adds one section at the **start** of `AGENTS.md`, before its first section, that says whose work the rules are for and points to the file. It is written once and never rewritten, so it can be reworded or put into the language of the file. A later `install.mjs <repo>` finds the rules file through it;
- installs only the cleanup-on-close workflow, which acts only on the kit's own state labels and Waiting line. The pull request link check is left out: it would warn on everybody's pull requests.

The Jira mirror needs nothing in the repo, so a shared repo is mirrored like any other: the user's issues only, as everywhere ([The Jira mirror](#the-jira-mirror)).

`labels.sh` adds the kit's labels and deletes none.

## The morning brief

The timer runs `brief/brief.mjs --send` on workdays, so Monday's brief covers the weekend. For each project in the settings file (`~/.config/agent-tracking/config`, see [The settings file](#the-settings-file)):

1. **Is there anything to say?** It takes part when something happened since its last brief (issues, PRs, commits), when a recheck or verify date came due since then, or on Monday when anything is overdue. A quiet project costs nothing and sends nothing, so a side project that sat for a week stays silent until a date comes due. Other people's work counts as something happening: the brief then says in its last lines what they did.
2. **Material.** A script gathers the user's work ([Whose work](#whose-work)): their issues that moved, are due or are in progress with their comments, one line for every other open issue of theirs, their PRs and commits since the last brief, the unattended runs that ended since then, the facts from labels and dates (so nothing due is skipped), and the last three briefs (so it does not repeat itself). After that, in a part of its own, what other people did: their pull requests and commits since the last brief, the open issues nobody is assigned to, and how many are assigned to someone else. A project of several repos gets all of this for each repo.
3. **A Claude session** in the checkout of the project's first repo (`claude -p`, auto mode, the user's own settings, the model the settings file names) runs the due checks first: it measures each due `verify` and removes the label or reopens the issue, looks into each due recheck and comments what it found. Then it writes the brief, a few short lines from an observer: what changed that matters, what waits on the user, what ran on its own overnight, the check results, anything that has looked off long enough to be worth a look, and last, under "Besides yours", two or three lines on what other people did. It asks no questions and offers no work. It never edits the checkout. The prompt is `brief/prompt.md`.
4. **One Telegram message**, every project's section in it (split between lines into more messages when it is over Telegram's limit), each ending with where to carry on with its session, which still has everything it read: with `orca on`, a tab named `Brief <date>` in the project's main workspace in Orca (it replaces the day before's); otherwise `cd <checkout> && claude --resume <id>`. A brief that is only printed leaves no tab, and when Orca cannot take the tab the command is there instead: the brief goes out either way.

State, saved only once Telegram took the brief, so a brief does not repeat the last ones: `~/.local/state/agent-tracking/brief/<project>/` holds `last-run` and `briefs/<date>.txt`. Deleting a project's `last-run` makes its next brief cover the last 24 hours.

**If the agent fails** for a project, its section carries the plain facts (what is due, what is quiet) and the error, so the brief is never silent. If the whole run fails, `OnFailure=` sends a Telegram alert with the log lines (`scheduler/notify-failure.sh`).

**Cost.** One session per active project. In the first runs, about $0.20 for a repo on a light day and $1–2 for one with a dozen checks against production.

**Why the devbox, not GitHub Actions.** The digest first ran on GitHub's cron, which started runs six hours late and then skipped them. A session that reads production and that the user can resume has to run where the user's agent setup lives anyway. The devbox is the dependency: if it is off at 08:00, the brief comes when it is back (`Persistent=true`).

**Test it through systemd, never from your shell.** The timer runs with the bare system `PATH`, without anything a shell profile adds. The first digest timer called `node`, worked in every manual test and failed on every timer run. `install.sh` now writes node's and claude's directories into the unit's `PATH`. To run exactly what the timer runs (this runs the agents and sends the brief):

```bash
systemctl --user start agent-tracking-brief.service
journalctl --user -u agent-tracking-brief.service -n 20 -o cat
```

To see a brief without sending it: `node brief/brief.mjs [--repo name] [--force]` (the name of a project, or of one of its repos). That still runs the checks, which comment on issues. `--dry` only writes each project's prompt to its state directory.

## The settings file

Everything the brief and the unattended runs decide with is in `~/.config/agent-tracking/config`, and nothing is taken from a default that is not written there. `scheduler/config.example` is the file with each line explained:

| Line | What it sets |
|---|---|
| `orca on` | `on`: the runs work in Orca workspaces and finished sessions are left as tabs there ([Orca](#orca)). `off`: plain git worktrees and resume commands |
| `brief-at 08:00` | when the brief goes out, Kyiv time, on workdays |
| `brief-model fable` | the model of the brief's sessions |
| `standup-at 15:30` | when the standup digest goes out, Kyiv time, on workdays |
| `standup-model sonnet` | the model of the standup digest's session |
| `runs-at 02:00` | when the unattended runs start, Kyiv time, on workdays |
| `runs-model opus` | the model of each unattended run |
| `runs-at-once 3` | how many runs go at the same time |
| `runs-hours 2` | a run is stopped after this many hours |
| `runs-permission-mode auto` | the Claude Code permission mode of a run |
| `runs-worktrees ~/…` | where the runs' worktrees go when `orca` is `off` |
| `jira-every 10` | the minutes between two passes of the Jira mirror (1 to 59), on every day |
| `owner/name 2 [checkout] [title]` | a project of one repo and its runs a day (0: none; the brief still covers it). **The order of these lines is the projects' priority.** Checkout defaults to `~/projects/<name>` |
| `project name 2 [title]`, then `  owner/name [checkout]` on indented lines | a [project of several repos](#a-project-of-several-repos): its name, its runs a day, and a line for each repo, the one its sessions start in first |
| `jira name KEY` | the Jira project the project's issues are mirrored into ([The Jira mirror](#the-jira-mirror)). A project with no such line is not mirrored |

The file is read at each start, so an edit applies from the next one. The times are the exception: systemd reads a timer's time when it is installed, so `scheduler/install.sh` writes the times (and the mirror's minutes) into the timers, and a changed time applies once it has run again. A file with a missing setting, a misspelt one, a project without its number or without a repo, or a repo listed twice is not used at all: the brief or the runs fail and say which line, and the failure alert goes out. To check an edit:

```bash
node ~/projects/agent-tracking/dispatch/dispatch.mjs
```

It prints the settings in use, the GitHub account whose work it takes, the runs of the last 24 hours with their model, cost and time, how many each project started today, and the queue with what would start now, and the `gate:auto` issues that are left out because nobody is assigned to them. It runs nothing. When an installed timer's time is not the one in the file, it says so: run `scheduler/install.sh`.

## Orca

[Orca](https://github.com/stablyai/orca) is an app for running agent sessions in worktrees, with a board of them. A maintainer who starts their own sessions there would otherwise have two places to look: the board, and whatever the timers started. With `orca on`:

- **Each unattended run is a session in Orca.** It gets a workspace named `auto-<issue>` in the project, linked to its issue (`orca worktree create`), and Claude runs in a tab of it, where the user can watch it work and type into it. It is started with the model and permission mode of the settings file, whatever Orca's own defaults for a new agent are.
- **How the script knows a run ended.** A session in a tab never exits, and Orca's idle signal can fire while it is still working. So the script reads the transcript Claude Code keeps of the session: the run is over when the session's last message closes its turn with the `RESULT:` line, or is Claude Code reporting a failed request (a usage limit, say). A session that closed its turn without that line and stayed quiet for ten minutes is taken as ended without saying how. One still working after `runs-hours` is stopped, and reopened in a tab for the user.
- **What is left on the board.** The session stays in its tab. The workspace is marked unread, with how the run ended as its comment, and moved: in review for a pull request, completed for a close, left in progress for a stop or a failure.
- **No cost figure.** The cost of a session comes only from `claude -p`, so a run in Orca is reported with its model and its minutes.
- **The brief's sessions** run under the script (`claude -p`, their text is the message) and then become tabs in each project's main workspace, as [above](#the-morning-brief).
- **A workspace is removed**, tabs and local branch included, on the first night after its issue is closed.

What it needs: Orca's command line on the devbox, and Orca's server running there. The server is started by the Orca app when it connects, and keeps running after the app closes, but after a reboot it is down until the app connects again. **When it is down, no unattended run starts**, and the failure alert says so: there is no second way of running, so that everything that ran is on the board. The repo's own Orca setup hook (`orca.yaml`) is not run for these workspaces: a run sets up what it needs itself.

## The standup digest

The timer runs `standup/standup.mjs --send` on workdays at `standup-at` (15:30 to begin with), before the maintainer's standup. It is a reminder of what to say, much shorter than the brief:

1. **Material.** For every project in the settings file, from GitHub at the time of the digest, the user's work only ([Whose work](#whose-work)): the issues closed since the last digest and how (done, not planned, duplicate), the pull requests merged, open or closed, the issues opened since then that are still open, the commits on the default branch, and every issue labelled `now`, with the last comment of the closed and `now` issues (where they stand; the Jira mirror's notice is skipped). A night run's pull request is only marked in those lists ("opened by a night run"), never taken from the run's own record: that record says how the run ended hours earlier, and on 2026-12-18 it made the digest call five merged pull requests waiting. The night runs that ended without a pull request come with their issue's state now. New issues that nobody is assigned to are listed apart: other people's as not the user's work yet, and the ones the user's own agents left unassigned as theirs. A project of several repos has a part for each repo. Monday's covers everything since Friday's.
2. **One Claude session** for all projects (`claude -p`, the model of `standup-model`, no tools: it only writes from the material) turns it into a few bullets per project: done, moved, then `Now:`. A project with nothing is left out. The prompt is `standup/prompt.md`. It runs in this kit's checkout, so that with `orca on` it is left as a tab named `Standup <date>` in the kit's workspace in Orca (in place of the last one); otherwise the message ends with its `claude --resume` command.
3. **One Telegram message.** If the session fails, the plain list goes out instead (closed, merged, open PRs, `now`) with the error, so the digest is never silent. If the whole run fails, the failure alert goes out.

State, saved once Telegram took the digest: `~/.local/state/agent-tracking/standup/` holds `last-run` and `digests/<date>.txt`. Without `last-run` it covers the last workday. There is no `Persistent=`: a digest the devbox missed is not sent after the standup.

To see it without sending it: `node standup/standup.mjs` (it runs the session, about $0.07 with Sonnet on a busy day); `--dry` only writes the prompt to the state directory.

## The unattended runs

The timer runs `dispatch/dispatch.mjs --run` at `runs-at` (02:00 Kyiv to begin with) on workdays, early enough to be over before the brief.

1. **The queue.** From every repo of every project in the settings file: the open issues assigned to the user and labelled `gate:auto` that are not `now` or `blocked`. The projects go in the order of the file, so the first project's runs start first and the last one loses when usage runs out; within a project, by priority and then oldest first. An issue that already had a run is not started again.
2. **The limit.** Each project's line in the settings file says how many runs it may start in a day; 0 is none. A run counts on the day it started.
3. **A run.** Each issue gets a worktree cut from the default branch: with `orca on` an Orca workspace named `auto-<issue>` ([Orca](#orca)), otherwise `~/.local/share/agent-tracking/worktrees/<project>/<issue>` on a branch `auto/<issue>` (`<project>/<repo>/<issue>` in a project of several repos). A Claude session runs in it (`claude -p`, the user's own settings). The model, the permission mode, how many run at once and for how long are the settings file's (to begin with: `opus`, auto mode, three at a time, two hours at most). The session is told what `dispatch/prompt.md` says: check the issue against today's code first; do the work up to a pull request; never merge, never deploy, change nothing in production; and stop when the issue turns out to need the user. It keeps the tracker as any session does: it opens issues for what it finds, with a gate when it knows the work, and comments on, relabels and closes others.
4. **How a run ends.**
   - **A pull request** with `Fixes #N`, waiting for the user. The issue stays `now` until the merge closes it.
   - **A stop:** the issue needs the user after all. The session comments what it found and what it needs, and sets `gate:manual`.
   - **A close:** the issue was already fixed or no longer applies, with the evidence in a comment.
   - **A failure** (a timeout, `claude` logged out, a usage limit): the script sets the issue to `gate:manual` with a comment, starts nothing more that night, and the service fails, which sends a Telegram alert.
5. **The report.** Each run is recorded in `~/.local/state/agent-tracking/dispatch/<project>/runs.jsonl`, and the morning brief lists the ones that ended since the last brief. A stopped or failed run comes with where to go on with it: its workspace in Orca, or `cd <worktree> && claude --resume <id>`.

Worktrees are removed once their issue is closed. Until then the worktree is also what marks the issue as already run.

`node dispatch/dispatch.mjs` with no flags prints the queue and what would start, and starts nothing.

**What it relies on.** The rules a run works under are instructions, as in any session the user starts: nothing technical stops a session in auto mode from doing what the user's own sessions can do. Every result still passes through the user's merge.

## When the brief doesn't arrive

1. **Was it a workday?** There is no brief on Saturday or Sunday.
2. **Did the timer fire?** `systemctl --user list-timers agent-tracking-brief.timer` shows the last and next run; `journalctl --user -u agent-tracking-brief.service --since today` shows one line per repo (skipped as quiet, briefing, turns and cost) or the error.
3. **The usual causes:**
   - **`command not found` or `spawnSync claude ENOENT`:** something is not on the unit's `PATH`. Re-run `scheduler/install.sh` after node or claude moved.
   - **`claude failed`:** run the same thing by hand in the repo's checkout (`node brief/brief.mjs --repo name --force`); a logged-out claude or an exhausted plan shows there.
   - **`Telegram sendMessage: fetch failed`:** Telegram could not be reached for about a minute (five tries); the reason is in the brackets. Nothing was saved, so starting the service again sends it: `systemctl --user start agent-tracking-brief.service` (or `-standup`).
   - **`Telegram sendMessage → 403`:** `TELEGRAM_CHAT_ID` is wrong. The bot's own id, which is the number before the `:` in its token, is not a chat id.
   - **Nothing for one project:** it was quiet (the journal says `skipped`), or it isn't in the settings file.
   - **A brief that says nothing is yours, or runs that never start:** the issues are assigned to nobody ([Whose work](#whose-work)). `node dispatch/dispatch.mjs` prints the account it takes work for and the issues it leaves out.

## The Jira mirror

A timer on the devbox runs `jira-sync/jira-sync.mjs` every `jira-every` minutes, on every day. It is a script, with no Claude session. It works the same way for every project, so no repo holds a workflow, a secret or a variable for it:

1. **What it reads.** For each repo of each project that has a `jira` line in the settings file: the issues that changed since its last pass (the first time, every open issue).
2. **Whose issues.** The user's: the ones assigned to them ([Whose work](#whose-work)). Somebody else's issue is skipped before Jira is asked anything. An issue that was mirrored and is then handed on, or unassigned, keeps its Jira issue up to date, so that it still closes.
3. **What it writes.** The Jira issue is overwritten from the GitHub one: title (ending with the repo and number, `(web-front#12)`), description, labels (with `gh-12` and `repo-web-front`), type (`bug` → Bug, `feature` → Story, else Task), status (`now` → In Progress, `blocked` → Blocked, closed → Done, else To Do) and priority (`p1`–`p3` → High, Medium, Low). A new Jira issue is assigned to the token's owner; an assignee changed in Jira is kept.
4. **How it finds the Jira issue again.** Through the comment it leaves on the GitHub issue, `Mirrored to Jira as KEY`. The comment is made with the user's own account.
5. **When it fails.** One issue failing does not stop the others, and the pass is repeated for that repo next time. A single failed pass only logs, since the next one makes up for it. Two failed passes in a row send the Telegram alert, once; the ones after them only log, until it works again.

Jira is reached with `~/.config/agent-tracking/jira.env` on the devbox: the site, the email and the API token. With the devbox off, Jira waits, and the first pass afterwards catches up.

`node jira-sync/jira-sync.mjs --dry` says what a pass would do and writes nothing. `--check` verifies each Jira project (types, statuses, priorities, permissions). `--all` reads every open issue instead of only what changed. `--repo <project>` keeps it to one project.

## When Jira looks wrong

- **Nothing syncs:** the project has no `jira` line in the settings file (`node dispatch/dispatch.mjs` prints which projects are mirrored), `jira.env` is missing, or the passes fail: `journalctl --user -u agent-tracking-jira.service -n 30 -o cat`.
- **One issue is missing:** it is not assigned to the user. Assign it, and the next pass takes it.
- **Jira is a few minutes behind:** that is the timer. `systemctl --user start agent-tracking-jira.service` runs a pass now.
- **A Jira edit disappeared:** that is by design. The mirror is one way, and the next change on GitHub overwrites the Jira issue. Only a Jira assignee is kept.
- **A duplicate Jira issue:** someone deleted the `Mirrored to Jira as KEY` comment on the GitHub issue. Restore it, or delete the newer Jira issue.
- **Project settings:** run `node jira-sync/jira-sync.mjs --check`. It lists exactly what the Jira project is missing.

## Rules worth knowing

- **GitHub is the source of truth.** The team reads Jira; nobody edits it.
- **Whose an issue is, is its assignee.** The user's work is what is assigned to them; agents assign what they open ([Whose work](#whose-work)).
- **State is a label:** `now` (in progress, for as long as the work takes), `blocked`, or none. Closing an issue clears its state and Waiting line on its own. A shipped fix that needs proof closes anyway, with the `verify` label and a `**Verify:** … · **On:** date` line; the brief measures it on that date.
- **The gate is a label too:** `gate:auto` (an unattended run starts it) or `gate:manual` (the user starts it), as defined in the [README](README.md#the-workflow-it-is-built-for). Agents set it when they open an issue, and change it with a comment that starts `gate:`. An issue that is `now` needs none; whoever takes `now` off sets it. Nobody will start an open issue that has neither: it came from outside the agents' flow (a teammate, the GitHub UI), and the brief lists it until it has a gate. Two gates on one issue are a label problem too. Nobody changes the gate of an issue that is `now`.
- **Agents finish what they start:** they take the next step themselves when they can, and otherwise say what an issue needs to close and from whom.
- **Docs hold no status.** Anything with a date or a "next step" is an issue.

## This installation

Which projects a devbox tracks, their checkouts and Jira keys, is kept out of this public repo, in a gitignored `INSTALLATION.local.md` next to this file. The list the brief and the runs read is in the settings file, `~/.config/agent-tracking/config`.
