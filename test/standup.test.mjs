import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultSince, fallback, projectMaterial, splitSections, statusComment, when } from '../standup/standup.mjs';

const TZ = 'Europe/Kyiv';
const cfg = { name: 'api', repo: 'acme/api', title: 'Acme API' };
const since = new Date('2026-12-15T13:30:00Z'); // Tue 15:30 Kyiv
const issue = (number, extra = {}) => ({ number, title: `issue ${number}`, state: 'open', labels: [], user: { login: 'pm-bot' }, body: 'body', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-16T09:00:00Z', comments: 0, ...extra });
const pr = (number, extra = {}) => issue(number, { pull_request: { merged_at: null }, ...extra });

test('with no digest before it, a digest covers the last workday', () => {
  assert.equal(when(defaultSince(new Date('2026-12-14T13:30:00Z'), TZ), TZ), 'Fri 15:30'); // Monday
  assert.equal(when(defaultSince(new Date('2026-12-16T13:30:00Z'), TZ), TZ), 'Tue 15:30');
});

test('the material says what was done, what moved and what is now', () => {
  const updated = [
    issue(1, { state: 'closed', state_reason: 'completed', closed_at: '2026-12-16T08:00:00Z', title: 'fixed export' }),
    issue(2, { state: 'closed', closed_at: '2026-12-14T08:00:00Z' }), // closed before the last digest
    issue(3, { created_at: '2026-12-16T07:00:00Z', title: 'request from the PM' }),
    pr(4, { state: 'closed', closed_at: '2026-12-16T10:00:00Z', pull_request: { merged_at: '2026-12-16T10:00:00Z' }, title: 'export fix' }),
    pr(5, { state: 'open', created_at: '2026-12-16T11:00:00Z', title: 'new report' }),
  ];
  const text = projectMaterial({
    cfg, since, updated, now: [issue(6, { title: 'billing rework', labels: [{ name: 'now' }] })],
    commits: [{ commit: { message: 'Merge pull request #4 from acme/fix' } }, { commit: { message: 'fix: export\n\nbody' } }],
    runs: [], lastComment: new Map([[1, 'Shipped in PR #4'], [6, 'Halfway: invoices done']]), asOf: '2026-12-16T13:30:00Z',
  });
  assert.match(text, /^## api\n\(acme\/api; called "Acme API"\)/);
  assert.match(text, /Issues closed:\n- #1 fixed export \[no labels\], closed as done\. Last comment: Shipped in PR #4\nIssues opened, still open:/);
  assert.doesNotMatch(text, /#2 /);
  assert.match(text, /Issues opened, still open:\n- #3 request from the PM \[no labels\], by pm-bot: body/);
  assert.match(text, /Pull requests merged \(done, nothing waits on them\):\n- PR #4 export fix: /);
  assert.match(text, /\(the only ones that wait\):\n- PR #5 new report, opened/);
  assert.match(text, /pull requests above\):\n- fix: export\n/);
  assert.match(text, /In progress \(`now`\):\n- #6 billing rework \[now\], last update 0 days ago\. Last comment: Halfway: invoices done$/);
});

test('a quiet project says so', () => {
  const text = projectMaterial({ cfg, since, updated: [], now: [], commits: [], runs: [], lastComment: new Map(), asOf: since.toISOString() });
  assert.match(text, /Nothing happened, and nothing is `now`\.$/);
});

test('the session\'s text is split per project; unknown text is kept', () => {
  const projects = [cfg, { name: 'portal', repo: 'acme/portal', title: 'Portal' }];
  const s = splitSections('## api\n- Merged PR #4\n\n## portal\n- Now: #9 login', projects);
  assert.deepEqual(s.map(x => [x.repo, x.title, x.text]), [['acme/api', 'Acme API', '- Merged PR #4'], ['acme/portal', 'Portal', '- Now: #9 login']]);
  assert.deepEqual(splitSections('- something', projects).map(x => x.text), ['- something']);
});

test('when the session fails, the plain list goes out', () => {
  const g = { since, now: [issue(6)], updated: [issue(1, { state: 'closed', closed_at: '2026-12-16T08:00:00Z' }), pr(5, { state: 'open' })] };
  assert.deepEqual(fallback([{ cfg, g }, { cfg: { ...cfg, name: 'x' }, g: { error: 'boom' } }]).map(s => s.text), [
    '- Closed #1 issue 1\n- Open PR #5 issue 5\n- Now: #6 issue 6',
    '(GitHub could not be read: boom)',
  ]);
});

// 2026-12-18: five pull requests opened by night runs were merged at noon, and the
// 15:30 digest still said they waited for a merge, from the runs' own records.
test('a night run\'s pull request that was merged since is never in the material as waiting', () => {
  const run = (issue, outcome, detail) => ({ issue, title: `issue ${issue}`, outcome, detail, started: '2026-12-16T00:10:00Z', ended: '2026-12-16T00:30:00Z', model: 'opus' });
  const updated = [
    pr(724, { state: 'closed', closed_at: '2026-12-16T10:11:00Z', pull_request: { merged_at: '2026-12-16T10:11:00Z' }, title: 'keep the standing charge' }),
    pr(97, { state: 'open', created_at: '2026-12-16T00:30:00Z', title: 'validate the body' }),
    issue(713, { state: 'closed', state_reason: 'completed', closed_at: '2026-12-16T10:11:00Z' }),
    issue(72, { labels: [{ name: 'gate:manual' }] }),
    issue(264, { state: 'closed', state_reason: 'completed', closed_at: '2026-12-16T00:20:00Z' }),
  ];
  const runs = [
    run(713, 'pr', 'https://github.com/acme/api/pull/724'),
    run(79, 'pr', 'https://github.com/acme/api/pull/97'),
    run(72, 'stopped', 'needs the tracking hashes'),
    run(264, 'closed', 'already fixed in main'),
  ];
  const text = projectMaterial({ cfg, since, updated, now: [], commits: [], runs, lastComment: new Map([[713, 'PR #724 is ready, waiting for the owner\'s merge']]), asOf: '2026-12-16T13:30:00Z' });
  assert.match(text, /Pull requests merged[^\n]*:\n- PR #724 keep the standing charge \(opened by a night run\)/);
  assert.match(text, /the only ones that wait\):\n- PR #97 validate the body \(opened by a night run\)/);
  // The runs' own records ("opened …/pull/724, waiting for the user's merge") are not in it.
  assert.doesNotMatch(text, /pull\/724|waiting for the user's merge/);
  assert.match(text, /- #264 issue 264 \[no labels\], closed as done by a night run\./);
  assert.match(text, /ended without a pull request[^\n]*:\n- #72 issue 72: the run stopped because the issue needs the user: needs the tracking hashes\. The issue is now open \[gate:manual\]\.$/m);
  assert.doesNotMatch(text, /#264 issue 264: the run/);
});

test('an issue closed as not planned or duplicate is not called done', () => {
  const updated = [
    issue(79, { state: 'closed', state_reason: 'not_planned', closed_at: '2026-12-16T10:00:00Z' }),
    issue(717, { state: 'closed', state_reason: 'duplicate', closed_at: '2026-12-16T10:00:00Z' }),
  ];
  const text = projectMaterial({ cfg, since, updated, now: [], commits: [], runs: [], lastComment: new Map(), asOf: since.toISOString() });
  assert.match(text, /- #79 issue 79 \[no labels\], closed as not planned\./);
  assert.match(text, /- #717 issue 717 \[no labels\], closed as duplicate\./);
});

test('the Jira mirror\'s notice is never taken as where an issue stands', () => {
  const c = body => ({ body });
  assert.equal(statusComment([c('PR #724 fixes it'), c('Mirrored to Jira as [CFL20-339](https://x). GitHub stays the source of truth.')]), 'PR #724 fixes it');
  assert.equal(statusComment([c('Mirrored to Jira as [CFL20-9](https://x).')]), undefined);
  assert.equal(statusComment([]), undefined);
});
