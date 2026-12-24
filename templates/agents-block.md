<!-- agent-tracking:start — managed by https://github.com/BohdanMoroz11/agent-tracking; change it there and re-run install -->

## Work tracking

Work is tracked as GitHub issues in this repo. Keep them right without being asked: the user should never have to remind you. The issues feed a Jira mirror the team reads and a morning brief the user reads, so a wrong label or a stale issue shows up in both.

**Whose issues.** The user's work is the issues assigned to them. The morning brief, the standup digest and the scheduled runs read those and nothing else, so an issue of theirs with no assignee is lost to all three. Assign every issue you open to the user (`gh issue create --assignee @me`: your session runs under their GitHub account), and assign one that has nobody when you start on it or the user points you to it. An issue assigned to someone else is theirs: leave its labels, its state and its body alone. Everything below is about the user's issues.

**Labels.** Every open issue has:

- **one type:** `bug`, `feature`, `refactor`, `ops` (config, accounts, customer requests, infrastructure) or `investigation` (find out why; it ends in a finding or a new issue);
- **one priority,** set when it is opened: `p1`, `p2` or `p3`, as defined for this repo in **Work tracking in this repo** below. It says how much the issue matters, not when it gets done;
- **one gate,** unless it is `now`: `gate:auto` or `gate:manual`. It says how the issue starts: on its own, or by the user (see **Gate** below). Set it when you open the issue. One you start on right away needs none while it is `now`;
- **at most one state:**
  - `now`: in progress, for as long as someone is on it, which can be days or many sessions: the user, or an unattended run until its pull request is merged. It includes chasing someone outside (add the Waiting line);
  - `blocked`: parked until someone outside acts or time passes (a fix that needs a week of data to confirm), and nobody is chasing it;
  - no state: not started. A `p3` with no state is the backlog: written down so it is not only remembered.

A `p1` always has a state.

**Gate.** Some issues can be done without the user, and those are started for them: on workday nights a scheduled run picks up the user's `gate:auto` issues and opens a pull request for each, with nobody watching. The gate says which issues those are. It describes the issue's next step, and it is separate from the priority, from the size of the work and from how sensitive the code is.

- `gate:auto`: what to do is clear from the issue, and an agent can take it from here to a pull request or a finding with no decision from the user. A confirmed bug with a clear fix is `gate:auto` wherever it sits, auth and money included, because the user reviews every pull request. A small choice the user would accept either way is the agent's to make and to list in the pull request. Finding out why (an `investigation`, or a bug whose cause is not known yet) is `gate:auto` when it only reads.
- `gate:manual`: the user starts it. A decision is left that changes what gets built, it needs a design, it means changing production directly and not through a pull request, the work is the user's own or another team's, or the issue is too vague or out of date to work from.

Set the gate when you open an issue you are not starting on, something you found along the way included. One question decides it: is it clear from the issue what is wanted and when it is done, with no decision of the user's left? If yes, it is `gate:auto`, even when the cause still has to be found or you have not read the code: finding out is the run's work, and a run that meets a real decision stops and sets `gate:manual` itself. If no, or you cannot tell, it is `gate:manual`. An open issue with neither `now` nor a gate is one nobody will start, so do not leave one, and set the gate on any you come across.

An unattended run has only the issue to go on, so make the body true before you set `gate:auto`: fold in what the comments decided, drop what no longer holds, say when it is done, and mark a proposal of yours as a proposal (a decision carries who made it and when).

Whether an issue can start yet is not its gate. One that waits on a date, on another issue or on someone is `blocked` with the Waiting line, whatever its gate, and the scheduled run skips `blocked` and `now`.

While an issue is `now`, someone is on it, and nobody else changes its gate. The session that lets go of it sets the gate: when you take `now` off an issue that stays open, set the gate for what is left. When you change a gate, comment `gate: auto → manual: <why>`, so the issue shows how it got there.

**Waiting.** An issue that waits on someone or on time, whether `now` or `blocked`, starts its body with `**Waiting on:** <who or what> · **Recheck:** YYYY-MM-DD`. The morning brief checks it when the date comes.

**Open an issue** for:

- work that will not finish in this session;
- anything you find outside the current task. Do not fix it silently, and do not leave it only in chat;
- anything waiting on someone else, or on time;
- anything the user asks you to note, in whatever form they give it;
- a change a teammate would notice (a feature, a fix, a customer request, an ops action), even when it starts and ships in this session: open it, and let the PR close it. Chores, docs, CI and refactors with no visible effect need no issue.

Before opening one, search the open and closed issues (`gh issue list --search`), and comment on or reopen a match instead of duplicating it. An issue body says what, gives the evidence (numbers, ids, the query, the customer's words) and says when it is done. Reasoning too long for an issue goes in a design doc, linked from the issue.

**While working:** set `now` on the issue you start, replacing any other state. New facts that change an issue go in a comment on it.

**A pull request** says in its first line where it leaves the issue, before anything else: `Fixes #N: completes the issue.` or `Refs #N: covers <what>; left: <what, and whose it is>`. Nobody should have to read to the end to learn that something is left. Leaving the issue open is fine when it says so there. Assign every pull request you open to the user, as you do an issue (`gh pr create --assignee @me`).

It is ready for review only when it can be merged as it is: it merges into the default branch without conflicts, and its checks have run and passed. Merge the default branch into yours first if it moved, then wait for the checks and fix what fails. On GitHub the checks do not start while the pull request conflicts, so "no checks reported" means look for a conflict, not that it passed. A pull request that is not there yet is a draft, and its first line says what it waits for.

**A project in several repos.** When **Work tracking in this repo** below names other repos of the same project, the work is one project and its issues are one list, spread over those repos. An issue lives in one repo: the one that section names as the default, unless the work is clearly in another repo's code. One piece of work is one issue, even when it changes several repos. A pull request in a different repo from its issue names the issue in full, `Fixes owner/repo#N: …` or `Refs owner/repo#N: …`; in the issue's own repo it is `#N` as always. Before opening an issue, search every repo of the project (`gh issue list -R owner/repo --search`), and read all of them when the user asks what is going on.

**Bigger work** stays one issue, with its steps as a checklist in the body, even across several PRs and sessions. Split it into GitHub sub-issues under a parent only when the user asks for that structure (you may suggest it). A parent says when it is done and closes when its sub-issues are closed. To link one: `gh api repos/{owner}/{repo}/issues/<parent>/sub_issues -F sub_issue_id=$(gh api repos/{owner}/{repo}/issues/<child> --jq .id)`.

**A fix that needs time or data to prove** (a week of traffic, a few nightly runs) still closes when it ships. Label the closed issue `verify` and start its body with `**Verify:** <what to measure and the expected result> · **On:** <date, counted from the deploy>`. On that date the morning brief measures it, and so can any session that touches it: if it held, remove `verify` and comment the numbers; if not, reopen the issue with the numbers. A check that should hold forever belongs in the monitoring, not in an issue.

**Finish what you start.** The issues in your scope (the ones you opened, worked on, or were pointed to) are yours to get closed, not only to report on. When the next step is one you can take (deploy after the user merges, run the check, set `verify`, close the issue), take it instead of listing it. When you stop with one still open, say in your reply what it needs to close and who has to act; if that is the user, exactly what you need from them (a merge, a decision, context, a permission). If it needs nothing from the user, keep going instead of stopping. Before you stop, comment on each issue you touched with what changed and what is left, and correct its labels.

**Closing.** An issue closes when its work ships, or as not planned with a comment `not now: <why>`. GitHub closes the issue a merged pull request fixes only when the merge is into the default branch and the one who merges may close the issue. When it does not (the repo merges into another branch first, or the issue is in another repo), leave it: the kit closes it within hours, at the next brief, digest or night run. Closing clears its state label and Waiting line on its own. Closed issues stay searchable; reopen one if it comes back.

**No status in the repo.** No to-do lists, backlogs, status tables or "next steps" in docs or anywhere else in the repo: that is what issues are for. Docs describe how things are and why; a design doc links its issue instead of tracking its own progress.

**Overview.** When the user asks what is going on, read the issues (`gh issue list --assignee @me --label now`, `--label blocked`) rather than any doc.

**Jira mirrors GitHub** one way, from the user's machine, within minutes. Work only in GitHub; edits made in Jira are overwritten.

## Working with the user

When the user disagrees with something you proposed, or says they are not sure, that is feedback to work through with them, not an instruction to drop it. Revise it to answer the objection, or ask; drop it only when they say so.

<!-- agent-tracking:end -->
