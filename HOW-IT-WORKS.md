# How it works

Every moving part of the tracking setup, where it runs, what starts it, and what it needs. Adding a project is [RUNBOOK.md](RUNBOOK.md); this page is for understanding the setup and fixing it.

## The pieces

```
              agents (any: Claude, Codex, Cursor…) follow AGENTS.md → Work tracking
                                     │ open, label, comment, close
                                     ▼
                            GitHub issues (the source of truth)
                  ┌──────────────────┴────────────────────┐
      issue event │                                       │ read, check, comment
                  ▼                                       │
   tracking-jira-sync.yml, tracking-on-close.yml     morning brief ◄── devbox timer, 08:00 Kyiv, workdays
   (GitHub Actions)                                  (devbox: a Claude session per active repo)
                  │                                       │
                  ▼                                       ▼
         Jira (one project per repo,             Telegram (one message, all repos,
         read-only for the team)                 each with a session id to resume)

   unattended runs ◄── devbox timer, 02:00 Kyiv, workdays
   (devbox: a worktree and a Claude session per `gate:auto` issue; each ends in a
   pull request or a stop, and the morning brief reports them)

   standup digest ◄── devbox timer, 15:30 Kyiv, workdays
   (devbox: one Claude session for all projects, no tools → Telegram, a few bullets)

   The times are the settings file's (brief-at, runs-at, standup-at); these are the
   example's.
```

| Piece | Lives in | Started by | Needs |
| --- | --- | --- | --- |
| Rules for agents | each repo's `AGENTS.md`, between the `agent-tracking` markers, plus its own "Work tracking in this repo" section | read by every agent at session start | nothing |
| Jira mirror | `jira-sync/` here; `.github/workflows/tracking-jira-sync.yml` in each repo | every issue event (opened, edited, labeled, closed…), or by hand for `discover` / `backfill` | secrets `JIRA_BASE_URL`, `JIRA_EMAIL`, `JIRA_API_TOKEN`; variable `JIRA_PROJECT_KEY` (unset = off) |
| Cleanup on close | `.github/workflows/tracking-on-close.yml` in each repo | an issue closing | nothing |
| Morning brief | `brief/` here, run on the devbox | the devbox timer, 08:00 Kyiv, Monday to Friday | `claude` logged in; the settings file `~/.config/agent-tracking/config`; `~/.config/agent-tracking/telegram.env`; a checkout of each repo |
| Unattended runs | `dispatch/` here, run on the devbox | the devbox timer, 02:00 Kyiv, Monday to Friday | the same as the brief |
| Standup digest | `standup/` here, run on the devbox | the devbox timer, 15:30 Kyiv, Monday to Friday | the same as the brief |
| PR ↔ issue check | `.github/workflows/tracking-issue-link.yml` in each repo | every PR | nothing; it only warns, never fails |
| Labels | `labels.tsv` here, plus each repo's `.github/tracking-labels.tsv` | `labels.sh`, by hand | `gh` |

The Jira sync runs from the moving `v1` tag of this repo, so a fix to it reaches every project once the tag moves. The brief and the unattended runs run from this checkout on the devbox, so a change to them lands with `git pull`. Templates (workflows, the AGENTS.md block) are copied into each repo by `install.mjs` and need a re-install and a PR per repo.

## The morning brief

The timer runs `brief/brief.mjs --send` on workdays, so Monday's brief covers the weekend. For each project in the settings file (`~/.config/agent-tracking/config`, see [The settings file](#the-settings-file)):

1. **Is there anything to say?** It takes part when something happened since its last brief (issues, PRs, commits), when a recheck or verify date came due since then, or on Monday when anything is overdue. A quiet repo costs nothing and sends nothing, so a side project that sat for a week stays silent until a date comes due.
2. **Material.** A script gathers the issues that moved, are due or are in progress with their comments, one line for every other open issue, the PRs and commits since the last brief, the unattended runs that ended since then, the facts from labels and dates (so nothing due is skipped), and the last three briefs (so it does not repeat itself).
3. **A Claude session** in the repo's checkout (`claude -p`, auto mode, the user's own settings, the model the settings file names) runs the due checks first: it measures each due `verify` and removes the label or reopens the issue, looks into each due recheck and comments what it found. Then it writes the brief, a few short lines from an observer: what changed that matters, what waits on the user, what ran on its own overnight, the check results, and anything that has looked off long enough to be worth a look. It asks no questions and offers no work. It never edits the checkout. The prompt is `brief/prompt.md`.
4. **One Telegram message**, every repo's section in it (split between lines into more messages when it is over Telegram's limit), each ending with where to carry on with its session, which still has everything it read: with `orca on`, a tab named `Brief <date>` in the project's main workspace in Orca (it replaces the day before's); otherwise `cd <checkout> && claude --resume <id>`. A brief that is only printed leaves no tab, and when Orca cannot take the tab the command is there instead: the brief goes out either way.

State, saved only once Telegram took the brief, so a brief does not repeat the last ones: `~/.local/state/agent-tracking/brief/<repo>/` holds `last-run` and `briefs/<date>.txt`. Deleting a repo's `last-run` makes its next brief cover the last 24 hours.

**If the agent fails** for a repo, its section carries the plain facts (what is due, what is quiet) and the error, so the brief is never silent. If the whole run fails, `OnFailure=` sends a Telegram alert with the log lines (`scheduler/notify-failure.sh`).

**Cost.** One session per active repo. In the first runs, about $0.20 for a repo on a light day and $1–2 for one with a dozen checks against production.

**Why the devbox, not GitHub Actions.** The digest first ran on GitHub's cron, which started runs six hours late and then skipped them. A session that reads production and that the user can resume has to run where the user's agent setup lives anyway. The devbox is the dependency: if it is off at 08:00, the brief comes when it is back (`Persistent=true`).

**Test it through systemd, never from your shell.** The timer runs with the bare system `PATH`, without anything a shell profile adds. The first digest timer called `node`, worked in every manual test and failed on every timer run. `install.sh` now writes node's and claude's directories into the unit's `PATH`. To run exactly what the timer runs (this runs the agents and sends the brief):

```bash
systemctl --user start agent-tracking-brief.service
journalctl --user -u agent-tracking-brief.service -n 20 -o cat
```

To see a brief without sending it: `node brief/brief.mjs [--repo name] [--force]`. That still runs the checks, which comment on issues. `--dry` only writes each repo's prompt to its state directory.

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
| `owner/name 2 [checkout] [title]` | a project and its runs a day (0: none; the brief still covers it). **The order of these lines is the projects' priority.** Checkout defaults to `~/projects/<name>` |

The file is read at each start, so an edit applies from the next one. The times are the exception: systemd reads a timer's time when it is installed, so `scheduler/install.sh` writes the three times into the timers, and a changed time applies once it has run again. A file with a missing setting, a misspelt one or a project without its number is not used at all: the brief or the runs fail and say which line, and the failure alert goes out. To check an edit:

```bash
node ~/projects/agent-tracking/dispatch/dispatch.mjs
```

It prints the settings in use, the runs of the last 24 hours with their model, cost and time, how many each project started today, and the queue with what would start now. It runs nothing. When an installed timer's time is not the one in the file, it says so: run `scheduler/install.sh`.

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

1. **Material.** For every project in the settings file, from GitHub at the time of the digest: the issues closed since the last digest and how (done, not planned, duplicate), the pull requests merged, open or closed, the issues opened since then that are still open, the commits on the default branch, and every issue labelled `now`, with the last comment of the closed and `now` issues (where they stand; the Jira mirror's notice is skipped). A night run's pull request is only marked in those lists ("opened by a night run"), never taken from the run's own record: that record says how the run ended hours earlier, and on 2026-12-18 it made the digest call five merged pull requests waiting. The night runs that ended without a pull request come with their issue's state now. Monday's covers everything since Friday's.
2. **One Claude session** for all projects (`claude -p`, the model of `standup-model`, no tools: it only writes from the material) turns it into a few bullets per project: done, moved, then `Now:`. A project with nothing is left out. The prompt is `standup/prompt.md`. It runs in this kit's checkout, so that with `orca on` it is left as a tab named `Standup <date>` in the kit's workspace in Orca (in place of the last one); otherwise the message ends with its `claude --resume` command.
3. **One Telegram message.** If the session fails, the plain list goes out instead (closed, merged, open PRs, `now`) with the error, so the digest is never silent. If the whole run fails, the failure alert goes out.

State, saved once Telegram took the digest: `~/.local/state/agent-tracking/standup/` holds `last-run` and `digests/<date>.txt`. Without `last-run` it covers the last workday. There is no `Persistent=`: a digest the devbox missed is not sent after the standup.

To see it without sending it: `node standup/standup.mjs` (it runs the session, about $0.07 with Sonnet on a busy day); `--dry` only writes the prompt to the state directory.

## The unattended runs

The timer runs `dispatch/dispatch.mjs --run` at `runs-at` (02:00 Kyiv to begin with) on workdays, early enough to be over before the brief.

1. **The queue.** From every project in the settings file: the open issues labelled `gate:auto` that are not `now` or `blocked`. The projects go in the order of the file, so the first project's runs start first and the last one loses when usage runs out; within a project, by priority and then oldest first. An issue that already had a run is not started again.
2. **The limit.** Each project's line in the settings file says how many runs it may start in a day; 0 is none. A run counts on the day it started.
3. **A run.** Each issue gets a worktree cut from the default branch: with `orca on` an Orca workspace named `auto-<issue>` ([Orca](#orca)), otherwise `~/.local/share/agent-tracking/worktrees/<repo>/<issue>` on a branch `auto/<issue>`. A Claude session runs in it (`claude -p`, the user's own settings). The model, the permission mode, how many run at once and for how long are the settings file's (to begin with: `opus`, auto mode, three at a time, two hours at most). The session is told what `dispatch/prompt.md` says: check the issue against today's code first; do the work up to a pull request; never merge, never deploy, change nothing in production; and stop when the issue turns out to need the user. It keeps the tracker as any session does: it opens issues for what it finds, with a gate when it knows the work, and comments on, relabels and closes others.
4. **How a run ends.**
   - **A pull request** with `Fixes #N`, waiting for the user. The issue stays `now` until the merge closes it.
   - **A stop:** the issue needs the user after all. The session comments what it found and what it needs, and sets `gate:manual`.
   - **A close:** the issue was already fixed or no longer applies, with the evidence in a comment.
   - **A failure** (a timeout, `claude` logged out, a usage limit): the script sets the issue to `gate:manual` with a comment, starts nothing more that night, and the service fails, which sends a Telegram alert.
5. **The report.** Each run is recorded in `~/.local/state/agent-tracking/dispatch/<repo>/runs.jsonl`, and the morning brief lists the ones that ended since the last brief. A stopped or failed run comes with where to go on with it: its workspace in Orca, or `cd <worktree> && claude --resume <id>`.

Worktrees are removed once their issue is closed. Until then the worktree is also what marks the issue as already run.

`node dispatch/dispatch.mjs` with no flags prints the queue and what would start, and starts nothing.

**What it relies on.** The rules a run works under are instructions, as in any session the user starts: nothing technical stops a session in auto mode from doing what the user's own sessions can do. Every result still passes through the user's merge.

## When the brief doesn't arrive

1. **Was it a workday?** There is no brief on Saturday or Sunday.
2. **Did the timer fire?** `systemctl --user list-timers agent-tracking-brief.timer` shows the last and next run; `journalctl --user -u agent-tracking-brief.service --since today` shows one line per repo (skipped as quiet, briefing, turns and cost) or the error.
3. **The usual causes:**
   - **`command not found` or `spawnSync claude ENOENT`:** something is not on the unit's `PATH`. Re-run `scheduler/install.sh` after node or claude moved.
   - **`claude failed`:** run the same thing by hand in the repo's checkout (`node brief/brief.mjs --repo name --force`); a logged-out claude or an exhausted plan shows there.
   - **`Telegram sendMessage → 403`:** `TELEGRAM_CHAT_ID` is wrong. The bot's own id, which is the number before the `:` in its token, is not a chat id.
   - **Nothing for one repo:** it was quiet (the journal says `skipped`), or it isn't in the settings file.

## When Jira looks wrong

- **Nothing syncs:** `JIRA_PROJECT_KEY` is unset on the repo, or the run failed. Check `gh run list --workflow tracking-jira-sync.yml`.
- **A Jira edit disappeared:** that is by design. The mirror is one way, and the next GitHub event overwrites the Jira issue. Only a Jira assignee is kept.
- **A duplicate Jira issue:** someone deleted the `Mirrored to Jira as KEY` comment on the GitHub issue. Restore it, or delete the newer Jira issue.
- **Project settings:** run `discover` (RUNBOOK step 4). It lists exactly what the Jira project is missing.

## Rules worth knowing

- **GitHub is the source of truth.** The team reads Jira; nobody edits it.
- **State is a label:** `now` (in progress, for as long as the work takes), `blocked`, or none. Closing an issue clears its state and Waiting line on its own. A shipped fix that needs proof closes anyway, with the `verify` label and a `**Verify:** … · **On:** date` line; the brief measures it on that date.
- **The gate is a label too:** `gate:auto` (an unattended run starts it) or `gate:manual` (the user starts it), as defined in the [README](README.md#the-workflow-it-is-built-for). Agents set it when they open an issue, and change it with a comment that starts `gate:`. An issue that is `now` needs none; whoever takes `now` off sets it. Nobody will start an open issue that has neither: it came from outside the agents' flow (a teammate, the GitHub UI), and the brief lists it until it has a gate. Two gates on one issue are a label problem too. Nobody changes the gate of an issue that is `now`.
- **Agents finish what they start:** they take the next step themselves when they can, and otherwise say what an issue needs to close and from whom.
- **Docs hold no status.** Anything with a date or a "next step" is an issue.

## This installation

Which projects a devbox tracks, their checkouts and Jira keys, is kept out of this public repo, in a gitignored `INSTALLATION.local.md` next to this file. The list the brief and the runs read is in the settings file, `~/.config/agent-tracking/config`.
