import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseResult, pick, queue, startedOn } from '../dispatch/dispatch.mjs';

const TZ = 'Europe/Kyiv';
let n = 0;
const issue = (labels, over = {}) => ({ number: ++n, title: `issue ${n}`, labels: labels.map(name => ({ name })), created_at: '2026-11-10T10:00:00Z', ...over });

test('the queue holds gate:auto issues nobody is on: the projects in their order, then priority, then age', () => {
  const a = { name: 'a', order: 0 }, b = { name: 'b', order: 1 };
  const oldP3 = issue(['bug', 'p3', 'gate:auto'], { created_at: '2026-09-01T10:00:00Z' });
  const p2 = issue(['bug', 'p2', 'gate:auto']);
  const olderP2 = issue(['feature', 'p2', 'gate:auto'], { created_at: '2026-10-01T10:00:00Z' });
  const p1 = issue(['bug', 'p1', 'gate:auto']);
  const skipped = [
    issue(['bug', 'p1', 'gate:manual']),
    issue(['bug', 'p1']),
    issue(['bug', 'p1', 'gate:auto', 'now']),
    issue(['bug', 'p1', 'gate:auto', 'blocked']),
    issue(['bug', 'p1', 'gate:auto', 'gate:manual']),
    issue(['bug', 'p1', 'gate:auto'], { pull_request: {} }),
  ];
  // Given out of order: the first project goes first even though the second has a p1.
  const q = queue([{ cfg: b, open: [olderP2, p1] }, { cfg: a, open: [oldP3, p2, ...skipped] }]);
  assert.deepEqual(q.map(x => [x.cfg.name, x.issue.number]), [['a', p2.number], ['a', oldP3.number], ['b', p1.number], ['b', olderP2.number]]);
});

test('a run says how it ended on its last RESULT line', () => {
  assert.deepEqual(parseResult('Fixed the order.\nRESULT: PR https://github.com/o/r/pull/12'), { outcome: 'pr', detail: 'https://github.com/o/r/pull/12' });
  assert.deepEqual(parseResult('RESULT: PR x\nlater\n  result: stopped needs the retention period'), { outcome: 'stopped', detail: 'needs the retention period' });
  assert.deepEqual(parseResult('RESULT: CLOSED: fixed by #40'), { outcome: 'closed', detail: 'fixed by #40' });
  assert.equal(parseResult('I opened a pull request.').outcome, 'unclear');
  assert.equal(parseResult('').outcome, 'unclear');
});

test('each project starts up to what is left of its own limit, in the order of the queue', () => {
  const w = (name, n) => ({ cfg: { name }, issue: { number: n } });
  const waiting = [w('a', 1), w('a', 2), w('b', 3), w('a', 4), w('c', 5), w('b', 6)];
  const got = pick(waiting, { a: 2, b: 1, c: 0 }).map(p => `${p.cfg.name}#${p.issue.number}`);
  assert.deepEqual(got, ['a#1', 'a#2', 'b#3']);
  assert.deepEqual(pick(waiting, { a: -1, b: 0, c: 0 }), []);
});

test('runs count against the day they started on, in the local zone', () => {
  const runs = [{ started: '2026-12-06T23:30:00Z' }, { started: '2026-12-07T00:10:00Z' }, { started: '2026-12-07T22:30:00Z' }];
  assert.equal(startedOn(runs, '2026-12-07', TZ), 2); // 01:30 and 02:10 in Kyiv
  assert.equal(startedOn(runs, '2026-12-08', TZ), 1);
});

test('in a project of several repos the queue is one, and each issue keeps the repo it is in', () => {
  const first = { name: 'a', order: 0, tag: 'api', repo: 'o/api' }, second = { name: 'a', order: 0, tag: 'front', repo: 'o/front' }, other = { name: 'b', order: 1, tag: '', repo: 'o/b' };
  const p3 = issue(['bug', 'p3', 'gate:auto']);
  const p1 = issue(['bug', 'p1', 'gate:auto']);
  const later = issue(['bug', 'p1', 'gate:auto']);
  const q = queue([{ cfg: other, open: [later] }, { cfg: first, open: [p3] }, { cfg: second, open: [p1] }]);
  // By priority across the project's repos, before the next project.
  assert.deepEqual(q.map(x => [x.cfg.repo, x.issue.number]), [['o/front', p1.number], ['o/api', p3.number], ['o/b', later.number]]);
  // The limit is the project's, whichever repo the issues are in.
  assert.deepEqual(pick(q, { a: 1, b: 1 }).map(x => x.cfg.repo), ['o/front', 'o/b']);
});
