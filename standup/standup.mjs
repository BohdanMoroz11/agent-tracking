// Standup digest: a few bullets on every project before the user's standup, what
// happened since the last digest and what is `now`. One Claude session writes it for
// all projects from material this script gathers; it has no tools. With `orca on` the
// session is left as a tab in this kit's workspace in Orca, otherwise the message ends
// with the command that resumes it. Runs on the devbox from the timer (HOW-IT-WORKS.md).
//
//   node standup/standup.mjs          # print the digest, send nothing
//   node standup/standup.mjs --send   # also send it to Telegram
//   node standup/standup.mjs --dry    # write the prompt to the state dir, run no agent
//
// The projects, the model and the time are in ~/.config/agent-tracking/config
// (config.mjs). State (when the last digest went out, and past digests) lives in
// ~/.local/state/agent-tracking/standup/.
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { all, githubToken, plain, readRuns, sendTelegram, toMessages } from '../brief/brief.mjs';
import { loadConfig } from '../config.mjs';
import { labelsOf, localDate } from '../digest/digest.mjs';
import { closeSession, openSession } from '../orca.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const KIT = dirname(HERE);
const HOME = homedir();
const DAY = 24 * 60 * 60 * 1000;
const TZ = process.env.DIGEST_TZ || 'Europe/Kyiv';
const STATE = process.env.AGENT_TRACKING_STANDUP_STATE || join(HOME, '.local/state/agent-tracking/standup');
// Comments read per project, for the closed and the `now` issues: enough for a busy day.
const MAX_COMMENTED = 20;

// ---------------------------------------------------------------- pure logic

const clip = (s, n) => {
  const t = (s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

// With no digest before it: the last workday, so a first Monday covers Friday.
export function defaultSince(now, tz) {
  const day = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short' }).format(now);
  return new Date(now.getTime() - ({ Mon: 3, Sun: 2 }[day] ?? 1) * DAY);
}

// "Fri 15:30", in the user's time zone.
export const when = (date, tz) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date).replace(',', '');

// The comment that says where an issue stands: the last one, leaving out the Jira
// mirror's notice, which says nothing about the work.
export const statusComment = comments => comments.filter(c => !/^Mirrored to Jira as /.test(c.body ?? '')).at(-1)?.body;

// How an issue was closed, in words: closed is not the same as done.
const CLOSED_AS = { completed: 'done', not_planned: 'not planned', duplicate: 'duplicate' };

// What one project did since the last digest, and what is `now`. `updated` is every
// issue and pull request updated since then (GitHub lists both as issues), in the state
// they are in now; `lastComment` maps an issue number to its status comment.
//
// Every state comes from GitHub at the time of the digest. The record of a night run
// is not: it says how the run ended, hours before, so a pull request it opened is only
// marked in the pull request lists, which have its state now, and the other runs come
// with their issue's state now.
export function projectMaterial({ cfg, since, updated, now: inProgress, commits, runs, lastComment, asOf }) {
  const after = iso => iso && Date.parse(iso) >= since.getTime();
  const issues = updated.filter(i => !i.pull_request);
  const pulls = updated.filter(i => i.pull_request);
  const labels = i => labelsOf(i).join(', ') || 'no labels';
  const said = n => (lastComment.get(n) ? ` Last comment: ${clip(lastComment.get(n), 400)}` : '');
  const list = (title, items, fmt) => (items.length ? [`${title}:`, ...items.map(fmt)] : []);
  const runPRs = new Set(runs.filter(r => r.outcome === 'pr').map(r => Number(String(r.detail).match(/\/pull\/(\d+)/)?.[1])));
  const byRun = p => (runPRs.has(p.number) ? ' (opened by a night run)' : '');
  const closedBy = new Set(runs.filter(r => r.outcome === 'closed').map(r => r.issue));
  const otherRuns = runs.filter(r => r.outcome !== 'pr' && r.outcome !== 'closed');
  const stateNow = n => {
    const i = issues.find(x => x.number === n);
    if (!i) return '';
    return i.state === 'closed' ? ` The issue is now closed (${CLOSED_AS[i.state_reason] ?? i.state_reason ?? 'closed'}).` : ` The issue is now open [${labels(i)}].`;
  };
  const runHow = { stopped: 'stopped because the issue needs the user', failed: 'failed', unclear: 'ended without saying how' };
  const out = [
    ...list('Issues closed', issues.filter(i => i.state === 'closed' && after(i.closed_at)),
      i => `- #${i.number} ${i.title} [${labels(i)}], closed as ${CLOSED_AS[i.state_reason] ?? i.state_reason ?? 'closed'}${closedBy.has(i.number) ? ' by a night run' : ''}.${said(i.number)}`),
    ...list('Issues opened, still open', issues.filter(i => i.state === 'open' && after(i.created_at)),
      i => `- #${i.number} ${i.title} [${labels(i)}], by ${i.user?.login ?? '?'}: ${clip(i.body, 200)}`),
    ...list('Pull requests merged (done, nothing waits on them)', pulls.filter(p => after(p.pull_request.merged_at)),
      p => `- PR #${p.number} ${p.title}${byRun(p)}: ${clip(p.body, 300)}`),
    ...list('Pull requests open now, waiting for review or a merge (the only ones that wait)', pulls.filter(p => p.state === 'open'),
      p => `- PR #${p.number} ${p.title}${p.draft ? ' (draft)' : ''}${byRun(p)}, opened ${p.created_at.slice(0, 10)}: ${clip(p.body, 200)}`),
    ...list('Pull requests closed without a merge', pulls.filter(p => p.state === 'closed' && !p.pull_request.merged_at && after(p.closed_at)),
      p => `- PR #${p.number} ${p.title}${byRun(p)}`),
    ...list('Commits on the default branch (most are the merged pull requests above)', commits.filter(c => !c.commit.message.startsWith('Merge ')).slice(0, 30),
      c => `- ${c.commit.message.split('\n')[0]}`),
    ...list('Night runs that ended without a pull request (what the run said when it ended, then the issue now)', otherRuns,
      r => `- #${r.issue} ${r.title}: the run ${runHow[r.outcome] ?? r.outcome}: ${clip(r.detail, 300)}.${stateNow(r.issue)}`),
    ...list('In progress (`now`)', inProgress,
      i => `- #${i.number} ${i.title} [${labels(i)}], last update ${Math.floor((Date.parse(asOf) - Date.parse(i.updated_at)) / DAY)} days ago.${said(i.number)}`),
  ];
  return [`## ${cfg.name}`, `(${cfg.repo}; called "${cfg.title}")`, ...(out.length ? out : ['Nothing happened, and nothing is `now`.'])].join('\n');
}

// The session's text, split into a section per project at its `## name` lines. Text
// that names no known project still goes out, as a section of its own.
export function splitSections(text, projects) {
  const sections = [];
  let cur = null;
  for (const line of text.split('\n')) {
    const m = line.match(/^##\s+(.+?)\s*$/);
    const p = m && projects.find(x => x.name === m[1] || x.repo === m[1] || x.title === m[1]);
    if (p) { cur = { ...p, lines: [] }; sections.push(cur); continue; }
    if (!cur) { cur = { name: 'standup', title: 'Standup', repo: projects[0]?.repo, lines: [] }; sections.push(cur); }
    cur.lines.push(line);
  }
  return sections.map(({ lines, ...s }) => ({ ...s, text: lines.join('\n').trim() })).filter(s => s.text);
}

// When the session fails: the plain list, so the digest still goes out.
export function fallback(projects) {
  return projects.map(({ cfg, g }) => ({
    ...cfg,
    text: g.error ? `(GitHub could not be read: ${g.error})` : [
      ...g.updated.filter(i => !i.pull_request && i.state === 'closed' && Date.parse(i.closed_at) >= g.since.getTime()).map(i => `- Closed #${i.number} ${i.title}`),
      ...g.updated.filter(p => p.pull_request?.merged_at && Date.parse(p.pull_request.merged_at) >= g.since.getTime()).map(p => `- Merged PR #${p.number} ${p.title}`),
      ...g.updated.filter(p => p.pull_request && p.state === 'open').map(p => `- Open PR #${p.number} ${p.title}`),
      ...g.now.map(i => `- Now: #${i.number} ${i.title}`),
    ].join('\n'),
  })).filter(s => s.text);
}

// ---------------------------------------------------------------- I/O

async function gather(token, cfg, since) {
  const iso = since.toISOString();
  const [updated, inProgress, commits] = await Promise.all([
    all(token, `/repos/${cfg.repo}/issues?state=all&since=${iso}`),
    all(token, `/repos/${cfg.repo}/issues?state=open&labels=now`).then(l => l.filter(i => !i.pull_request)),
    all(token, `/repos/${cfg.repo}/commits?since=${iso}`),
  ]);
  const closed = updated.filter(i => !i.pull_request && i.state === 'closed' && Date.parse(i.closed_at) >= since.getTime());
  const commented = [...new Set([...closed, ...inProgress].filter(i => i.comments > 0).map(i => i.number))].slice(0, MAX_COMMENTED);
  const lastComment = new Map(await Promise.all(commented.map(async n => [n, statusComment(await all(token, `/repos/${cfg.repo}/issues/${n}/comments`))])));
  return { since, updated, now: inProgress, commits, lastComment };
}

function runAgent(prompt, model) {
  const sessionId = randomUUID();
  // No tools: it only writes from the material. In this kit's checkout, so the session
  // can be left as a tab in its workspace in Orca.
  const r = spawnSync('claude', ['-p', '--session-id', sessionId, '--output-format', 'json', '--model', model, '--tools', ''],
    { cwd: KIT, input: prompt, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 15 * 60 * 1000 });
  let out;
  try { out = JSON.parse(r.stdout); } catch { out = null; }
  if (r.status !== 0 || !out || out.is_error) {
    throw new Error(`claude failed (exit ${r.status}): ${clip(out?.result ?? r.stderr ?? r.error?.message ?? '', 300)}`);
  }
  return { sessionId, text: out.result.trim(), cost: out.total_cost_usd };
}

// The session as a tab in this kit's workspace in Orca, in place of the last one.
// Returns where it is, or nothing when Orca could not take it: the resume command
// goes out instead, because the digest must go out either way.
function leaveInOrca(sessionId, model, day) {
  const file = join(STATE, 'tab');
  try { if (existsSync(file)) closeSession(readFileSync(file, 'utf8').trim()); } catch { /* the user closed it already */ }
  try {
    const title = `Standup ${day}`;
    writeFileSync(file, openSession({ path: KIT, title, sessionId, flags: ['--model', model] }));
    return `agent-tracking › ${title}`;
  } catch (e) {
    console.error(`could not leave the session in Orca: ${clip(e.message, 200)}`);
    return undefined;
  }
}

async function main() {
  const args = process.argv.slice(2);
  const send = args.includes('--send');
  const dry = args.includes('--dry');
  const config = loadConfig();
  const now = new Date();
  const today = localDate(now, TZ);
  const token = githubToken();
  mkdirSync(join(STATE, 'digests'), { recursive: true });
  const lastFile = join(STATE, 'last-run');
  const since = existsSync(lastFile) ? new Date(readFileSync(lastFile, 'utf8').trim()) : defaultSince(now, TZ);

  const projects = [];
  for (const cfg of config.projects) {
    const runs = readRuns(cfg.name).filter(r => r.ended && Date.parse(r.ended) >= since.getTime());
    try {
      const g = await gather(token, cfg, since);
      projects.push({ cfg, g, material: projectMaterial({ cfg, since, ...g, runs, asOf: now.toISOString() }) });
    } catch (e) {
      console.error(`${cfg.name}: could not read GitHub: ${e.message}`);
      projects.push({ cfg, g: { error: e.message }, material: `## ${cfg.name}\n(${cfg.repo}) GitHub could not be read: ${e.message}. Say so in one bullet.` });
    }
  }
  const prompt = readFileSync(join(HERE, 'prompt.md'), 'utf8')
    .replace('{{TODAY}}', `${today} (${when(now, TZ)})`)
    .replace('{{SINCE}}', when(since, TZ))
    .replace('{{MATERIAL}}', projects.map(p => p.material).join('\n\n'));
  if (dry) {
    writeFileSync(join(STATE, 'prompt.txt'), prompt);
    console.error(`prompt in ${join(STATE, 'prompt.txt')}`);
    return;
  }

  let sections;
  let where = '';
  try {
    const a = runAgent(prompt, config.standup.model);
    console.error(`${config.standup.model}, $${a.cost?.toFixed(2)}`);
    sections = a.text === 'NOTHING' ? [] : splitSections(a.text, config.projects);
    // Only for a digest that is sent: a printed one is a trial, and would leave a tab a time.
    const tab = send && config.use.orca ? leaveInOrca(a.sessionId, config.standup.model, today) : undefined;
    where = tab ? `Go on in Orca: ${tab}` : `<code>cd ${KIT.replace(HOME, '~')} &amp;&amp; claude --resume ${a.sessionId}</code>`;
  } catch (e) {
    // Never silent: the plain list goes out instead.
    console.error(e.message);
    sections = fallback(projects);
    where = `(the session failed: ${e.message.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')})`;
  }

  const header = `<b>Standup ${today}</b>, since ${when(since, TZ)}`;
  const messages = sections.length ? toMessages(header, sections) : [`${header}\nNothing moved, and nothing is in progress.`];
  const last = messages.length - 1;
  if (messages[last].length + where.length + 2 <= 4000) messages[last] += `\n\n${where}`;
  else messages.push(where);
  console.log(messages.map(plain).join('\n\n'));
  if (!send) return;
  for (const m of messages) await sendTelegram(m);
  writeFileSync(lastFile, now.toISOString());
  writeFileSync(join(STATE, 'digests', `${today}.txt`), sections.map(s => `## ${s.name}\n${s.text}`).join('\n\n'));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(e => { console.error(e.message); process.exit(1); });
}
