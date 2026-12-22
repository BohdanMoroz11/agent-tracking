import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isAssignedTo, jiraLabel, mapIssue as map, pickTwin, repoLabel, syncOne, toAdf, TWIN_MARK } from '../jira-sync/jira-sync.mjs';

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

test('with a login set, only the issues assigned to it are mirrored', () => {
  const mine = issue({ assignees: [{ login: 'Dana' }, { login: 'lee' }] });
  assert.equal(isAssignedTo(mine, 'dana'), true);
  assert.equal(isAssignedTo(mine, 'sam'), false);
  assert.equal(isAssignedTo(issue({ assignees: [] }), 'dana'), false);
  assert.equal(isAssignedTo(issue(), 'dana'), false);
  assert.equal(isAssignedTo(issue(), ''), true);
});

// The whole path of one event, with GitHub and Jira answered from memory: every Jira
// issue created or changed is kept in `jiraIssues`, every GitHub comment in `comments`.
async function withServers(repo, { only = '', jiraIssues = [], comments = [] }, run) {
  const calls = [];
  const saved = { fetch: globalThis.fetch, env: { ...process.env } };
  Object.assign(process.env, {
    JIRA_BASE_URL: 'https://jira.test', JIRA_EMAIL: 'e', JIRA_API_TOKEN: 't', JIRA_PROJECT_KEY: 'P',
    JIRA_ASSIGNEE_ACCOUNT_ID: 'acc', JIRA_MIRROR_ASSIGNEE: only, GITHUB_TOKEN: 'g', GITHUB_REPOSITORY: repo,
  });
  const reply = body => ({ ok: true, status: 200, text: async () => JSON.stringify(body), json: async () => body });
  globalThis.fetch = async (url, { method, body }) => {
    const path = url.replace(/^https:\/\/[^/]+/, '').split('?')[0];
    const sent = body ? JSON.parse(body) : null;
    calls.push(`${method} ${path}`);
    if (path.endsWith('/comments')) {
      if (method === 'POST') comments.push({ repo, body: sent.body });
      return reply(method === 'POST' ? {} : comments.filter(c => c.repo === repo));
    }
    if (path === '/rest/api/3/search/jql') {
      const number = sent.jql.match(/"(gh-\d+)"/)[1];
      return reply({ issues: jiraIssues.filter(i => i.fields.labels.includes(number)) });
    }
    if (path === '/rest/api/3/issue' && method === 'POST') {
      const made = { key: `P-${jiraIssues.length + 1}`, fields: { ...sent.fields, status: { name: 'To Do' } } };
      jiraIssues.push(made);
      return reply({ key: made.key });
    }
    const at = jiraIssues.find(i => path.startsWith(`/rest/api/3/issue/${i.key}`));
    if (at && path.endsWith('/transitions')) return reply({ transitions: [] });
    if (at && method === 'PUT') Object.assign(at.fields, sent.fields);
    return reply(at ?? {});
  };
  try {
    await run();
  } finally {
    globalThis.fetch = saved.fetch;
    for (const k of Object.keys(process.env)) if (!(k in saved.env)) delete process.env[k];
    Object.assign(process.env, saved.env);
  }
  return calls;
}

test('two repos mirror their own issue 7 into one Jira project as two Jira issues', async () => {
  const state = { jiraIssues: [], comments: [] };
  await withServers('acme/front', state, () => syncOne(issue({ title: 'Chat panel' })));
  await withServers('acme/api', state, () => syncOne(issue({ title: 'Chat endpoint' })));
  assert.deepEqual(state.jiraIssues.map(i => i.fields.summary), ['Chat panel (front#7)', 'Chat endpoint (api#7)']);
  // The next event of each finds its own, by the comment left on the GitHub issue.
  await withServers('acme/api', state, () => syncOne(issue({ title: 'Chat endpoint, renamed' })));
  assert.deepEqual(state.jiraIssues.map(i => i.fields.summary), ['Chat panel (front#7)', 'Chat endpoint, renamed (api#7)']);
});

test('in a shared repo an issue of somebody else never reaches Jira', async () => {
  const state = { only: 'dana', jiraIssues: [], comments: [] };
  const calls = await withServers('acme/front', state, () => syncOne(issue({ assignees: [{ login: 'lee' }] })));
  assert.equal(state.jiraIssues.length, 0);
  assert.equal(calls.some(c => c.includes('/rest/api/')), false);
});

test('in a shared repo an issue is mirrored once it is assigned to the user, and stays mirrored when handed on', async () => {
  const state = { only: 'dana', jiraIssues: [], comments: [] };
  await withServers('acme/front', state, () => syncOne(issue({ assignees: [{ login: 'dana' }] })));
  assert.equal(state.jiraIssues.length, 1);
  await withServers('acme/front', state, () => syncOne(issue({ title: 'Handed on', assignees: [{ login: 'lee' }] })));
  assert.equal(state.jiraIssues.length, 1);
  assert.equal(state.jiraIssues[0].fields.summary, 'Handed on (front#7)');
});
