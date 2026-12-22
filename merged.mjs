// What a merge leaves undone, for the brief, the standup digest and the unattended runs.
//
// GitHub closes the issue a pull request names (`Fixes #12`) only when the pull request
// is merged into the repo's default branch, and an issue of another repo only when
// whoever merges may close it. In a repo whose changes go into a staging branch first,
// or when somebody else merges a pull request for an issue elsewhere, the user's
// finished issue would stay open: in every list, and in the queue of the night runs.
// closeLeftOpen() closes those. It is done with the user's own token, on the devbox.
//
// `io` is how GitHub is reached: { get(path), all(path), send(method, path, body) }.
const DAY = 24 * 60 * 60 * 1000;
// How far back a merged pull request is still looked at for an issue it left open.
export const CLOSE_WINDOW_DAYS = 14;

const KEYWORD = String.raw`\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)[: ]+`;
const CLOSES = new RegExp(`${KEYWORD}(?:([\\w.-]+/[\\w.-]+)?#(\\d+)\\b|https://github\\.com/([\\w.-]+/[\\w.-]+)/issues/(\\d+)\\b)`, 'gi');

// The issues a pull request says it closes, the way GitHub reads it: `Fixes #12`,
// `Closes owner/repo#12`, `Resolves <the issue's URL>`. `Refs` closes nothing.
export function closingRefs(body, repo) {
  const found = new Map();
  for (const m of (body ?? '').replace(/<!--[\s\S]*?-->/g, '').matchAll(CLOSES)) {
    const ref = { repo: m[1] ?? m[3] ?? repo, number: Number(m[2] ?? m[4]) };
    found.set(`${ref.repo.toLowerCase()}#${ref.number}`, ref);
  }
  return [...found.values()];
}

// The user's pull requests in the repo that were merged since `since`.
async function mergedBy(io, repo, me, since) {
  const pulls = await io.get(`/repos/${repo}/pulls?state=closed&sort=updated&direction=desc&per_page=100`);
  return pulls.filter(p => p.merged_at && p.user?.login === me && Date.parse(p.merged_at) >= since);
}

// GitHub's answer for a thing that is not there, as the reads report it.
const missing = e => { if (/→ (404|410):/.test(e.message)) return null; throw e; };

// Is the branch another open pull request's own? What was merged into it is then part
// of work that is not finished: its issue waits for that pull request.
function openPullsOf(io, repo) {
  const known = new Map();
  return async branch => {
    if (!known.has(branch)) known.set(branch, (await io.get(`/repos/${repo}/pulls?state=open&head=${repo.split('/')[0]}:${encodeURIComponent(branch)}&per_page=1`)).length > 0);
    return known.get(branch);
  };
}

const pullRef = (repo, issueRepo, number) => (repo === issueRepo ? `#${number}` : `${repo}#${number}`);

// Closes the user's issues that a merged pull request of theirs says it fixes and
// GitHub left open. Only issues of the project's own repos, and only ones assigned to
// the user. An issue that was closed after the merge and is open again was reopened by
// somebody, for a reason (the change did not hold up): it is left open. So is the issue
// of a pull request that was merged into another open pull request's branch, until that
// one is merged.
// Returns what was closed (or, with `dry`, what would be).
export async function closeLeftOpen({ io, project, me, now, dry = false }) {
  const repos = project.repos.map(r => r.repo);
  const closed = [];
  for (const repo of repos) {
    const pulls = await mergedBy(io, repo, me, now.getTime() - CLOSE_WINDOW_DAYS * DAY);
    if (!pulls.length) continue;
    const main = (await io.get(`/repos/${repo}`)).default_branch;
    const held = openPullsOf(io, repo);
    for (const pull of pulls) {
      if (pull.base.ref !== main && (await held(pull.base.ref))) continue;
      for (const ref of closingRefs(pull.body, repo)) {
        const target = repos.find(r => r.toLowerCase() === ref.repo.toLowerCase());
        if (!target) continue;
        const path = `/repos/${target}/issues/${ref.number}`;
        const issue = await io.get(path).catch(missing);
        if (!issue || issue.pull_request || issue.state !== 'open') continue;
        if (!(issue.assignees ?? []).some(a => a.login === me)) continue;
        const events = await io.all(`${path}/events`);
        if (events.some(e => e.event === 'closed' && e.created_at >= pull.merged_at)) continue;
        closed.push({ repo: target, number: issue.number, title: issue.title, pull: { repo, number: pull.number, base: pull.base.ref } });
        if (dry) continue;
        await io.send('POST', `${path}/comments`, {
          body: `Closed: pull request ${pullRef(repo, target, pull.number)}, which says it fixes this, was merged into \`${pull.base.ref}\` on ${pull.merged_at.slice(0, 10)}. GitHub closes an issue by itself only for a merge into the default branch by someone who may close the issue, so agent-tracking closed it. Reopen it if the change does not hold up.`,
        });
        await io.send('PATCH', path, { state: 'closed', state_reason: 'completed' });
      }
    }
  }
  return closed;
}
