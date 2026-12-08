import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runLine, runLines, shouldBrief, toMessages, toTelegram } from '../brief/brief.mjs';

const TZ = 'Europe/Kyiv';
const at = s => new Date(`${s}T06:00:00Z`);
const issue = body => ({ body, labels: [] });

test('a quiet repo speaks only when a date comes due, or on Monday if anything is overdue', () => {
  const open = [issue('**Waiting on:** Meta · **Recheck:** 2026-11-03')];
  const verify = [issue('**Verify:** x · **On:** 2026-11-05')];
  // Thursday 11-05: the verify date came due since Wednesday's brief.
  assert.deepEqual(shouldBrief({ since: at('2026-11-04'), now: at('2026-11-05'), tz: TZ, activity: false, open, verify }), ['came due']);
  // Friday: both dates are old news, nothing happened.
  assert.deepEqual(shouldBrief({ since: at('2026-11-05'), now: at('2026-11-06'), tz: TZ, activity: false, open, verify }), []);
  // Monday: overdue items get raised again.
  assert.deepEqual(shouldBrief({ since: at('2026-11-06'), now: at('2026-11-09'), tz: TZ, activity: false, open, verify }), ['Monday, overdue items']);
  assert.deepEqual(shouldBrief({ since: at('2026-11-06'), now: at('2026-11-07'), tz: TZ, activity: true, open: [], verify: [] }), ['activity']);
});

test('unattended runs make a quiet repo speak, and stopped runs carry their resume command', () => {
  assert.deepEqual(shouldBrief({ since: at('2026-11-05'), now: at('2026-11-06'), tz: TZ, activity: false, open: [], verify: [], runs: [{}] }), ['unattended runs']);
  const run = { issue: 7, title: 'flaky spec', sessionId: 'abc', worktree: '/w/r/7' };
  assert.equal(runLine({ ...run, outcome: 'pr', detail: 'https://github.com/o/r/pull/9' }), "- #7 flaky spec: opened https://github.com/o/r/pull/9, waiting for the user's merge.");
  assert.match(runLine({ ...run, outcome: 'stopped', detail: 'pick the retention period' }), /needs the user: pick the retention period\. Resume: `cd \/w\/r\/7 && claude --resume abc`$/);
  assert.match(runLine({ ...run, outcome: 'failed', detail: 'timed out after 2 hours' }), /FAILED: timed out after 2 hours\. Resume: /);
  assert.match(runLine({ ...run, outcome: 'unclear', detail: 'done' }), /ended without saying how/);
  // A run that worked in Orca is gone on with there, not through a command.
  assert.match(runLine({ ...run, orca: 'auto-7', outcome: 'stopped', detail: 'pick one' }), /needs the user: pick one\. Go on with it in Orca: workspace `auto-7`\.$/);
  // What a run took is on its line, and the lines end with the total.
  const took = { ...run, outcome: 'pr', detail: 'https://github.com/o/r/pull/9', model: 'opus', cost: 5.538, started: '2026-12-08T00:00:00Z', ended: '2026-12-08T00:12:10Z' };
  assert.match(runLine(took), /waiting for the user's merge\. \(opus, \$5\.54, 12 min\)$/);
  assert.match(runLine({ ...took, outcome: 'failed', detail: 'no', cost: null }), /FAILED: no\. \(opus, 12 min\) Resume: /);
  assert.equal(runLines([took, { ...took, cost: 1 }]).at(-1), 'Together: 2 runs, $6.54.');
});

test('telegram: escapes, links issue numbers, and adds the resume line', () => {
  const html = toTelegram([{ repo: 'o/r', title: 'r', checkout: '/x/r', sessionId: 'abc', text: 'PR #12 for (#7) & Q1: close #3?' }]);
  assert.match(html, /^<b>r<\/b>\n/);
  assert.match(html, /PR <a href="https:\/\/github.com\/o\/r\/issues\/12">#12<\/a>/);
  assert.match(html, /\(<a href="https:\/\/github.com\/o\/r\/issues\/7">#7<\/a>\) &amp; Q1/);
  assert.match(html, /<code>cd \/x\/r &amp;&amp; claude --resume abc<\/code>$/);
  assert.doesNotMatch(toTelegram([{ repo: 'o/r', title: 'r', checkout: '/x', text: 'a&#39;b' }]), /href/);
  // A session left as a tab in Orca is pointed to, and the command is gone.
  const inOrca = toTelegram([{ repo: 'o/r', name: 'r', title: 'r', checkout: '/x/r', sessionId: 'abc', orcaTab: 'Brief 2026-12-09', text: 'quiet' }]);
  assert.match(inOrca, /quiet\nGo on in Orca: r › Brief 2026-12-09$/);
  assert.doesNotMatch(inOrca, /claude --resume/);
});

test('telegram: bold lead-ins, code and bullets; no link inside code', () => {
  const html = toTelegram([{ repo: 'o/r', title: 'r', checkout: '/x', text: '**Needs you**\n- PR #4 waits for a merge\n* driver `ab#1` and `#9`' }]);
  assert.match(html, /<b>Needs you<\/b>\n• PR <a href="https:\/\/github.com\/o\/r\/issues\/4">#4<\/a> waits/);
  assert.match(html, /\n• driver <code>ab#1<\/code> and <code>#9<\/code>/);
});

test('telegram: a long brief splits between lines, every message under the limit with its tags closed', () => {
  const long = Array.from({ length: 80 }, (_, i) => `- item ${i} about \`order-${i}\` and #${i + 1}, with **some** words to make it longer`).join('\n');
  const msgs = toMessages('<b>2026-11-13</b>', [
    { repo: 'o/a', title: 'a', checkout: '/a', sessionId: 's1', text: 'one line' },
    { repo: 'o/b', title: 'b', checkout: '/b', sessionId: 's2', text: long },
  ], 1000);
  assert.ok(msgs.length > 2);
  assert.match(msgs[0], /^<b>2026-11-13<\/b>\n\n<b>a<\/b>\none line/);
  for (const m of msgs) {
    assert.ok(m.length <= 1000);
    for (const t of ['b', 'code', 'a']) assert.equal((m.match(new RegExp(`<${t}[ >]`, 'g')) ?? []).length, (m.match(new RegExp(`</${t}>`, 'g')) ?? []).length);
  }
  assert.match(msgs.at(-1), /claude --resume s2<\/code>$/);
});
