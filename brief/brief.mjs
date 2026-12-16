// Morning brief: an agent session per active repo reads the issues' stories and
// writes what matters today; the sections go out as one Telegram message. Each
// session is left as a tab in Orca for the user to carry on with (`orca on` in the
// settings file), or else the section ends with the command that resumes it. The
// session runs the due verify and recheck checks itself, in auto mode.
// Runs on the devbox from the timer (HOW-IT-WORKS.md), not in GitHub Actions.
//
//   node brief/brief.mjs                 # print the brief, send nothing (default for now)
//   node brief/brief.mjs --send          # also send it to Telegram
//   node brief/brief.mjs --repo myapp    # only this repo (name or owner/name); repeatable
//   node brief/brief.mjs --force         # include repos even when nothing happened
//   node brief/brief.mjs --dry           # write each repo's prompt to its state dir, run no agent
//
// The projects and the model come from ~/.config/agent-tracking/config
// (config.mjs). State (when each repo was
// last briefed, and past briefs) lives in ~/.local/state/agent-tracking/brief/.
// A repo takes part when something happened since its last brief, when a recheck
// or verify date came due since then, or on Monday when anything is overdue. The
// timer runs on workdays, so Monday's brief covers the weekend.
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../config.mjs';
import { labelsOf, localDate, parseVerify, parseWaiting, summarize } from '../digest/digest.mjs';
import { closeSession, openSession } from '../orca.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const HOME = homedir();
const DAY = 24 * 60 * 60 * 1000;
const TZ = process.env.DIGEST_TZ || 'Europe/Kyiv';
const STATE = process.env.AGENT_TRACKING_STATE || join(HOME, '.local/state/agent-tracking/brief');
// Where the unattended runs (dispatch/) record how each one ended, for the brief to report.
const RUNS = process.env.AGENT_TRACKING_RUNS || join(HOME, '.local/state/agent-tracking/dispatch');
const PREVIOUS_BRIEFS = 3;
const MAX_STORIES = 25;
// The session runs like the user's own: their settings, in auto mode, so it can
// read production to run the checks. It never edits the checkout. Its model is the
// settings file's `brief-model`.
const PERMISSIONS = ['--permission-mode', 'auto', '--disallowedTools', 'Edit', 'Write', 'NotebookEdit'];

// ---------------------------------------------------------------- pure logic

export const runsFile = name => join(RUNS, name, 'runs.jsonl');
export function readRuns(name) {
  const file = runsFile(name);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
}

// One line per unattended run, for the material.
export function runLine(r) {
  const how = {
    pr: `opened ${r.detail}, waiting for the user's merge`,
    stopped: `stopped, the issue needs the user: ${r.detail}`,
    closed: `closed the issue: ${r.detail}`,
    failed: `FAILED: ${r.detail}`,
  }[r.outcome] ?? `ended without saying how; its last words: ${r.detail}`;
  // Where to go on with a run that did not end in a pull request: its workspace in Orca, or the command.
  const resume = r.outcome === 'pr' || r.outcome === 'closed' ? ''
    : r.orca ? ` Go on with it in Orca: workspace \`${r.orca}\`.`
      : ` Resume: \`cd ${r.worktree.replace(HOME, '~')} && claude --resume ${r.sessionId}\``;
  // What it ran on and what it took, so the cost of the runs is never a surprise.
  const took = [r.model, r.cost ? `$${r.cost.toFixed(2)}` : '', r.ended ? `${Math.round((Date.parse(r.ended) - Date.parse(r.started)) / 60000)} min` : ''].filter(Boolean).join(', ');
  return `- #${r.issue} ${r.title}: ${how}.${took ? ` (${took})` : ''}${resume}`;
}

// The runs' lines and what they cost together.
export function runLines(runs) {
  const cost = runs.reduce((n, r) => n + (r.cost ?? 0), 0);
  return [...runs.map(runLine), `Together: ${runs.length} ${runs.length === 1 ? 'run' : 'runs'}${cost ? `, $${cost.toFixed(2)}` : ''}.`];
}

const clip = (s, n) => (s && s.length > n ? `${s.slice(0, n)}…` : s ?? '');
const ago = (now, iso) => Math.floor((now - Date.parse(iso)) / DAY);

// Which repos speak today, and why. `since` is the last brief's time.
export function shouldBrief({ since, now, tz, activity, open, verify, runs = [] }) {
  const today = localDate(now, tz);
  const sinceDay = localDate(since, tz);
  const dates = [
    ...open.map(i => parseWaiting(i.body).recheck),
    ...verify.map(i => parseVerify(i.body).on),
  ].filter(Boolean);
  const reasons = [];
  if (activity) reasons.push('activity');
  if (runs.length) reasons.push('unattended runs');
  if (dates.some(d => d > sinceDay && d <= today)) reasons.push('came due');
  const monday = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short' }).format(now) === 'Mon';
  if (monday && dates.some(d => d <= today)) reasons.push('Monday, overdue items');
  return reasons;
}

// The material handed to the agent: full stories for the issues that matter
// today, one line for the rest, and what moved in PRs and commits.
export function material({ now, since, open, closedSince, verify, comments, pulls, commits, facts, runs = [] }) {
  const out = [];
  const head = i => `#${i.number} ${i.title} [${labelsOf(i).join(', ') || 'no labels'}]`;
  const story = i => {
    const cs = comments.get(i.number) ?? [];
    return [
      `### ${head(i)}`,
      `${i.state === 'closed' ? `closed ${i.closed_at.slice(0, 10)}` : 'open'}, opened ${i.created_at.slice(0, 10)}, last update ${ago(now, i.updated_at)} days ago`,
      clip(i.body, 1500),
      ...(cs.length > 8 ? [`(${cs.length - 8} earlier comments not shown)`] : []),
      ...cs.slice(-8).map(c => `— comment ${c.created_at.slice(0, 16).replace('T', ' ')}:\n${clip(c.body, 1200)}`),
    ].join('\n');
  };
  const storied = new Set(comments.keys());
  out.push('## Facts from the labels and dates (complete; do not skip any of these)');
  const fact = (title, list, fmt) => list.length && out.push(`${title}:`, ...list.map(fmt));
  fact('Recheck due', facts.due, i => `- #${i.number} recheck ${i.recheck}, waiting on ${i.who ?? '?'}`);
  fact('Verify due', facts.verifyDue, i => `- #${i.number} verify on ${i.on}`);
  fact('`now` with no update for a week', facts.quiet, i => `- #${i.number} quiet ${i.days} days`);
  fact('p1 with no state', facts.p1NoState, i => `- #${i.number}`);
  fact('Label problems', facts.labelProblems, i => `- #${i.number} ${i.problem}`);
  fact('No gate and nobody on it (no night run takes these)', facts.noGate, i => `- #${i.number} ${i.title}`);
  out.push(`Open: ${open.length}. Closed since the last brief: ${closedSince.length}.`, '');

  if (runs.length) out.push('## Unattended runs since the last brief (`gate:auto` issues started with nobody watching)', ...runLines(runs), '');

  out.push('## Issue stories (issues that moved since the last brief, are due, or are in progress)');
  for (const i of [...open, ...closedSince, ...verify]) if (storied.has(i.number)) { out.push(story(i), ''); storied.delete(i.number); }

  out.push('## Other open issues (one line each)');
  for (const i of open) if (!comments.has(i.number)) out.push(`- ${head(i)}, last update ${ago(now, i.updated_at)} days ago`);
  out.push('');

  out.push('## Pull requests updated since the last brief');
  if (!pulls.length) out.push('none');
  for (const p of pulls) {
    const state = p.merged_at ? `merged ${p.merged_at.slice(0, 16).replace('T', ' ')}` : p.state === 'open' ? (p.draft ? 'open, draft' : 'open') : 'closed unmerged';
    out.push(`- PR #${p.number} ${p.title} (${state}): ${clip((p.body ?? '').replace(/\s+/g, ' '), 300)}`);
  }
  out.push('', '## Commits on the default branch since the last brief');
  out.push(...(commits.length ? commits.map(c => `- ${c.sha.slice(0, 7)} ${c.commit.message.split('\n')[0]}`) : ['none']));
  return out.join('\n');
}

// Telegram HTML: escape, turn the small Markdown subset the prompt allows (**bold**,
// `code`, "- " bullets) into Telegram's, link `#123` (GitHub redirects an issue URL to
// the PR when it is one) and keep the session line copyable.
export function toTelegram(sections) {
  const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const md = s => s
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
    .replace(/^[ \t]*[-*] /gm, '• ');
  return sections.map(s => {
    const body = md(esc(s.text)).replace(/(^|[\s([])#(\d+)\b/g, (_, pre, n) => `${pre}<a href="https://github.com/${s.repo}/issues/${n}">#${n}</a>`);
    // Where to go on with the session: its tab in Orca when it was left there, else the command.
    const resume = s.orcaTab ? `\nGo on in Orca: ${esc(s.name)} › ${esc(s.orcaTab)}`
      : s.sessionId ? `\n<code>cd ${esc(s.checkout.replace(HOME, '~'))} &amp;&amp; claude --resume ${s.sessionId}</code>` : '';
    return `<b>${esc(s.title)}</b>\n${body}${resume}`;
  }).join('\n\n');
}

// Telegram takes 4096 characters a message. Repos go together while they fit; a repo
// too long for one message is split between lines, never inside one, because every
// tag above opens and closes on its own line.
export function toMessages(header, sections, limit = 4000) {
  const messages = [];
  let cur = header;
  const put = block => {
    if (cur && cur.length + 2 + block.length <= limit) { cur += `\n\n${block}`; return; }
    // A repo that fits a message of its own starts one; a longer one fills this one first.
    if (block.length <= limit) { if (cur) messages.push(cur); cur = block; return; }
    let sep = '\n\n';
    for (const line of block.split('\n')) {
      const l = line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
      if (cur && cur.length + sep.length + l.length > limit) { messages.push(cur); cur = ''; }
      cur = cur ? `${cur}${sep}${l}` : l;
      sep = '\n';
    }
  };
  for (const s of sections) put(toTelegram([s]));
  if (cur) messages.push(cur);
  return messages;
}

export const plain = html => html.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

// ---------------------------------------------------------------- I/O

export function githubToken() {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN;
  const file = join(HOME, '.gh-token.txt');
  if (existsSync(file)) return readFileSync(file, 'utf8').trim();
  return execFileSync('gh', ['auth', 'token'], { encoding: 'utf8' }).trim();
}

// GitHub reads are retried: a request can land on a pooled connection that went stale
// while an agent ran, and fail with EPIPE or ECONNRESET without ever reaching GitHub.
async function gh(token, path, tries = 5) {
  for (let attempt = 1; ; attempt++) {
    let res;
    try {
      res = await fetch(`https://api.github.com${path}`, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
      });
    } catch (e) {
      if (attempt >= tries) throw e;
      await sleep(2000 * attempt ** 2);
      continue;
    }
    if (res.ok) return res.json();
    const body = (await res.text()).slice(0, 200);
    if ((res.status >= 500 || res.status === 429) && attempt < tries) { await sleep(2000 * attempt ** 2); continue; }
    throw new Error(`GitHub GET ${path} → ${res.status}: ${body}`);
  }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

export async function all(token, path) {
  const out = [];
  for (let page = 1; ; page++) {
    const batch = await gh(token, `${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
    out.push(...batch);
    if (batch.length < 100) return out;
  }
}

async function gather(token, { repo }, since, now) {
  const iso = since.toISOString();
  const noPR = list => list.filter(i => !i.pull_request);
  const [open, recent, verify, pulls, commits] = await Promise.all([
    all(token, `/repos/${repo}/issues?state=open`).then(noPR),
    all(token, `/repos/${repo}/issues?state=closed&since=${iso}`).then(noPR),
    all(token, `/repos/${repo}/issues?state=closed&labels=verify`).then(noPR),
    gh(token, `/repos/${repo}/pulls?state=all&sort=updated&direction=desc&per_page=50`),
    gh(token, `/repos/${repo}/commits?since=${iso}&per_page=50`),
  ]);
  const closedSince = recent.filter(i => Date.parse(i.closed_at) >= since.getTime());
  const facts = summarize({ open, closed: closedSince, verify, now, tz: TZ });
  const moved = i => Date.parse(i.updated_at) >= since.getTime();
  const pick = [
    ...facts.due, ...facts.verifyDue, ...facts.quiet,
    ...open.filter(moved), ...closedSince, ...verify.filter(moved),
    ...open.filter(i => labelsOf(i).includes('now')),
  ].map(i => i.number);
  const storied = [...new Set(pick)].slice(0, MAX_STORIES);
  const comments = new Map(await Promise.all(storied.map(async n => [n, await all(token, `/repos/${repo}/issues/${n}/comments`)])));
  const recentPulls = pulls.filter(p => Date.parse(p.updated_at) >= since.getTime());
  const activity = open.some(moved) || closedSince.length > 0 || recentPulls.length > 0 || commits.length > 0;
  return { open, closedSince, verify, comments, pulls: recentPulls, commits, facts, activity };
}

function stateFor(name) {
  const dir = join(STATE, name);
  mkdirSync(join(dir, 'briefs'), { recursive: true });
  const lastFile = join(dir, 'last-run');
  const previous = readdirSync(join(dir, 'briefs')).sort().slice(-PREVIOUS_BRIEFS)
    .map(f => `### Brief of ${f.replace('.txt', '')}\n${readFileSync(join(dir, 'briefs', f), 'utf8')}`);
  return {
    since: existsSync(lastFile) ? new Date(readFileSync(lastFile, 'utf8').trim()) : null,
    previous,
    save(now, text) {
      writeFileSync(lastFile, now.toISOString());
      writeFileSync(join(dir, 'briefs', `${localDate(now, TZ)}.txt`), text);
    },
  };
}

// The brief's session as a tab in the project's main workspace in Orca, in place of
// yesterday's. Returns the tab's title, or nothing when Orca could not take it: the
// brief then carries the resume command as before, because it must go out either way.
function leaveInOrca(cfg, sessionId, model, day) {
  const file = join(STATE, cfg.name, 'tab');
  try { if (existsSync(file)) closeSession(readFileSync(file, 'utf8').trim()); } catch { /* the user closed it already */ }
  try {
    const title = `Brief ${day}`;
    writeFileSync(file, openSession({ path: cfg.checkout, title, sessionId, flags: ['--model', model] }));
    return title;
  } catch (e) {
    console.error(`${cfg.name}: could not leave the session in Orca: ${clip(e.message, 200)}`);
    return undefined;
  }
}

function runAgent(cfg, prompt, model) {
  // So `git log origin/HEAD` in the session sees what was merged overnight.
  spawnSync('git', ['fetch', '-q', 'origin'], { cwd: cfg.checkout, timeout: 60 * 1000 });
  const sessionId = randomUUID();
  const r = spawnSync('claude', [
    '-p', '--session-id', sessionId, '--output-format', 'json', '--model', model,
    ...PERMISSIONS,
  ], { cwd: cfg.checkout, input: prompt, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 60 * 60 * 1000 });
  let out;
  try { out = JSON.parse(r.stdout); } catch { out = null; }
  if (r.status !== 0 || !out || out.is_error) {
    throw new Error(`claude failed (exit ${r.status}): ${clip(out?.result ?? r.stderr ?? r.error?.message ?? '', 300)}`);
  }
  return { sessionId, text: out.result.trim(), cost: out.total_cost_usd, turns: out.num_turns };
}

export async function sendTelegram(html) {
  try { await postTelegram(html, true); }
  catch (e) {
    // A formatting slip must not cost the brief: send the same text without formatting.
    if (!/can't parse entities/.test(e.message)) throw e;
    console.error(`${e.message}; sent as plain text`);
    await postTelegram(plain(html), false);
  }
}

async function postTelegram(text, html) {
  const env = Object.fromEntries(readFileSync(join(HOME, '.config/agent-tracking/telegram.env'), 'utf8')
    .split('\n').map(l => l.match(/^\s*([A-Z_]+)=(.*)$/)).filter(Boolean).map(m => [m[1], m[2].trim()]));
  const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text, ...(html && { parse_mode: 'HTML' }), link_preview_options: { is_disabled: true } }),
  });
  if (!res.ok) throw new Error(`Telegram sendMessage → ${res.status}: ${(await res.text()).slice(0, 300)}`);
}

async function main() {
  const args = process.argv.slice(2);
  const send = args.includes('--send');
  const force = args.includes('--force');
  const dry = args.includes('--dry');
  const only = args.flatMap((a, i) => (a === '--repo' ? [args[i + 1]] : []));
  const now = new Date();
  const token = githubToken();
  const template = readFileSync(join(HERE, 'prompt.md'), 'utf8');
  const config = loadConfig();
  const repos = config.projects.filter(r => !only.length || only.includes(r.name) || only.includes(r.repo));

  // Every repo's material is read before any agent runs, so a long session cannot leave
  // the next repo's reads on stale connections.
  const gathered = [];
  for (const cfg of repos) {
    const state = stateFor(cfg.name);
    const since = state.since ?? new Date(now.getTime() - DAY);
    try {
      gathered.push({ cfg, state, since, g: await gather(token, cfg, since, now) });
    } catch (e) {
      // Still briefed: the agent reads the issues itself.
      console.error(`${cfg.name}: could not read GitHub: ${e.message}${e.cause ? ` (${e.cause.code ?? e.cause.message})` : ''}; the agent reads it instead`);
      gathered.push({ cfg, state, since, g: null, error: e.message });
    }
  }

  const sections = [];
  const saves = []; // only once the brief is delivered, so an undelivered brief is never taken as told
  for (const { cfg, state, since, g, error } of gathered) {
    // Runs that ended since the last brief; one still going is in the next brief.
    const runs = readRuns(cfg.name).filter(r => Date.parse(r.ended) >= since.getTime());
    const reasons = g ? shouldBrief({ since, now, tz: TZ, activity: g.activity, open: g.open, verify: g.verify, runs }) : ['material unavailable'];
    if (!reasons.length && !force) { console.error(`${cfg.name}: quiet, skipped`); continue; }
    const body = g
      ? material({ now, since, ...g, runs })
      : `${runs.length ? `Unattended runs since the last brief:\n${runLines(runs).join('\n')}\n\n` : ''}The script could not read GitHub for this repo (${error}), so there is no material. Read it yourself with \`gh\`: the open issues, the issues and PRs updated since the last brief, and the closed issues labelled \`verify\`, with the comments of those that matter. Mention in one line that the brief was put together without the usual material.`;
    const prompt = template
      .replaceAll('{{REPO}}', cfg.repo).replace('{{TODAY}}', localDate(now, TZ))
      .replace('{{SINCE}}', state.since ? since.toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : 'never (this is the first)')
      .replace('{{MATERIAL}}', `${body}\n\n## The previous briefs\n${state.previous.join('\n\n') || 'none'}`);
    if (dry) {
      const file = join(STATE, cfg.name, 'prompt.txt');
      writeFileSync(file, prompt);
      console.error(`${cfg.name}: would brief (${reasons.join(', ') || 'forced'}); prompt in ${file}`);
      continue;
    }
    console.error(`${cfg.name}: briefing (${reasons.join(', ') || 'forced'}), ${g?.comments.size ?? 0} stories, ${Math.round(prompt.length / 1000)}k chars of material`);
    try {
      const a = runAgent(cfg, prompt, config.brief.model);
      console.error(`${cfg.name}: ${config.brief.model}, ${a.turns} turns, $${a.cost?.toFixed(2)}`);
      if (a.text === 'NOTHING') { saves.push(() => state.save(now, '(nothing worth saying)')); continue; }
      // Only for a brief that is sent: a printed one is a trial, and would leave a tab a time.
      const orcaTab = send && config.use.orca ? leaveInOrca(cfg, a.sessionId, config.brief.model, localDate(now, TZ)) : undefined;
      sections.push({ ...cfg, ...a, orcaTab });
      saves.push(() => state.save(now, a.text));
    } catch (e) {
      // Never silent: the label facts go out instead.
      const f = g?.facts ?? { due: [], verifyDue: [], quiet: [] };
      const lines = [...f.due.map(i => `#${i.number} recheck ${i.recheck}`), ...f.verifyDue.map(i => `#${i.number} verify due ${i.on}`), ...f.quiet.map(i => `#${i.number} quiet ${i.days} days`)];
      sections.push({ ...cfg, text: `(the agent run failed: ${e.message})\n${g ? lines.join('\n') || 'Nothing due.' : `GitHub could not be read either: ${error}`}` });
    }
  }
  if (sections.length) {
    const messages = toMessages(`<b>${localDate(now, TZ)}</b>`, sections);
    console.log(messages.map(plain).join('\n\n'));
    if (send) for (const m of messages) await sendTelegram(m);
  } else console.error('nothing to brief');
  if (send) for (const save of saves) save();
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(e => { console.error(e.message); process.exit(1); });
}
