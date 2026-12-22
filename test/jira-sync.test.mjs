import assert from 'node:assert/strict';
import { test } from 'node:test';
import { alertsNow, isAssignedTo, jiraLabel, mapIssue as map, passRepo, pickTwin, repoLabel, syncOne, toAdf, TWIN_MARK } from '../jira-sync/jira-sync.mjs';

const mapIssue = gh => map(gh, 'o/r');

const issue = (over = {}) => ({
  number: 7, title: 'Loads vanish', state: 'open', body: '', html_url: 'https://github.com/o/r/issues/7', labels: [], ...over,
});

test('type, state and priority come from the labels', () => {
  const m = mapIssue(issue({ labels: [{ name: 'bug' }, { name: 'now' }, { name: 'p1' }] }));
  assert.equal(m.type, 'Bug');
  assert.equal(m.status, 'In Progress');
  assert.equal(m.priority, 'High');
  assert.equal(m.summary, 'Loads vanish (r#7)');
});

test('an issue with no labels is a To Do task with Jira default priority', () => {
  const m = mapIssue(issue());
  assert.deepEqual([m.type, m.status, m.priority], ['Task', 'To Do', null]);
});

test('closed wins over any state label, and not planned is marked', () => {
  const m = mapIssue(issue({ state: 'closed', state_reason: 'not_planned', labels: ['now'] }));
  assert.equal(m.status, 'Done');
  assert.ok(m.labels.includes('not-now'));
});

test('blocked beats next when both are set', () => {
  assert.equal(mapIssue(issue({ labels: ['next', 'blocked'] })).status, 'Blocked');
});

test('labels are made safe for Jira and keep the gh-N link', () => {
  assert.equal(jiraLabel('tenant:acme'), 'tenant-acme');
  assert.equal(jiraLabel('Good First Issue'), 'good-first-issue');
  const m = mapIssue(issue({ labels: ['tenant:acme'] }));
  assert.deepEqual(m.labels, ['github', 'gh-7', 'repo-r', 'tenant-acme']);
});

test('the description links back to GitHub and converts markdown', () => {
  const adf = toAdf('## What\n- **one** `two`\n- [three](https://x.y)\n\npara', 'https://gh/7');
  assert.equal(adf.content[0].content[1].marks[0].attrs.href, 'https://gh/7');
  assert.equal(adf.content[1].type, 'heading');
  const list = adf.content[2];
  assert.equal(list.type, 'bulletList');
  assert.deepEqual(list.content[0].content[0].content.map(n => n.marks?.[0].type ?? 'text'), ['strong', 'text', 'code']);
  assert.equal(adf.content[3].type, 'paragraph');
});

test('HTML comments in the body are dropped', () => {
  const adf = toAdf('<!-- template hint -->\nreal', 'u');
  assert.equal(adf.content.length, 2);
  assert.equal(adf.content[1].content[0].text, 'real');
});

test('the twin comment is recognised', () => {
  assert.equal('Mirrored to Jira as [CF-12](https://x/browse/CF-12). …'.match(TWIN_MARK)[1], 'CF-12');
  assert.equal('Mirrored to Jira as [PROJ-3](https://x/browse/PROJ-3). …'.match(TWIN_MARK)[1], 'PROJ-3');
});

// Two repos mirrored into one Jira project both have an issue 7.
test('a Jira issue names its repo in the title and in a label', () => {
  const m = map(issue(), 'acme/Web.Front');
  assert.equal(m.summary, 'Loads vanish (Web.Front#7)');
  assert.ok(m.labels.includes('repo-web-front'));
  assert.equal(repoLabel('acme/api'), 'repo-api');
  assert.ok(map(issue({ title: 'x'.repeat(400) }), 'acme/api').summary.endsWith(' (api#7)'));
  assert.ok(map(issue({ title: 'x'.repeat(400) }), 'acme/api').summary.length <= 255);
});

test('the Jira issue of another repo with the same number is never taken', () => {
  const twin = (key, ...labels) => ({ key, fields: { labels: ['github', 'gh-7', ...labels] } });
  assert.equal(pickTwin([twin('P-1', 'repo-front'), twin('P-2', 'repo-api')], 'acme/api').key, 'P-2');
  assert.equal(pickTwin([twin('P-1', 'repo-front')], 'acme/api'), null);
  assert.equal(pickTwin([], 'acme/api'), null);
});

test('a Jira issue mirrored before repos were labelled is still found', () => {
  const old = { key: 'P-3', fields: { labels: ['github', 'gh-7', 'bug'] } };
  assert.equal(pickTwin([old], 'acme/api').key, 'P-3');
  assert.equal(pickTwin([{ key: 'P-1', fields: { labels: ['gh-7', 'repo-front'] } }, old], 'acme/api').key, 'P-3');
});

test('an issue is the user\'s when it is assigned to them', () => {
  const mine = issue({ assignees: [{ login: 'Dana' }, { login: 'lee' }] });
  assert.equal(isAssignedTo(mine, 'dana'), true);
  assert.equal(isAssignedTo(mine, 'sam'), false);
  assert.equal(isAssignedTo(issue({ assignees: [] }), 'dana'), false);
  assert.equal(isAssignedTo(issue(), 'dana'), false);
});

// GitHub and Jira answered from memory, shared by every repo that mirrors into the
// same Jira project: each Jira issue created or changed is in `jiraIssues`, each GitHub
// comment in `comments`, each call in `calls`.
function servers() {
  const world = { jiraIssues: [], comments: [], calls: [], issues: {} };
  world.to = (repo, over = {}) => ({
    repo, key: 'P', me: 'dana', browse: 'https://jira.test', dry: false, say: () => {}, assigneeId: async () => 'acc',
    github: {
      all: async path => {
        world.calls.push(`GET ${path}`);
        if (path.endsWith('/comments')) return world.comments.filter(c => c.path === path);
        return world.issues[repo] ?? [];
      },
      send: async (method, path, body) => { world.calls.push(`${method} ${path}`); world.comments.push({ path, body: body.body }); return {}; },
    },
    jira: async (method, path, body) => {
      world.calls.push(`jira ${method} ${path}`);
      if (path === '/rest/api/3/search/jql') return { issues: world.jiraIssues.filter(i => i.fields.labels.includes(body.jql.match(/"(gh-\d+)"/)[1])) };
      if (path === '/rest/api/3/issue') {
        const made = { key: `P-${world.jiraIssues.length + 1}`, fields: { ...body.fields, status: { name: 'To Do' } } };
        world.jiraIssues.push(made);
        return { key: made.key };
      }
      const at = world.jiraIssues.find(i => path.startsWith(`/rest/api/3/issue/${i.key}`));
      if (path.endsWith('/transitions')) return method === 'GET' ? { transitions: [{ id: '31', to: { name: 'Done' } }] } : (at.fields.status = { name: 'Done' });
      if (method === 'PUT') Object.assign(at.fields, body.fields);
      return at;
    },
    ...over,
  });
  return world;
}
const mine = (over = {}) => issue({ assignees: [{ login: 'dana' }], ...over });

test('two repos mirror their own issue 7 into one Jira project as two Jira issues', async () => {
  const w = servers();
  assert.equal(await syncOne(mine({ title: 'Chat panel' }), w.to('acme/front')), 'created');
  assert.equal(await syncOne(mine({ title: 'Chat endpoint' }), w.to('acme/api')), 'created');
  assert.deepEqual(w.jiraIssues.map(i => i.fields.summary), ['Chat panel (front#7)', 'Chat endpoint (api#7)']);
  assert.match(w.comments[1].body, /^Mirrored to Jira as \[P-2\]\(https:\/\/jira\.test\/browse\/P-2\)/);
  // The next pass of each finds its own, by the comment left on the GitHub issue.
  assert.equal(await syncOne(mine({ title: 'Chat endpoint, renamed' }), w.to('acme/api')), 'updated');
  assert.deepEqual(w.jiraIssues.map(i => i.fields.summary), ['Chat panel (front#7)', 'Chat endpoint, renamed (api#7)']);
});

test('an issue of somebody else never reaches Jira', async () => {
  const w = servers();
  assert.equal(await syncOne(issue({ assignees: [{ login: 'lee' }] }), w.to('acme/front')), 'skipped');
  assert.equal(await syncOne(issue(), w.to('acme/front')), 'skipped');
  assert.equal(w.jiraIssues.length, 0);
  assert.equal(w.calls.some(c => c.startsWith('jira ')), false);
});

test('an issue is mirrored once it is assigned to the user, stays mirrored when handed on, and closes', async () => {
  const w = servers();
  await syncOne(mine(), w.to('acme/front'));
  await syncOne(issue({ title: 'Handed on', assignees: [{ login: 'lee' }] }), w.to('acme/front'));
  assert.deepEqual(w.jiraIssues.map(i => i.fields.summary), ['Handed on (front#7)']);
  await syncOne(issue({ title: 'Handed on', state: 'closed', assignees: [] }), w.to('acme/front'));
  assert.equal(w.jiraIssues[0].fields.status.name, 'Done');
});

test('a dry run says what it would do and writes nothing', async () => {
  const w = servers();
  const said = [];
  assert.equal(await syncOne(mine(), w.to('acme/front', { dry: true, say: l => said.push(l) })), 'created');
  assert.deepEqual([w.jiraIssues.length, w.comments.length], [0, 0]);
  assert.match(said[0], /^front#7 → create Task "Loads vanish \(front#7\)"/);
});

test('a pass reads what changed since the last one, and every open issue the first time', async () => {
  const w = servers();
  w.issues['acme/front'] = [mine({ number: 1 }), issue({ number: 2 }), mine({ number: 3, pull_request: {} })];
  const first = await passRepo(w.to('acme/front'), null);
  assert.equal(w.calls[0], 'GET /repos/acme/front/issues?state=open&sort=created&direction=asc');
  assert.deepEqual(first, { read: 2, created: 1, updated: 0, skipped: 1, failed: [] });
  w.calls.length = 0;
  await passRepo(w.to('acme/front'), '2026-12-22T10:00:00.000Z');
  assert.equal(w.calls[0], 'GET /repos/acme/front/issues?state=all&since=2026-12-22T10:00:00.000Z&sort=updated&direction=asc');
});

test('one issue failing does not stop the pass, and is named', async () => {
  const w = servers();
  w.issues['acme/front'] = [mine({ number: 1 }), mine({ number: 2 })];
  const to = w.to('acme/front');
  const jira = to.jira;
  to.jira = async (method, path, body) => { if (body?.fields?.labels?.includes('gh-1')) throw new Error('Jira POST /rest/api/3/issue → 500: boom'); return jira(method, path, body); };
  const done = await passRepo(to, null);
  assert.deepEqual([done.created, done.failed], [1, ['front#1: Jira POST /rest/api/3/issue → 500: boom']]);
});

test('the alert goes out when two passes in a row failed, and only then', () => {
  assert.deepEqual([0, 1, 2, 3].map(alertsNow), [false, true, false, false]);
});
