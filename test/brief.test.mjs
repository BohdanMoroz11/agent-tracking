import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isMine, material, projectMaterial, runLine, runLines, sendTelegram, shouldBrief, split, subject, toMessages, toTelegram } from '../brief/brief.mjs';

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

// The user's work is what is assigned to them, the same in every repo.
const ME = 'me';
const by = (login, assignees = []) => ({ user: { login }, assignees: assignees.map(l => ({ login: l })) });
const anIssue = (number, who, extra = {}) => ({ number, title: `issue ${number}`, state: 'open', labels: [], body: '', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-20T00:00:00Z', ...who, ...extra });
const aPull = (number, who, extra = {}) => ({ head: { ref: 'b' }, merged_at: null, ...anIssue(number, who, extra) });
const aCommit = (login, message) => ({ sha: 'abcdef1234', author: login ? { login } : null, commit: { message, author: { name: 'A Person' } } });

test('the user\'s work is the issues assigned to them and the pull requests they opened', () => {
  assert.ok(isMine(anIssue(1, by('pm-bot', [ME])), ME));
  assert.ok(isMine(anIssue(1, by('pm-bot', ['dana', ME])), ME));
  // Opening an issue does not make it theirs: only the assignee does.
  assert.ok(!isMine(anIssue(1, by(ME)), ME));
  assert.ok(!isMine(anIssue(1, by(ME, ['dana'])), ME));
  assert.ok(isMine(aPull(2, by(ME)), ME));
  assert.ok(isMine(aPull(2, by('dana', [ME])), ME));
  assert.ok(!isMine(aPull(2, by('dana')), ME));
  // The same for a pull request as GitHub lists it among the issues.
  assert.ok(isMine({ ...anIssue(3, by(ME)), pull_request: {} }, ME));
});

test('a repo is split into the user\'s work and the rest, and an unassigned issue is nobody\'s', () => {
  const s = split({
    open: [anIssue(1, by(ME, [ME])), anIssue(2, by(ME)), anIssue(3, by('pm-bot')), anIssue(4, by('dana', ['dana']))],
    closed: [anIssue(5, by(ME, [ME])), anIssue(6, by('dana', ['dana']))],
    verify: [anIssue(7, by(ME, [ME])), anIssue(8, by('dana'))],
    pulls: [aPull(9, by(ME)), aPull(10, by('dana'))],
    commits: [aCommit(ME, 'mine'), aCommit('dana', 'theirs'), aCommit('dana', 'Merge pull request #9 from x'), aCommit(null, 'unlinked')],
  }, ME);
  const n = list => list.map(i => i.number);
  assert.deepEqual([n(s.open), n(s.closed), n(s.verify), n(s.pulls)], [[1], [5], [7], [9]]);
  assert.deepEqual(s.commits.map(c => c.commit.message), ['mine']);
  // Opened by the user's agents and never assigned: a slip, named so that it gets fixed.
  assert.deepEqual(n(s.noAssignee), [2]);
  assert.deepEqual([n(s.others.unassigned), n(s.others.assigned), n(s.others.pulls)], [[3], [4], [10]]);
  assert.deepEqual(s.others.commits.map(c => c.commit.message), ['theirs', 'unlinked']);
});

test('the material is the user\'s work, then what other people did; a repo of a project of several is tagged', () => {
  const since = at('2026-12-19'), now = at('2026-12-21');
  const facts = { due: [], verifyDue: [], quiet: [], p1NoState: [], labelProblems: [], noGate: [], noAssignee: [{ number: 2, title: 'issue 2' }] };
  const mine = anIssue(1, by(ME, [ME]), { labels: [{ name: 'now' }], title: 'chat panel' });
  const others = {
    pulls: [aPull(31, by('dana'), { title: 'bulk import', merged_at: '2026-12-20T10:00:00Z' })],
    commits: [aCommit('dana', 'Copy import times\n\nbody'), aCommit(null, 'unlinked')],
    unassigned: [anIssue(26, by('lee'), { title: 'toolbar buttons' })],
    assigned: [anIssue(40, by('dana', ['dana']), { title: 'export page' }), anIssue(41, by('dana', ['dana']), { updated_at: '2026-11-01T00:00:00Z' })],
  };
  const g = { open: [mine], closedSince: [], verify: [], comments: new Map([[1, []]]), pulls: [aPull(9, by(ME), { title: 'panel shell' })], commits: [], facts, others };
  const text = material({ now, since, ...g });
  assert.match(text, /assigned to nobody \([^\n]*\):\n- #2 issue 2\nOpen and assigned to the user: 1\./);
  assert.match(text, /### #1 chat panel \[now\]/);
  assert.match(text, /## The user's pull requests updated since the last brief\n- PR #9 panel shell \(open\): /);
  const rest = text.slice(text.indexOf('## Besides the user\'s work'));
  assert.match(rest, /Pull requests by others, updated since the last brief:\n- PR #31 bulk import \(merged 2026-12-20 10:00\), by dana\n/);
  assert.match(rest, /Commits by others on the default branch since the last brief:\n- Copy import times \(dana\)\n- unlinked \(A Person\)\n/);
  assert.match(rest, /Open issues assigned to nobody:\n- #26 toolbar buttons, by lee, opened 2026-12-01, last update 1 days ago\n/);
  assert.match(rest, /Open issues assigned to someone else: 2; moved since the last brief: #40 export page\.$/);
  assert.doesNotMatch(text.slice(0, text.indexOf('## Besides')), /#31|#26|#40/);
  // A quiet repo says so in a line.
  assert.match(material({ now, since, ...g, others: { pulls: [], commits: [], unassigned: [], assigned: [] } }), /## Besides the user's work[^\n]*\nnothing since the last brief$/);

  // In a project of several repos every number carries its repo's short name.
  const tagged = material({ now, since, tag: 'web-front', ...g, runs: [{ issue: 1, title: 'chat panel', outcome: 'closed', detail: 'done' }] });
  assert.match(tagged, /- web-front#2 issue 2\n/);
  assert.match(tagged, /### web-front#1 chat panel/);
  assert.match(tagged, /- PR web-front#9 panel shell/);
  assert.match(tagged, /- web-front#1 chat panel: closed the issue: done\./);
  assert.match(tagged, /- PR web-front#31 bulk import/);
  assert.doesNotMatch(tagged, /(^|[\s(])#\d/m);
  const whole = projectMaterial([{ short: 'api', repo: 'acme/api', checkout: '/x/api', text: 'A' }, { short: 'web-front', repo: 'acme/web-front', checkout: '/x/front', text: 'B' }]);
  assert.equal(whole, '# Repo api (acme/api), checked out at /x/api\n\nA\n\n# Repo web-front (acme/web-front), checked out at /x/front\n\nB');
  assert.equal(projectMaterial([{ text: 'A' }]), 'A');
});

test('the prompt names one repo, or the project and how to work across its repos', () => {
  const one = { title: 'api', repo: 'acme/api', repos: [{ repo: 'acme/api', short: 'api', checkout: '/x/api' }] };
  assert.deepEqual(subject(one), { what: 'the acme/api repo', several: '' });
  const two = { title: 'Acme Assistant', repo: 'acme/api', repos: [...one.repos, { repo: 'acme/web-front', short: 'web-front', checkout: '/x/front' }] };
  const s = subject(two);
  assert.equal(s.what, 'the Acme Assistant project, which is spread over the repos acme/api and acme/web-front');
  assert.match(s.several, /`web-front#12`, `PR api#3`/);
  assert.match(s.several, /You are in the checkout of acme\/api; acme\/web-front is at `\/x\/front`\./);
});

test('telegram: in a project of several repos an issue links to the repo it names', () => {
  const repos = [{ repo: 'acme/api', short: 'api' }, { repo: 'acme/web-front', short: 'web-front' }];
  const html = toTelegram([{ repo: 'acme/api', repos, name: 'assistant', title: 'Acme Assistant', checkout: '/x/api', orcaTab: 'Brief 2026-12-22', text: 'PR web-front#12 waits; (api#3) and #4; order `web-front#9`; step-up#2' }]);
  assert.match(html, /PR <a href="https:\/\/github.com\/acme\/web-front\/issues\/12">web-front#12<\/a> waits/);
  assert.match(html, /\(<a href="https:\/\/github.com\/acme\/api\/issues\/3">api#3<\/a>\) and <a href="https:\/\/github.com\/acme\/api\/issues\/4">#4<\/a>;/);
  // Not inside code, and not a word that is no repo of the project.
  assert.match(html, /<code>web-front#9<\/code>; step-up#2\n/);
  // The tab is in the workspace of the first repo.
  assert.match(html, /Go on in Orca: api › Brief 2026-12-22$/);
});

// Answers each request to Telegram with the next of `answers` (an error is thrown, as
// fetch does when the connection fails), and returns what was sent and the waits.
async function telegram(t, answers) {
  const sent = [];
  const waits = [];
  t.mock.method(console, 'error', () => {});
  t.mock.method(globalThis, 'fetch', async (url, { body }) => {
    sent.push(JSON.parse(body));
    const a = answers[sent.length - 1] ?? answers.at(-1);
    if (a instanceof Error) throw a;
    return new Response(a.body ?? '{}', { status: a.status });
  });
  const error = await sendTelegram('<b>hi</b>', { env: { TELEGRAM_BOT_TOKEN: 'secret', TELEGRAM_CHAT_ID: '1' }, wait: async ms => { waits.push(ms); } }).then(() => null, e => e);
  return { sent, waits, error };
}
const dropped = () => new TypeError('fetch failed', { cause: Object.assign(new Error(''), { code: 'ETIMEDOUT' }) });

// 2026-12-24: one failed connection to Telegram lost a standup digest already written.
test('a message Telegram did not take is sent again', async t => {
  const r = await telegram(t, [dropped(), { status: 502 }, { status: 429 }, { status: 200 }]);
  assert.equal(r.error, null);
  assert.equal(r.sent.length, 4);
  assert.deepEqual(r.waits, [2000, 8000, 18000]);
});

test('when Telegram stays out of reach, the error says why and not the token', async t => {
  const r = await telegram(t, [dropped()]);
  assert.equal(r.sent.length, 5);
  assert.equal(r.error.message, 'Telegram sendMessage: fetch failed (ETIMEDOUT)');
});

test('a message Telegram refuses is not sent again, except as plain text after a formatting slip', async t => {
  const refused = await telegram(t, [{ status: 403, body: 'Forbidden' }]);
  assert.equal(refused.sent.length, 1);
  assert.match(refused.error.message, /403: Forbidden/);
  t.mock.restoreAll();
  const slip = await telegram(t, [{ status: 400, body: "can't parse entities" }, { status: 200 }]);
  assert.equal(slip.error, null);
  assert.deepEqual(slip.sent.map(s => [s.text, s.parse_mode]), [['<b>hi</b>', 'HTML'], ['hi', undefined]]);
});
