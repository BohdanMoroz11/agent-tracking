import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseLimit, parseResult, queue, startedOn } from '../dispatch/dispatch.mjs';

const TZ = 'Europe/Kyiv';
let n = 0;
const issue = (labels, over = {}) => ({ number: ++n, title: `issue ${n}`, labels: labels.map(name => ({ name })), created_at: '2026-11-10T10:00:00Z', ...over });

test('the queue holds gate:auto issues nobody is on, by priority and then age, across repos', () => {
  const a = { name: 'a' }, b = { name: 'b' };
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
  const q = queue([{ cfg: a, open: [oldP3, p2, ...skipped] }, { cfg: b, open: [olderP2, p1] }]);
  assert.deepEqual(q.map(x => [x.cfg.name, x.issue.number]), [['b', p1.number], ['b', olderP2.number], ['a', p2.number], ['a', oldP3.number]]);
});

test('a run says how it ended on its last RESULT line', () => {
  assert.deepEqual(parseResult('Fixed the order.\nRESULT: PR https://github.com/o/r/pull/12'), { outcome: 'pr', detail: 'https://github.com/o/r/pull/12' });
  assert.deepEqual(parseResult('RESULT: PR x\nlater\n  result: stopped needs the retention period'), { outcome: 'stopped', detail: 'needs the retention period' });
  assert.deepEqual(parseResult('RESULT: CLOSED: fixed by #40'), { outcome: 'closed', detail: 'fixed by #40' });
  assert.equal(parseResult('I opened a pull request.').outcome, 'unclear');
  assert.equal(parseResult('').outcome, 'unclear');
});

test('the limit file holds one number; anything else means the default', () => {
  assert.equal(parseLimit('5\n'), 5);
  assert.equal(parseLimit('0'), 0);
  assert.equal(parseLimit('# off for now\n2'), 2);
  assert.equal(parseLimit(''), 3);
  assert.equal(parseLimit('many'), 3);
});

test('runs count against the day they started on, in the local zone', () => {
  const runs = [{ started: '2026-12-06T23:30:00Z' }, { started: '2026-12-07T00:10:00Z' }, { started: '2026-12-07T22:30:00Z' }];
  assert.equal(startedOn(runs, '2026-12-07', TZ), 2); // 01:30 and 02:10 in Kyiv
  assert.equal(startedOn(runs, '2026-12-08', TZ), 1);
});
