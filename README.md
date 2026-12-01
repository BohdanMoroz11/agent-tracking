# agent-tracking

Work tracking for repos where AI agents do most of the work and one person maintains them.

- **GitHub issues are the only tracker.** Every kind of work, not just bugs, with a small label set: a type, a priority (`p1`–`p3`), a gate (how much the maintainer has to put in before work starts), and at most one state (`now`, `blocked`). An issue that waits on someone starts with `**Waiting on:** … · **Recheck:** YYYY-MM-DD`.
- **Agents keep it up,** following rules installed into each repo's `AGENTS.md`, which works with any agent. They open an issue for what they can't finish or find along the way, and get the issues they start closed: they take the next step themselves, or say what it needs and from whom. Closing clears an issue's state on its own.
- **Jira mirrors GitHub one way,** so the team can see the work. One Jira project per repo.
- **A morning brief** on Telegram, 08:00 Kyiv, from a timer on the devbox. A Claude session per active repo runs the checks that came due (verifies, rechecks) against production, then writes a few lines on what matters today: what waits on you, the check results, what has looked off for a while. Each section ends with the session id, so `claude --resume` picks up its context. Quiet repos are skipped.
- **Docs hold no status.** Nothing depends on anyone remembering to update a file.

How the pieces fit, and what to check when something breaks: [HOW-IT-WORKS.md](HOW-IT-WORKS.md). Adding a project: [RUNBOOK.md](RUNBOOK.md).

## The workflow it is built for

One maintainer runs several projects end to end, and agents write nearly all of the code. The maintainer's work is filtering, at two gates:

- **The in gate is the issue:** what the work is, and what the agent is going to do about it. This is the gate that matters. Current models implement a correctly stated task well. The expensive failure is a task that was stated or planned wrong and then built exactly as planned.
- **The out gate is the PR.** It comes second. The tests are what keeps a broken change out of production, and the maintainer reads closely only the work that calls for it. Nobody can review every PR at this volume, and for most of them it would be wasted time.

Missing context is rarely what goes wrong at the in gate: when an agent lacks it, it interviews the maintainer until they agree. What goes wrong is the plan: a wrong or roundabout path, more built than was asked for, a requirement half covered or left out, a concern not answered.

A day starts with the morning brief. The maintainer picks issues from it and has agents open new ones (user requests, things the team asks for, ideas), and what is not picked comes back on a later day. Each task gets its own worktree, and several Claude Code and Codex sessions run in parallel across the projects. Some tasks are one prompt. Small issues go out as a batch to subagents. Bigger work runs for days over several PRs, with a design doc and close review. Stale issues are cleaned out every couple of weeks.

The issues and the brief keep the agents and the maintainer from losing the thread across days and sessions. They do not make the maintainer's attention go further, and every issue passes the in gate, so that attention is the limit on how much gets done. The gate label is the first step on that: it records how much of it an issue needs before work starts.

| Gate | Before work starts, the issue needs | When |
| --- | --- | --- |
| `gate:auto` | nothing | done can be checked without the maintainer, there is one obvious way to do it, and the change is easy to undo and away from critical areas |
| `gate:input` | a few answers | the work is clear except for decisions or facts only the maintainer has |
| `gate:design` | a design doc the maintainer agrees to | more than one reasonable way to do it, a critical area, or work that spans several PRs |

The gate is not the priority: a `p1` bug with a clear repro and one obvious fix is `gate:auto`, and a `p3` feature that could be built three ways is `gate:design`. Agents set it, since a maintainer who sorts issues into gates is doing the in gate again. They set it once they have the full picture of the work, which is often later than when the issue is opened: an issue with no gate has not been scoped yet. An investigation has a gate of its own, usually `gate:auto`, and the work it finds gets a new one. Like the priority, the gate moves when the picture changes, and the agent that moves it comments why. For now it is only recorded: the maintainer still starts every issue, and the labels and those comments are there to be compared with what the issues turned out to need.

| Path | What |
| --- | --- |
| `jira-sync/` | Composite action: the Jira mirror (`event`, `backfill`, `discover`) |
| `brief/` | The morning brief: gathers each repo's material, runs a Claude session on it, sends one Telegram message (`prompt.md` is what the session is told) |
| `digest/` | The label-and-date summary the brief uses for its facts and as its fallback; `--print` locally for a quick overview |
| `scheduler/` | The devbox timer that runs the brief at 08:00 Kyiv (`install.sh`) |
| `templates/workflows/` | The workflows `install.mjs` copies into a project: Jira sync, cleanup on close, and a non-blocking PR issue-link check |
| `templates/agents-block.md` | The shared rules, kept between markers in each project's `AGENTS.md` |
| `templates/agents-project.md` | Stub for the project's own section: Jira key, priority wording, critical areas, extra labels |
| `templates/migration-prompt.md` | Prompt for moving a repo's doc-based tracking into issues |
| `install.mjs`, `labels.sh`, `labels.tsv` | Install or update a project; create its labels |

Tests: `node --test`.

## License

[MIT](LICENSE), copyright Bohdan Moroz.
