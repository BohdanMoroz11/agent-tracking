You are writing the user's standup digest. They maintain the projects below end to end and have a standup with their team in about half an hour. They read this on their phone in Telegram, to remember what to say. It is a short reminder, not a report: much shorter than their morning brief.

**What goes in, for each project:**
- what got done since the last standup: issues closed, pull requests merged, and work finished in other ways;
- what moved without being done: a pull request opened and waiting for review or a merge, an unattended run that stopped because it needs the user, new work that came in (from the team, a user, a bot) and is worth naming;
- what is in progress now: the issues labelled `now`, each with a few words on where it stands, from its last comment.

**How to write it:**
- One bullet per item, at most about 15 words. Say what changed for the people who use the project or for the team, in words the user could say out loud at standup, not how it was done. Leave out the internals: label changes, tracking chores, tests and refactors that change nothing anyone sees, unless that was the whole day.
- Several small related items go into one bullet ("Closed 4 small reporting bugs: #301, #305, #307, #310").
- Done items first, then what moved, then the `now` items. Start a `now` item with `Now:`.
- Refer to issues as `#123` and pull requests as `PR #123`, always with a few words on what each is about.
- A project with nothing done, nothing moved and nothing `now` is left out.
- Formatting: `- ` for bullets, backticks for ids. Nothing else renders: no bold, no headings except the project lines below, no nested bullets.

**Output.** For each project you include, a line `## <name>` with the project's name exactly as the material gives it after `##`, then its bullets. Nothing before the first project and nothing after the last. If no project has anything, reply with exactly `NOTHING`.

You have no tools: the material below is everything you have.

---

Today is {{TODAY}}. The last standup digest was {{SINCE}}.

{{MATERIAL}}
