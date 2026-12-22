# Runbook: adding a project

Adds a repo to the pipeline: GitHub issues as the tracker, rules the agents follow, a one-way Jira mirror, the unattended runs, and the morning brief on Telegram. About an hour, most of it reviewing the migration.

Each step is safe on its own. The workflows do nothing until their repo variable is set, so a project can be installed today and connected to Jira next week.

## Once, for all projects

You only do this the first time.

1. **Jira API token.** Create one at <https://id.atlassian.com/manage-profile/security/api-tokens>. Note your Jira site URL (`https://<site>.atlassian.net`) and the email you log in with.
2. **Telegram bot.**
   1. In Telegram, message [@BotFather](https://t.me/BotFather): `/newbot`, pick a name. It replies with the bot token.
   2. Open a chat with your new bot and send it `/start`. (To post to a group instead, add the bot to the group and send `/start@<botname>` there.)
   3. Find the chat id. The token is read without echoing, so it stays out of your shell history. Each line shows a chat that has messaged the bot, with its name, so you can tell which is yours:

      ```bash
      read -rsp "bot token: " TG; echo; curl -s "https://api.telegram.org/bot$TG/getUpdates" | grep -o '"chat":{"id":-\?[0-9]*,[^}]*'; unset TG
      ```

      A private chat id is a positive number; a group id is negative. **The number before the `:` in the bot token is the bot's own id, not a chat id**: using it fails with "the bot can't send messages to the bot". If nothing prints, send the bot `/start` first.
3. **This kit** cloned locally: `git clone git@github.com:BohdanMoroz11/agent-tracking.git ~/projects/agent-tracking`, with `gh` logged in and Node 22+.
4. **The timers** on the devbox, all on workdays at the settings file's times: the unattended runs at 02:00 Kyiv ([how they work](HOW-IT-WORKS.md#the-unattended-runs)), the morning brief at 08:00 ([how it works](HOW-IT-WORKS.md#the-morning-brief)) and the standup digest at 15:30 ([how it works](HOW-IT-WORKS.md#the-standup-digest)):
   1. `claude` installed and logged in, with the same settings you work with (it runs in auto mode and reads production the way your sessions do), and `gh` logged in.
   2. `~/.config/agent-tracking/telegram.env`, mode 600, with `TELEGRAM_BOT_TOKEN=…` and `TELEGRAM_CHAT_ID=…`. The brief and the failure alert are sent with it.
   3. `~/projects/agent-tracking/scheduler/install.sh`. It installs the three systemd user timers, and creates the settings file `~/.config/agent-tracking/config` ([what is in it](HOW-IT-WORKS.md#the-settings-file)): the times, the models, the limits of the unattended runs, and the projects in priority order. Run it again after changing a time. Then test it **through systemd**, as the script prints. A run from your own shell can pass while the timer fails, as [HOW-IT-WORKS](HOW-IT-WORKS.md#the-morning-brief) explains.

## Per project

Below, `REPO=owner/name` and `DIR=~/projects/name`.

### 1. Jira project

Create a new project. **Team-managed, Kanban** is simplest. Then:

- **Statuses:** the workflow needs `To Do`, `In Progress`, `Blocked` and `Done`. Team-managed projects have no `Blocked` by default: board → ⋯ → *Manage workflow* (or *Columns and statuses*) → add `Blocked`, and allow transitions to and from any status.
- **Issue types:** `Bug`, `Story` and `Task`. These are the defaults.
- **Priority field:** it must be on each issue type's layout. In a team-managed project: *Project settings* → *Issue types* → each type → add *Priority*.

Step 4 checks all of this for you (`discover`), so a miss here is caught before anything is written.

### 2. Install

```bash
node ~/projects/agent-tracking/install.mjs $DIR
~/projects/agent-tracking/labels.sh $REPO --prune-defaults     # add a .tsv of extra labels if the project has any
```

`install` writes three workflows (`tracking-jira-sync.yml`, `tracking-on-close.yml`, which clears an issue's state when it closes, and `tracking-issue-link.yml`, a non-blocking warning on a PR that references no issue), removes the ones the kit no longer ships, and puts the shared rules into `AGENTS.md`. Run again later, it keeps an action the repo has pinned to a commit, and leaves alone a file that differs only in indentation. Give the repo a PR template with a `Fixes #` line if it has none. Then, by hand or with an agent:

- **A repo other people work in too** is installed another way: see [A repo shared with other people](#a-repo-shared-with-other-people) below.
- **Fill in "Work tracking in this repo"** in `AGENTS.md`: the Jira key, and what `p1` and `p2` mean for *this* product. `p1` is "someone is harmed right now" in its terms: money, data, a customer, a lost lead.
- **Other agent entry points:** if the repo has `.cursor/rules/`, add a one-line rule that points to AGENTS.md → Work tracking. A `CLAUDE.md` or `.github/copilot-instructions.md` that symlinks to `AGENTS.md` needs nothing.
- **Remove the old tracking rules** from `AGENTS.md`, if it has any: a STATUS file to read first, check-in rituals, backlog docs to update.

Commit on a branch and open a PR. Merging it changes nothing yet, because the workflows are still off.

Extra labels file format (tab-separated, `#` comments allowed):

```
tenant:acme	0e8a16	Tenant: Acme
```

### 3. Migrate tracking out of the docs

Give any agent the prompt in [`templates/migration-prompt.md`](templates/migration-prompt.md). It finds every doc that tracks work, checks each item against the code and git history, and **stops with a proposal**. Review and edit that proposal; this is the step that needs you. After you approve, the agent creates the issues and trims the docs in its own commit.

Also tell the agent what is only in your head for this project, in any form. It files that too.

Do this **before** step 4, so the Jira backfill picks up the whole set at once.

### 4. Jira sync

Set the secrets. `gh secret set` prompts for the value, so nothing lands in your shell history:

```bash
gh secret set JIRA_BASE_URL  --repo $REPO     # https://<site>.atlassian.net
gh secret set JIRA_EMAIL     --repo $REPO
gh secret set JIRA_API_TOKEN --repo $REPO
```

Check the project and preview the backfill. Issue events are still ignored at this point, because the `JIRA_PROJECT_KEY` variable is not set yet; manual runs name the project themselves:

```bash
gh workflow run tracking-jira-sync.yml --repo $REPO -f mode=discover -f project_key=KEY
gh run watch --repo $REPO $(gh run list --repo $REPO --workflow tracking-jira-sync.yml --limit 1 --json databaseId --jq '.[0].databaseId')
```

The log ends with `ready` or a list of `PROBLEMS`. Fix those in Jira and run it again. Then preview the backfill, and read its log:

```bash
gh workflow run tracking-jira-sync.yml --repo $REPO -f mode=backfill -f dry_run=true -f project_key=KEY
```

Switch the sync on and run the real backfill:

```bash
gh variable set JIRA_PROJECT_KEY --repo $REPO --body KEY
gh workflow run tracking-jira-sync.yml --repo $REPO -f mode=backfill -f dry_run=false
```

From now on, every issue change syncs on its own. New Jira issues are assigned to the token's owner; set the `JIRA_ASSIGNEE_ACCOUNT_ID` variable to assign them to someone else.

The repos of a [project of several repos](#a-project-of-several-repos) take the same key. In a [repo shared with other people](#a-repo-shared-with-other-people), set `JIRA_MIRROR_ASSIGNEE` first.

### 5. Morning brief and unattended runs

Have a checkout of the repo on the devbox (the brief's session runs in it, and the unattended runs cut their worktrees from it), then add it to the settings file. Its place among the projects is its priority, so put the line where it belongs if not last:

```bash
echo "$REPO 2" >> ~/.config/agent-tracking/config      # runs a day; or: owner/name 2 ~/path/to/checkout Title
node ~/projects/agent-tracking/brief/brief.mjs --repo $REPO --force     # one brief now, printed, not sent
```

A project whose parts are separate repos is one `project` line with its repos indented below it, instead of a line per repo: see [A project of several repos](#a-project-of-several-repos).

The printed run already does the due checks, so it may comment on issues. From now on the repo is in the 08:00 brief whenever something happened or came due, and its `gate:auto` issues are in the queue of the unattended runs (`node ~/projects/agent-tracking/dispatch/dispatch.mjs` prints it).

### Done when

- The PR from step 2 is merged.
- `discover` says `ready`, the backfill has run, and a test issue edit shows up in Jira within a minute.
- The repo is in `~/.config/agent-tracking/config`, and a printed brief for it reads right.
- The repo's docs no longer hold any status.

## A project of several repos

For a product whose parts are separate repos: a frontend in one, its service in another. It is one project in the brief, the digest and the runs ([how it works](HOW-IT-WORKS.md#a-project-of-several-repos)).

1. **Install each repo** as above (or as a [shared repo](#a-repo-shared-with-other-people), when other people work in it), and have a checkout of each on the devbox.
2. **Jira:** one Jira project for all of them. Do [step 4](#4-jira-sync) in each repo with the same key. The Jira issues tell the repos apart by title, `(web-front#12)`, and by a `repo-web-front` label.
3. **In each repo's "Work tracking in this repo" section,** fill in "Other repos of this project": name the others with their checkouts, and say which repo an issue goes to when the work is not clearly in one repo's code. Use the same answer in all of them.
4. **The settings file:** one `project` line and the repos indented below it, the one the brief's session should start in first. A repo that was listed on its own before moves under it.

   ```
   project  assistant  0  Acme Assistant
     acme/assistant-api
     acme/web-front  ~/work/web-front
   ```

   `node ~/projects/agent-tracking/dispatch/dispatch.mjs` prints it as `assistant (0 a day, in assistant-api and web-front)`, or says what is wrong with the lines.
5. **One brief, printed:** `node ~/projects/agent-tracking/brief/brief.mjs --repo assistant --force`.

A project that was one repo and is renamed by this (its `project` name differs from the repo's) starts with empty state under the new name: its next brief covers the last 24 hours.

## A repo shared with other people

For a repo where a team works and tracks its work its own way, and only the user's part follows this kit ([how it works](HOW-IT-WORKS.md#a-repo-shared-with-other-people)). Agree it with the team first: it adds a section to their `AGENTS.md`, two workflows and some labels.

```bash
node ~/projects/agent-tracking/install.mjs $DIR --rules-file AGENTS.tracking.md
~/projects/agent-tracking/labels.sh $REPO          # without --prune-defaults: the team's labels stay
```

`labels.sh` deletes nothing, but a label the repo already has under one of the kit's names (`bug`, usually) gets the kit's colour and description.

- **The section at the start of `AGENTS.md`** ("Work tracking: read this first"): fill in whose work the rules are for, and put it into the language of the file. It is never rewritten, only the comment line above it has to stay.
- **`AGENTS.tracking.md`:** fill in the part on the shared repo (who else works here and where their work is tracked) and "Work tracking in this repo". The repo's own rules, its checks, its branches, how it is released, go there or stay in `AGENTS.md`; none of it goes into the settings file.
- **No pull request check** is installed: it would warn on everybody's pull requests.
- **The Jira mirror** is installed and does nothing until its variables are set. Before [step 4](#4-jira-sync), name whose issues it mirrors, and only then set the key:

  ```bash
  gh variable set JIRA_MIRROR_ASSIGNEE --repo $REPO --body "$(gh api user --jq .login)"
  ```

  Only the issues assigned to that login reach Jira. With the key set and this variable missing, everybody's issues would be mirrored. The dry-run backfill of step 4 shows which issues it takes.
- **Updating later** is `node install.mjs $DIR` with no option: it finds the rules file through the section in `AGENTS.md`.

Only the issues assigned to the user are theirs there, so an issue the team opens is never picked up by a run, and shows in the brief's "Besides yours" lines until somebody has it.

## Assigning the work in a project that is already installed

The user's work is what is assigned to them ([Whose work](HOW-IT-WORKS.md#whose-work)). A project installed before that rule has its issues assigned to nobody, and the brief and the runs would find nothing in it. Do this **before** pulling the version of the kit with the rule on the devbox.

1. **Re-install** on a branch, for the new rules in `AGENTS.md`: `node ~/projects/agent-tracking/install.mjs $DIR`.
2. **Assign what is open, what is closed but still to verify, and what was closed in the last days** (so that the next brief and digest still count it as done by you). In a repo that is yours alone, everything with no assignee:

   ```bash
   for state in "--state open" "--state closed --label verify" "--state closed --search closed:>$(date -d '3 days ago' +%F)"; do
     gh issue list -R $REPO $state -L 1000 --json number,assignees --jq '.[] | select(.assignees | length == 0) | .number' \
       | xargs -r -n1 -I{} gh issue edit {} -R $REPO --add-assignee @me
   done
   ```

   In a shared repo, only your own: add `--author @me` to the `gh issue list`, and assign the rest by hand. The Jira issue keeps its own assignee whoever the GitHub issue is assigned to.
3. **Check:** `node ~/projects/agent-tracking/dispatch/dispatch.mjs` names the account it takes work for, and lists any `gate:auto` issue still assigned to nobody.

## Turning on gates in a project that is already installed

A project installed before the gates existed has no gate labels, and its issues have none.

1. **Re-install and add the labels,** on a branch:

   ```bash
   node ~/projects/agent-tracking/install.mjs $DIR
   ~/projects/agent-tracking/labels.sh $REPO
   ```

   In the same PR, change the `p3` line in the project's own "Work tracking in this repo" section if it still says a `p3` is done "when nearby work touches it": with unattended runs a `p3` is simply last in the queue. An issue that really waits for a trigger is `blocked`, with the Waiting line.
2. **Gate the open issues.** Give an agent the prompt in [`templates/gate-prompt.md`](templates/gate-prompt.md), in the repo's checkout. Ask for a dry run first if you want to read the gates before they are set. After this, agents keep the gates up as part of the tracking rules.
3. **Re-run `scheduler/install.sh`** on the devbox, once, for the dispatch timer. The first unattended runs start on the next workday night. `node ~/projects/agent-tracking/dispatch/dispatch.mjs` prints what they would start.

## Changing the kit

- **The brief and the unattended runs** (`brief/`, `dispatch/`, `scheduler/`) run from this checkout on the devbox: a change lands with `git pull`; re-run `scheduler/install.sh` when a unit changes.
- **Scripts** (`jira-sync/`): every project runs them from the `v1` tag, so a change reaches all projects once the tag moves:

  ```bash
  node --test && git push && git tag -f v1 && git push -f origin v1
  ```

  A breaking change (new required inputs, renamed secrets) goes to `v2`, and each project moves when it re-installs.
- **Templates** (the workflows, the AGENTS.md block): re-run `node install.mjs $DIR` in each project and commit the result. The project's own "Work tracking in this repo" section is never overwritten, and neither is the section at the start of a shared repo's `AGENTS.md`.

## Troubleshooting

- **Issue events don't sync:** `JIRA_PROJECT_KEY` is not set on the repo. In a shared repo, the issue is not assigned to the login in `JIRA_MIRROR_ASSIGNEE` (the run's log says `skipped`).
- **`no transition to "Blocked"`:** the Jira workflow lacks the status, or has no transition to it. See step 1.
- **`Jira refused the priority field`:** Priority is not on that issue type's layout. The sync carries on without it.
- **A duplicate Jira issue:** each GitHub issue gets a `Mirrored to Jira as KEY` comment, and the sync follows it. Deleting that comment makes the next event create a second issue.
- **An issue is still open after its pull request was merged:** GitHub did not close it (the merge was not into the default branch, or the issue is in another repo). The kit closes it at the next brief, digest or night run, when it is assigned to you and the pull request says `Fixes`. `node dispatch/dispatch.mjs` lists what it would close.
- **The brief says nothing is yours, or no run starts:** the issues are assigned to nobody. See [Assigning the work in a project that is already installed](#assigning-the-work-in-a-project-that-is-already-installed).
- **No brief one day:** see [HOW-IT-WORKS.md → When the brief doesn't arrive](HOW-IT-WORKS.md#when-the-brief-doesnt-arrive). There is none at the weekend.
- **An unattended run failed:** the Telegram alert has the log lines, and the issue has a comment saying where its session is (a workspace in Orca, or a resume command). The issue is `gate:manual` now. To let it run again, set it back to `gate:auto` and remove what the run worked in: the workspace `auto-<issue>` in Orca, or with `orca off`, in the repo's checkout, `git worktree remove --force ~/.local/share/agent-tracking/worktrees/<repo>/<issue> && git branch -D auto/<issue>`.
- **"Orca is not running on this machine, so nothing was started":** Orca's server on the devbox is down, usually after a reboot. Open the Orca app and connect to the devbox; the runs start again the next night, or now with `node dispatch/dispatch.mjs --run`.
- **An org blocks the action:** the org's Actions settings must allow actions from `BohdanMoroz11/agent-tracking`, or all actions.
