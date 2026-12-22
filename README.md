# agent-tracking

Work tracking for repos where AI agents do most of the work and one person maintains them.

- **GitHub issues are the only tracker.** Every kind of work, not just bugs, with a small label set: a type, a priority (`p1`–`p3`), a gate (`gate:auto` or `gate:manual`: whether the issue starts on its own or the maintainer starts it), and at most one state (`now`, `blocked`). An issue that waits on someone starts with `**Waiting on:** … · **Recheck:** YYYY-MM-DD`.
- **Your work is what is assigned to you.** In every repo the maintainer's work is the issues assigned to them and the pull requests they opened, so the same rules hold in a repo of their own and in one they share with other people. Agents assign every issue they open.
- **Agents keep it up,** following rules installed into each repo's `AGENTS.md`, which works with any agent. They open an issue for what they can't finish or find along the way, and get the issues they start closed: they take the next step themselves, or say what it needs and from whom. Closing clears an issue's state on its own.
- **Unattended runs** on workday nights, from a timer on the devbox. Each of the maintainer's `gate:auto` issues, up to a daily limit per project, gets a worktree and a Claude session that takes it to a pull request (in [Orca](https://github.com/stablyai/orca), when the maintainer works there, so the runs sit on the same board as their own sessions). Nothing is merged or deployed without the maintainer.
- **Jira mirrors GitHub one way,** so the team can see the work. It runs on the devbox every few minutes, the same way for every project, so no repo holds a workflow or a secret for it. One Jira project per project: the repos of a project of several repos mirror into the same one, and every Jira issue names its repo.
- **A morning brief** on Telegram, 08:00 Kyiv on workdays (the times are the settings file's), from the same devbox. A Claude session per active project runs the checks that came due (verifies, rechecks) against production, then writes a few lines on what matters today: what waits on you, what ran overnight, the check results, what has looked off for a while, and at the end two or three lines on what other people did in the same repo. Each session stays open to carry on with: as a tab in Orca, or through the `claude --resume` command its section ends with. Quiet projects are skipped.
- **A standup digest** on Telegram, 15:30 Kyiv on workdays, before the maintainer's standup: a few bullets per project on what the maintainer got done since the last one and what is `now`, written by one Claude session for all projects from the issues and pull requests.
- **A project can be several repos.** A product whose frontend and backend are separate repos is one project: one section in the brief and the digest, one daily limit for the runs. Its issues stay in the repo where the work is, and a pull request in another repo names the issue in full (`Fixes owner/repo#12`).
- **Docs hold no status.** Nothing depends on anyone remembering to update a file.

How the pieces fit, and what to check when something breaks: [HOW-IT-WORKS.md](HOW-IT-WORKS.md). Adding a project: [RUNBOOK.md](RUNBOOK.md).

## The workflow it is built for

One maintainer runs several projects end to end, and agents write nearly all of the code. The maintainer's work is filtering, at two gates:

- **The in gate is the issue:** what the work is and what the agent is going to do about it, settled before the agent starts. This is the gate that matters, and the one that takes the time. Current models implement a correctly stated task well, so the expensive failure is a task that was stated or planned wrong and then built exactly as planned.
- **The out gate is the pull request:** review, merge, deploy. It matters less with every model generation, because the quality of the implementation is rarely what goes wrong now. The tests keep a broken change out of production, and the maintainer reads closely only the work that calls for it. Every change still passes through it.

A day starts with the morning brief. The maintainer picks issues from it and brings new work (user requests, things the team asks for, ideas), and what is not picked comes back on a later day. Stale issues are cleaned out every couple of weeks.

Most work goes through the in gate in a conversation. The maintainer opens a worktree, starts a session, and goes through one or a few issues in it, or describes new work, and the agent interviews them until the task is right. Several Claude Code and Codex sessions run in parallel across the projects. Some tasks are one prompt, small issues go out as a batch to subagents, and bigger work runs for days over several pull requests, with a design doc and close review. In the issue history this shows as issues whose work starts minutes after they are opened: the gate was passed in the chat.

The rest are issues that sit: found by an agent along the way, filed by an audit, noted for later. Every one of them waits for the same thing, the maintainer's attention to start it, and that attention is the limit on how much gets done. A one-hour fix can wait a month behind work that needs thinking. Many of those issues need no thinking at all, and the gate label is how they stop waiting:

| Gate | How it starts | When |
| --- | --- | --- |
| `gate:auto` | on its own: an unattended run takes it to a pull request | what to do is clear from the issue, and no decision is left that the maintainer would care about |
| `gate:manual` | the maintainer starts it, in a session | a decision that changes what gets built, a design, a direct change to production, work that is the maintainer's own or another team's, or an issue too vague to work from |

- **The gate is about the next step, and only about whether it needs the maintainer.** It is not the priority, the size of the work, or how sensitive the code is. A confirmed bug with one clear fix in the auth code is `gate:auto`: skipping the in gate does not skip the out gate, where every pull request is still reviewed. A little ambiguity is fine for the same reason. The agent makes the small call, lists it in the pull request, and a wrong one costs a rejected pull request.
- **Agents set it,** when they open an issue, by one question: is it clear what is wanted and when it is done, with no decision of the maintainer's left? An unknown cause does not make it `gate:manual`; finding out is the run's work. They make the issue's body true first, because an unattended run has only the issue to go on. A maintainer who sorts issues into gates is doing the in gate again.
- **Every open issue is `now` or has a gate.** One that is worked from the moment it is opened needs no gate. One with neither is started by nobody, so the brief lists it until it has one.
- **It moves.** An investigation is usually `gate:auto`, and what it finds may not be: a run that hits a real decision stops, writes down what it found and what it needs, and sets `gate:manual`. A session that answered the open question sets `gate:auto`. While an issue is `now` its gate is left alone, and whoever lets go of it sets the gate for what is left.

**The unattended runs** are the in gate skipped. At 02:00 Kyiv on workdays (or the settings file's `runs-at`) a timer takes the maintainer's `gate:auto` issues that are not `now` or `blocked`, project by project in the order the maintainer gave them, then by priority and age, up to a daily limit for each project, and gives each a fresh worktree and a Claude session. The model, the limits, the start time and the order of the projects are in one settings file, `~/.config/agent-tracking/config`. The session checks the issue against today's code first, then works it up to a pull request. It never merges, never deploys, and treats production as read only. The morning brief lists what ran, with the model, cost and time of each run: the pull requests waiting for a merge, and the runs that stopped, each with the command that resumes its session.

### Not built yet

- **A gate between the two,** for issues that are clear except for a few answers only the maintainer has. An agent would scope the issue alone and write the questions into it, each answerable in a line; the maintainer would answer a batch of them in one sitting, with no worktree; the issue would then be `gate:auto`. It was left out because it adds a way of working of its own, and the first goal is to get the clear issues started. Today such an issue is `gate:manual`.
- **The out gate.** A review by an agent on every pull request, so that the maintainer's own reading goes where the review points.
- **After the merge of an unattended run.** Its session is gone by then, so nothing follows the change into production. A fix that needs proof gets its `verify` line before the merge, and the brief measures it.

| Path | What |
| --- | --- |
| `jira-sync/` | The Jira mirror: run on the devbox by a timer, it copies the user's issues that changed since its last pass (`--dry`, `--all`, `--check`) |
| `brief/` | The morning brief: gathers each project's material, runs a Claude session on it, sends one Telegram message (`prompt.md` is what the session is told) |
| `standup/` | The standup digest: gathers what every project did since the last one and what is `now`, has one Claude session write it as bullets, sends one Telegram message (`prompt.md` is what the session is told) |
| `dispatch/` | The unattended runs: picks the `gate:auto` issues, gives each a worktree and a session (`prompt.md` is what the session is told) |
| `digest/` | The label-and-date summary the brief uses for its facts and as its fallback; `--print` locally for a quick overview |
| `scheduler/` | The devbox timers, all on workdays at the settings file's times: the unattended runs, the brief and the standup digest (`install.sh`), and `config.example`, the settings file they read |
| `config.mjs` | Reads the settings file: the times, the models, the limits of the runs, the projects in priority order, each one repo or several |
| `merged.mjs` | Closes the issues that a merged pull request fixes and GitHub left open: a merge into another branch than the default one, or for an issue in another repo |
| `orca.mjs` | Orca from the command line: a workspace for each run, and finished sessions left as tabs |
| `templates/workflows/` | The workflows `install.mjs` copies into a project: cleanup on close, and a non-blocking PR issue-link check |
| `templates/agents-block.md` | The shared rules, kept between markers in each project's `AGENTS.md` |
| `templates/agents-project.md` | Stub for the project's own section: Jira key, priority wording, extra labels, the project's other repos |
| `templates/agents-shared.md`, `templates/agents-pointer.md` | For a repo shared with other people (`install.mjs --rules-file`): the start of the rules' own file, and the section at the start of `AGENTS.md` that points to it |
| `templates/migration-prompt.md` | Prompt for moving a repo's doc-based tracking into issues |
| `templates/gate-prompt.md` | Prompt for setting a gate on every open issue, when gates are turned on in a project |
| `install.mjs`, `labels.sh`, `labels.tsv` | Install or update a project; create its labels |

Tests: `node --test`.

## License

[MIT](LICENSE), copyright Bohdan Moroz.
