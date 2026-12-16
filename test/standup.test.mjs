import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultSince, fallback, projectMaterial, splitSections, when } from '../standup/standup.mjs';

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
    issue(1, { state: 'closed', closed_at: '2026-12-16T08:00:00Z', title: 'fixed export' }),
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
  assert.match(text, /Issues closed:\n- #1 fixed export \[no labels\]\. Last comment: Shipped in PR #4\nIssues opened, still open:/);
  assert.doesNotMatch(text, /#2 /);
  assert.match(text, /Issues opened, still open:\n- #3 request from the PM \[no labels\], by pm-bot: body/);
  assert.match(text, /Pull requests merged:\n- PR #4 export fix/);
  assert.match(text, /waiting for review or a merge:\n- PR #5 new report, opened/);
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
