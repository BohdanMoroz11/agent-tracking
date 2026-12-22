import assert from 'node:assert/strict';
import { test } from 'node:test';
import { closeLeftOpen, closingRefs } from '../merged.mjs';

const at = s => new Date(`${s}T06:00:00Z`);

test('the issues a pull request closes are read the way GitHub reads them', () => {
  const refs = body => closingRefs(body, 'acme/front').map(r => `${r.repo}#${r.number}`);
  assert.deepEqual(refs('Fixes #12: completes the issue.'), ['acme/front#12']);
  assert.deepEqual(refs('Closes acme/api#3 and resolves: #4, fixed #4'), ['acme/api#3', 'acme/front#4']);
  assert.deepEqual(refs('Fixes https://github.com/acme/api/issues/9'), ['acme/api#9']);
  // Refs closes nothing, and neither does the template's hint inside a comment.
  assert.deepEqual(refs('Refs #12: covers the panel; left: history\n<!-- `Fixes #7` closes the issue -->'), []);
  assert.deepEqual(refs(null), []);
});

// GitHub answered from memory. `repos` is { 'acme/front': { main, pulls, issues, events } };
// every change sent is kept in `sent`.
function github(repos) {
  const sent = [];
  const gone = path => { throw new Error(`GitHub GET ${path} → 404: Not Found`); };
  const get = async path => {
    const [, repo, rest = ''] = path.match(/^\/repos\/([^/]+\/[^/]+)\/?(.*)$/);
    const r = repos[repo] ?? gone(path);
    if (!rest) return { default_branch: r.main ?? 'main' };
    const head = rest.match(/^pulls\?state=open&head=[^:]+:([^&]+)/);
    if (head) return (r.pulls ?? []).filter(p => p.state === 'open' && p.head?.ref === decodeURIComponent(head[1]));
    if (rest.startsWith('pulls?')) return r.pulls ?? [];
    const issue = rest.match(/^issues\/(\d+)$/);
    if (issue) return r.issues?.[issue[1]] ?? gone(path);
    const events = rest.match(/^issues\/(\d+)\/events/);
    if (events) return r.events?.[events[1]] ?? [];
    throw new Error(`unexpected read: ${path}`);
  };
  return { sent, io: { get, all: get, send: async (method, path, body) => { sent.push({ method, path, body }); return {}; } } };
}

const pull = (number, over = {}) => ({
  number, title: `Change ${number}`, user: { login: 'dana' }, state: 'closed', merged_at: '2026-12-17T15:00:00Z',
  merge_commit_sha: `sha${number}`, base: { ref: 'staging' }, head: { ref: `feat/${number}`, sha: `head${number}` }, body: '', ...over,
});
const openIssue = (number, over = {}) => ({ number, title: `Issue ${number}`, state: 'open', assignees: [{ login: 'dana' }], ...over });
const project = { name: 'assistant', repos: [{ repo: 'acme/api' }, { repo: 'acme/front' }] };
const now = at('2026-12-18');

test('an issue is closed when its pull request was merged into another branch than the default one', async () => {
  const { io, sent } = github({ 'acme/api': {}, 'acme/front': { pulls: [pull(5, { body: 'Fixes #12: done.' })], issues: { 12: openIssue(12) } } });
  const closed = await closeLeftOpen({ io, project, me: 'dana', now });
  assert.deepEqual(closed.map(c => `${c.repo}#${c.number}`), ['acme/front#12']);
  assert.deepEqual(sent.map(s => `${s.method} ${s.path}`), ['POST /repos/acme/front/issues/12/comments', 'PATCH /repos/acme/front/issues/12']);
  assert.match(sent[0].body.body, /^Closed: pull request #5, which says it fixes this, was merged into `staging` on 2026-12-17\./);
  assert.deepEqual(sent[1].body, { state: 'closed', state_reason: 'completed' });
});

test('an issue in another repo of the project is closed too, and one outside the project is not touched', async () => {
  const { io, sent } = github({
    'acme/api': { issues: { 3: openIssue(3) } },
    'acme/front': { pulls: [pull(5, { base: { ref: 'main' }, body: 'Fixes acme/api#3: done. Closes acme/other#8' })] },
  });
  await closeLeftOpen({ io, project, me: 'dana', now });
  assert.deepEqual(sent.map(s => s.path), ['/repos/acme/api/issues/3/comments', '/repos/acme/api/issues/3']);
  assert.match(sent[0].body.body, /pull request acme\/front#5/);
});

test('nothing is closed that is not the user\'s to close', async () => {
  const cases = {
    'somebody else\'s pull request': { pulls: [pull(5, { body: 'Fixes #12', user: { login: 'lee' } })], issues: { 12: openIssue(12) } },
    'an issue assigned to somebody else': { pulls: [pull(5, { body: 'Fixes #12' })], issues: { 12: openIssue(12, { assignees: [{ login: 'lee' }] }) } },
    'an issue that is closed already': { pulls: [pull(5, { body: 'Fixes #12' })], issues: { 12: openIssue(12, { state: 'closed' }) } },
    'a pull request that only refers to it': { pulls: [pull(5, { body: 'Refs #12: part of it' })], issues: { 12: openIssue(12) } },
    'a pull request merged long ago': { pulls: [pull(5, { body: 'Fixes #12', merged_at: '2026-11-01T10:00:00Z' })], issues: { 12: openIssue(12) } },
    'an issue that is not there': { pulls: [pull(5, { body: 'Fixes #99' })] },
  };
  for (const [what, front] of Object.entries(cases)) {
    const { io, sent } = github({ 'acme/api': {}, 'acme/front': front });
    assert.deepEqual(await closeLeftOpen({ io, project, me: 'dana', now }), [], what);
    assert.equal(sent.length, 0, what);
  }
});

test('an issue reopened after the merge stays open', async () => {
  const front = { pulls: [pull(5, { body: 'Fixes #12' })], issues: { 12: openIssue(12) }, events: { 12: [{ event: 'closed', created_at: '2026-12-17T15:00:02Z' }, { event: 'reopened', created_at: '2026-12-18T05:00:00Z' }] } };
  const { io, sent } = github({ 'acme/api': {}, 'acme/front': front });
  assert.deepEqual(await closeLeftOpen({ io, project, me: 'dana', now }), []);
  assert.equal(sent.length, 0);
  // Closed and reopened before this pull request: the pull request is what finishes it now.
  front.events[12] = [{ event: 'closed', created_at: '2026-12-01T10:00:00Z' }, { event: 'reopened', created_at: '2026-12-02T10:00:00Z' }];
  assert.equal((await closeLeftOpen({ io, project, me: 'dana', now })).length, 1);
});

test('a pull request merged into another open pull request\'s branch closes nothing until that one is merged', async () => {
  const stack = pull(4, { state: 'open', merged_at: null, base: { ref: 'main' }, head: { ref: 'feat/stack' } });
  const front = { pulls: [pull(5, { body: 'Fixes #12', base: { ref: 'feat/stack' } }), stack], issues: { 12: openIssue(12) } };
  const { io, sent } = github({ 'acme/api': {}, 'acme/front': front });
  assert.deepEqual(await closeLeftOpen({ io, project, me: 'dana', now }), []);
  Object.assign(stack, { state: 'closed', merged_at: '2026-12-18T05:00:00Z' });
  assert.equal((await closeLeftOpen({ io, project, me: 'dana', now })).length, 1);
  assert.equal(sent.length, 2);
});

test('a dry run says what it would close and changes nothing', async () => {
  const { io, sent } = github({ 'acme/api': {}, 'acme/front': { pulls: [pull(5, { body: 'Fixes #12' })], issues: { 12: openIssue(12) } } });
  assert.equal((await closeLeftOpen({ io, project, me: 'dana', now, dry: true })).length, 1);
  assert.equal(sent.length, 0);
});
