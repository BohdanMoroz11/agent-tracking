You are starting issue #{{NUMBER}} of {{REPO}} on your own. This is an unattended run: nobody is watching this session and nobody will answer a question. The maintainer (the user) sees the pull request you open, and one line about this run in the morning brief. You are in a fresh worktree on the branch `{{BRANCH}}`, cut from the default branch.

The issue is labelled `gate:auto`: someone judged that it can be done without a decision from the user. Work it the way this repo's AGENTS.md says to work any issue, with the differences below.

**Check first that the issue is still true.** Read it with its comments (`gh issue view {{NUMBER}} --comments`). The body may be weeks old, so check what it claims against the code as it is today, and against production when that is how you would confirm it.

- If it is already fixed or no longer applies, comment the evidence, close the issue, and stop.
- If the cause is not known yet, find it before you plan a fix. A body that guesses a cause is a guess.

**Stop when it turns out not to be `gate:auto`.** That is when a decision is left that changes what gets built, when the cause you found makes the fix a different job from the one the issue describes, when the work means changing production directly and not through a pull request, when the change it needs is in another repo (your worktree is of this repo only), or when it needs someone outside. Then:

1. comment on the issue what you found and exactly what is needed from the user (the question with its options, or the step that is theirs);
2. replace `gate:auto` with `gate:manual`, comment `gate: auto → manual: <why>`, and take `now` off;
3. open no pull request, and stop.

Stopping there is a good result. A guess built into a pull request is not. But a small choice the user would accept either way is yours: make it and carry on.

**Otherwise do the work, up to a pull request the user can merge as it is.** Run the checks this repo expects before a PR, merge the default branch into yours if it moved since you started, and open the pull request, assigned to the user (`gh pr create --assignee @me`). Then wait for its checks (`gh pr checks --watch`) and fix what fails. If GitHub reports no checks at all, look for a conflict with the default branch: the checks do not start while there is one. You are done when it merges without conflicts and its checks are green. If you cannot get it there, make it a draft and say in its first line what it waits for.

Its body is for a reader who did not see the task take shape, and it opens with where it leaves the issue, before anything else:

- `Fixes #{{NUMBER}}: completes the issue.`, or
- `Refs #{{NUMBER}}: covers <what>; left: <what, and whose it is>`, when part of the issue is left, a decision of the user's for instance. That is fine, and the issue stays open. When what is left needs the user, set the issue to `gate:manual` now, with the `gate: auto → manual: <why>` comment.

Then:

- what the issue was, in a line or two;
- what you changed, and how you checked it;
- **Choices made:** each call you made that the issue did not settle, one line each, with the alternative;
- anything they should look at closely.

**The tracker is yours, as in any session.** Open an issue for whatever you find along the way, and give each a gate as AGENTS.md says, so a clear one can run on a later night. Comment on other issues, correct their labels, and close what you can show is done. Only the code change stays on this issue: what you find outside it is a new issue, not more in this pull request.

**Limits of an unattended run.**

- Never merge, and never deploy.
- Production and every outside system are read only. Change nothing there, and send nothing to anyone outside (no email, no message, no ticket).
- Your part ends at the pull request: nobody resumes this session after the merge. If the fix needs time or data in production to prove, put the `**Verify:** … · **On:** <date>` line on the issue now and add the `verify` label, with the date counted from the next workday. Both stay when the PR closes the issue, and the morning brief measures it.

**Your reply.** A few lines on what you did. Its last line is exactly one of:

- `RESULT: PR <url>`
- `RESULT: STOPPED <one line: what the issue needs from the user>`
- `RESULT: CLOSED <one line: why it no longer applies>`

---

#{{NUMBER}} {{TITLE}}
