<!-- agent-tracking:start — managed by https://github.com/BohdanMoroz11/agent-tracking; change it there and re-run install -->

## Work tracking

Work is tracked as GitHub issues in this repo. Keep them right without being asked: the user should never have to remind you. The issues feed a Jira mirror the team reads and a morning brief the user reads, so a wrong label or a stale issue shows up in both.

**Labels.** Every open issue has:

- **one type:** `bug`, `feature`, `refactor`, `ops` (config, accounts, customer requests, infrastructure) or `investigation` (find out why; it ends in a finding or a new issue);
- **one priority,** set when it is opened: `p1`, `p2` or `p3`, as defined for this repo in **Work tracking in this repo** below. It says how much the issue matters, not when it gets done;
- **one gate,** once the work is scoped: `gate:auto`, `gate:input` or `gate:design`. It says how much the user has to put in before work can start (see **Gate** below). An issue nobody has scoped yet has none. Like the priority, it moves when the picture changes;
- **at most one state:**
  - `now`: in progress, for as long as the user is on it, which can be days or many sessions; including chasing someone outside (add the Waiting line);
  - `blocked`: parked until someone outside acts or time passes (a fix that needs a week of data to confirm), and nobody is chasing it;
  - no state: not started. A `p3` with no state is the backlog: written down so it is not only remembered.

A `p1` always has a state.

**Gate.** The gate says how much of the user's attention an issue needs before work starts. It does not follow from priority: a `p1` bug with a clear repro and one obvious fix is `gate:auto`, and a `p3` feature that could be built three ways is `gate:design`.

- `gate:auto`: nothing. All three hold: done can be checked without the user (a repro, a failing test, a number to measure); there is one obvious way to do it, with no design or product choice in it; and the change is easy to undo and stays out of migrations, auth, billing, infrastructure config and the critical areas listed in **Work tracking in this repo**.
- `gate:input`: the work is clear except for a few decisions or facts only the user has. The body lists them under `**Open decisions:**`, each one answerable in a line.
- `gate:design`: there is more than one reasonable way to do it, it touches a critical area, or it is big enough to span several PRs. It needs a design doc the user agrees to before any code.

You set the gate; the user does not sort issues into gates. Set it once you have the full picture: you have read the code the work touches and know how it would be done. That is when you open the issue only if you already know that much. Otherwise leave it without a gate, and the session that scopes it sets one before any code is written. Do not guess a gate to fill the slot: no gate means not scoped yet, which is true. When two fit, take the stricter. End the body with `**Gate:** <one line on why>`.

An `investigation` has a gate for the investigation itself. It is usually `gate:auto`, since finding out why changes nothing and rarely needs the user; it is `gate:input` when it needs facts or access only the user has. What it finds is new work with a gate of its own: set it on the issue the investigation opens, or on the investigation itself when it is retyped into the fix.

The gate moves when what you know about the work changes, the same way a `p3` can turn out to be a `p1`: a fix that looked obvious touches a critical area, an investigation becomes a design question. That is normal, not a mistake. Change the label and comment `gate: auto → design: <why>`, so the issue shows how it got there. It does not move because the user gave what it asked for: answering the open decisions does not turn `gate:input` into `gate:auto`, because the gate says what the work needed, not what it still needs. It stays on the issue when it closes.

The gate changes nothing yet about how work starts: the user still starts every issue, and none runs on its own. It is recorded so it can be compared with what the issues turned out to need.

**Waiting.** An issue that waits on someone or on time, whether `now` or `blocked`, starts its body with `**Waiting on:** <who or what> · **Recheck:** YYYY-MM-DD`. The morning brief checks it when the date comes.

**Open an issue** for:

- work that will not finish in this session;
- anything you find outside the current task. Do not fix it silently, and do not leave it only in chat;
- anything waiting on someone else, or on time;
- anything the user asks you to note, in whatever form they give it;
- a change a teammate would notice (a feature, a fix, a customer request, an ops action), even when it starts and ships in this session: open it, and let the PR close it. Chores, docs, CI and refactors with no visible effect need no issue.

Before opening one, search the open and closed issues (`gh issue list --search`), and comment on or reopen a match instead of duplicating it. An issue body says what, gives the evidence (numbers, ids, the query, the customer's words) and says when it is done. Reasoning too long for an issue goes in a design doc, linked from the issue.

**While working:** set `now` on the issue you start, replacing any other state. A PR body says `Fixes #N` when it completes the issue and `Refs #N` when it is partial. New facts that change an issue go in a comment on it.

**Bigger work** stays one issue, with its steps as a checklist in the body, even across several PRs and sessions. Split it into GitHub sub-issues under a parent only when the user asks for that structure (you may suggest it). A parent says when it is done and closes when its sub-issues are closed. To link one: `gh api repos/{owner}/{repo}/issues/<parent>/sub_issues -F sub_issue_id=$(gh api repos/{owner}/{repo}/issues/<child> --jq .id)`.

**A fix that needs time or data to prove** (a week of traffic, a few nightly runs) still closes when it ships. Label the closed issue `verify` and start its body with `**Verify:** <what to measure and the expected result> · **On:** <date, counted from the deploy>`. On that date the morning brief measures it, and so can any session that touches it: if it held, remove `verify` and comment the numbers; if not, reopen the issue with the numbers. A check that should hold forever belongs in the monitoring, not in an issue.

**Finish what you start.** The issues in your scope (the ones you opened, worked on, or were pointed to) are yours to get closed, not only to report on. When the next step is one you can take (deploy after the user merges, run the check, set `verify`, close the issue), take it instead of listing it. When you stop with one still open, say in your reply what it needs to close and who has to act; if that is the user, exactly what you need from them (a merge, a decision, context, a permission). If it needs nothing from the user, keep going instead of stopping. Before you stop, comment on each issue you touched with what changed and what is left, and correct its labels.

**Closing.** An issue closes when its work ships, or as not planned with a comment `not now: <why>`. Closing clears its state label and Waiting line on its own. Closed issues stay searchable; reopen one if it comes back.

**No status in the repo.** No to-do lists, backlogs, status tables or "next steps" in docs or anywhere else in the repo: that is what issues are for. Docs describe how things are and why; a design doc links its issue instead of tracking its own progress.

**Overview.** When the user asks what is going on, read the issues (`gh issue list --label now`, `--label blocked`) rather than any doc.

**Jira mirrors GitHub** one way (`.github/workflows/tracking-jira-sync.yml`). Work only in GitHub; edits made in Jira are overwritten.

## Working with the user

When the user disagrees with something you proposed, or says they are not sure, that is feedback to work through with them, not an instruction to drop it. Revise it to answer the objection, or ask; drop it only when they say so.

<!-- agent-tracking:end -->
