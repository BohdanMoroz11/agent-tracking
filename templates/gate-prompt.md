Set a gate on every open issue in this repo. Read **Gate** in the "Work tracking" section of AGENTS.md first: it defines `gate:auto` and `gate:manual`. A `gate:auto` issue will be started at night by an unattended run that has only the issue to go on, so the work here is as much making each issue true as labelling it.

If the user asked for a dry run, change nothing on GitHub: do steps 1 and 2 in your head and give the report in step 5.

Skip every issue labelled `now`: someone is on it, and they set its gate when they let go.

For each other open issue:

1. **Read it with its comments, and check it against today.** Check what it claims against the code as it is now, and against production (read only) when that is how you would confirm it. Bodies here can be months old.

2. **Decide the gate** as AGENTS.md defines it. The gate is about the next step and nothing else: not the priority, not the size, not how sensitive the code is. When a small choice is left that the user would accept either way, that is still `gate:auto`. When you cannot tell whether the user would care, it is `gate:manual`.

3. **Make the body true,** for an issue you set to `gate:auto`: fold in what the comments decided, drop what no longer holds, fix references that moved, say when it is done if it does not, and mark an agent's proposal as a proposal. Do not invent a decision: one the user has not made makes the issue `gate:manual`. Leave a `gate:manual` body alone unless it is plainly wrong.

4. **Set the labels.** Add the gate. If the issue cannot start yet (it waits on a date, on another issue, on someone) and says so only in prose, also set `blocked` and the `**Waiting on:** … · **Recheck:** YYYY-MM-DD` line. Close an issue only when the code or production shows it is done, with the evidence in a comment.

5. **Report to the user,** in your reply, one line per issue: number, a few words of title, the gate, and why in a few words. Then list separately:
   - the issues whose bodies you rewrote;
   - the ones you set `blocked`, and the ones you closed;
   - the ones you would close or merge into another but did not, and why;
   - the gates you were least sure of.

Then stop. Start none of the work.
