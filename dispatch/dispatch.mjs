// Unattended runs: starts the issues labelled `gate:auto`, each in its own worktree
// with its own Claude session, up to each project's daily limit. A run ends in a pull
// request, in a stop (the issue needs the user after all, and is now `gate:manual`) or
// in a close (it no longer applies). Nothing is merged or deployed. The morning brief
// reports the runs. Started on workday nights by the devbox timer (HOW-IT-WORKS.md).
//
//   node dispatch/dispatch.mjs                # print the settings, the last runs and what would start; run nothing
//   node dispatch/dispatch.mjs --run          # start them
//   node dispatch/dispatch.mjs --repo myapp   # only this project (name or owner/name); repeatable
//   node dispatch/dispatch.mjs --limit 5      # today's limit for every project, instead of the configured ones
//
// Everything it decides with is in ~/.config/agent-tracking/config (config.mjs): the
// model, how many run at once and for how long, where the worktrees go, and the
// projects in priority order with their runs a day. The order is the project, then the
// issue's priority, then age. Issues that are `now` or `blocked` are skipped. A
// worktree is removed once its issue is closed.
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { all, githubToken, readRuns, runLine, runsFile } from '../brief/brief.mjs';
import { CONFIG_FILE, describe, loadConfig } from '../config.mjs';
import { GATES, labelsOf, localDate } from '../digest/digest.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const HOME = homedir();
const TZ = process.env.DIGEST_TZ || 'Europe/Kyiv';
const DAY = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------- pure logic

// What may start, in order: `gate:auto` issues nobody is on and nothing holds back.
// The projects go in the order of the settings file; within one, by priority and then
// oldest first.
export function queue(repos) {
  const prio = i => labelsOf(i).find(l => /^p[1-3]$/.test(l)) ?? 'p9';
  return repos.flatMap(({ cfg, open }) => open
    .filter(i => !i.pull_request)
    .filter(i => {
      const l = labelsOf(i);
      return l.includes('gate:auto') && GATES.filter(g => l.includes(g)).length === 1 && !l.includes('now') && !l.includes('blocked');
    })
    .map(issue => ({ cfg, issue })))
    .sort((a, b) => (a.cfg.order ?? 0) - (b.cfg.order ?? 0) || prio(a.issue).localeCompare(prio(b.issue)) || a.issue.created_at.localeCompare(b.issue.created_at));
}

// How the session says it ended: the last `RESULT:` line of its reply.
export function parseResult(text) {
  const m = [...(text ?? '').matchAll(/^\s*RESULT:\s*(PR|STOPPED|CLOSED)\b[:\s]*(.*)$/gim)].at(-1);
  if (!m) return { outcome: 'unclear', detail: (text ?? '').trim().slice(-300) };
  return { outcome: { PR: 'pr', STOPPED: 'stopped', CLOSED: 'closed' }[m[1].toUpperCase()], detail: m[2].trim() };
}

export const startedOn = (runs, day, tz) => runs.filter(r => localDate(new Date(r.started), tz) === day).length;

// What starts now: the queue in its order, each project up to what is left of its
// limit today (`left`, by repo name).
export function pick(waiting, left) {
  const room = { ...left };
  return waiting.filter(({ cfg }) => room[cfg.name]-- > 0);
}

// ---------------------------------------------------------------- I/O

const clip = (s, n) => (s && s.length > n ? `${s.slice(0, n)}…` : s ?? '');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const ghCli = (...args) => execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

function claude(cwd, prompt, sessionId, runs) {
  return new Promise(resolve => {
    // The user's own Claude settings, with the model and the permission mode the settings file names.
    const child = spawn('claude', ['-p', '--session-id', sessionId, '--output-format', 'json', '--model', runs.model, '--permission-mode', runs.permissionMode], { cwd });
    let out = '', err = '', timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGTERM'); }, runs.hours * 3600000);
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    child.on('error', e => { clearTimeout(timer); resolve({ error: e.message }); });
    child.on('close', code => {
      clearTimeout(timer);
      let json;
      try { json = JSON.parse(out); } catch { json = null; }
      if (timedOut) resolve({ error: `timed out after ${runs.hours} hours` });
      else if (code !== 0 || !json || json.is_error) resolve({ error: `claude failed (exit ${code}): ${clip((json?.result ?? err).trim(), 300)}` });
      else resolve({ text: json.result.trim(), cost: json.total_cost_usd, turns: json.num_turns });
    });
    child.stdin.end(prompt);
  });
}

// Worktrees of closed issues are done with: merged, rejected or closed by the run.
function prune(cfg, open, worktrees) {
  const dir = join(worktrees, cfg.name);
  if (!existsSync(dir)) return;
  const openNumbers = new Set(open.map(i => String(i.number)));
  for (const n of readdirSync(dir)) {
    if (openNumbers.has(n)) continue;
    try {
      git(cfg.checkout, 'worktree', 'remove', '--force', join(dir, n));
      git(cfg.checkout, 'branch', '-D', `auto/${n}`);
      console.error(`${cfg.name}: removed the worktree of #${n} (closed)`);
    } catch (e) { console.error(`${cfg.name}: could not remove the worktree of #${n}: ${clip(e.stderr || e.message, 200)}`); }
  }
}

// A run that failed leaves the issue to the user, so it is not tried again every night.
function handOver({ cfg, issue }, run) {
  const n = String(issue.number);
  for (const args of [['--add-label', 'gate:manual'], ['--remove-label', 'gate:auto'], ['--remove-label', 'now']]) {
    try { ghCli('issue', 'edit', n, '-R', cfg.repo, ...args); } catch { /* the label was not there */ }
  }
  try {
    ghCli('issue', 'comment', n, '-R', cfg.repo, '--body',
      `gate: auto → manual: the unattended run on this issue failed (${run.detail}). Nothing was merged. To see how far it got: \`cd ${run.worktree.replace(HOME, '~')} && claude --resume ${run.sessionId}\`.`);
  } catch (e) { console.error(`${cfg.name}: could not comment on #${n}: ${clip(e.stderr || e.message, 200)}`); }
}

// `runs` is the settings file's part about the runs (config.mjs).
export async function runOne(pick, template, runs) {
  const { cfg, issue } = pick;
  const branch = `auto/${issue.number}`;
  const worktree = join(runs.worktrees, cfg.name, String(issue.number));
  const sessionId = randomUUID();
  const run = { issue: issue.number, title: issue.title, started: new Date().toISOString(), sessionId, worktree, model: runs.model };
  try {
    mkdirSync(dirname(worktree), { recursive: true });
    git(cfg.checkout, 'worktree', 'add', '-b', branch, worktree, 'origin/HEAD');
  } catch (e) {
    // Nothing ran, so the issue is left as it is: this is the setup's problem, not the issue's.
    console.error(`${cfg.name} #${issue.number}: no worktree, not started: ${clip(e.stderr || e.message, 300)}`);
    return { ...run, outcome: 'not started' };
  }
  console.error(`${cfg.name} #${issue.number}: started (${issue.title})`);
  const prompt = template.replaceAll('{{REPO}}', cfg.repo).replaceAll('{{NUMBER}}', issue.number)
    .replaceAll('{{BRANCH}}', branch).replaceAll('{{TITLE}}', issue.title);
  const r = await claude(worktree, prompt, sessionId, runs);
  Object.assign(run, r.error ? { outcome: 'failed', detail: r.error } : { ...parseResult(r.text), cost: r.cost, turns: r.turns }, { ended: new Date().toISOString() });
  if (run.outcome === 'failed') handOver(pick, run);
  mkdirSync(dirname(runsFile(cfg.name)), { recursive: true });
  appendFileSync(runsFile(cfg.name), `${JSON.stringify(run)}\n`);
  console.error(`${cfg.name} #${issue.number}: ${run.outcome}${run.detail ? `: ${clip(run.detail, 200)}` : ''}${run.cost ? ` ($${run.cost.toFixed(2)}, ${run.turns} turns)` : ''}`);
  return run;
}

async function main() {
  const args = process.argv.slice(2);
  const run = args.includes('--run');
  const only = args.flatMap((a, i) => (a === '--repo' ? [args[i + 1]] : []));
  const limitArg = args.flatMap((a, i) => (a === '--limit' ? [args[i + 1]] : []))[0];
  if (limitArg !== undefined && !/^\d+$/.test(limitArg)) throw new Error(`--limit takes a number, not "${limitArg}"`);
  const config = loadConfig();
  const now = new Date();
  const token = githubToken();
  const repos = config.projects.filter(r => !only.length || only.includes(r.name) || only.includes(r.repo));
  console.error(`settings (${CONFIG_FILE.replace(HOME, '~')}):\n${describe(config).map(l => `  ${l}`).join('\n')}`);

  const gathered = [];
  for (const cfg of repos) {
    const open = (await all(token, `/repos/${cfg.repo}/issues?state=open`)).filter(i => !i.pull_request);
    if (run) {
      try { git(cfg.checkout, 'fetch', '-q', 'origin'); } catch (e) { console.error(`${cfg.name}: git fetch failed: ${clip(e.stderr || e.message, 200)}`); }
      prune(cfg, open, config.runs.worktrees);
    }
    gathered.push({ cfg, open });
  }
  // An issue whose worktree is still there has had its run: it is not started twice.
  const waiting = queue(gathered).filter(({ cfg, issue }) => !existsSync(join(config.runs.worktrees, cfg.name, String(issue.number))));
  const today = localDate(now, TZ);
  const left = {};
  const said = repos.map(cfg => {
    const limit = limitArg !== undefined ? Number(limitArg) : cfg.runs;
    const done = startedOn(readRuns(cfg.name), today, TZ);
    left[cfg.name] = limit - done;
    return `${cfg.name} ${done} of ${limit}`;
  });
  const picks = pick(waiting, left);
  console.error(`started today: ${said.join(', ')}; ${waiting.length} in the queue, ${picks.length} to start`);
  if (!run) {
    const last = repos.flatMap(cfg => readRuns(cfg.name).filter(r => now - Date.parse(r.started) < DAY).map(r => `${cfg.name} ${runLine(r).slice(2)}`));
    console.log(`\nruns in the last 24 hours:${last.length ? '' : ' none'}`);
    for (const l of last) console.log(`  ${l}`);
    console.log(`\nthe queue (${picks.length} would start now):${waiting.length ? '' : ' empty'}`);
    for (const { cfg, issue } of waiting) {
      console.log(`${picks.some(p => p.issue === issue) ? 'start' : '  -  '} ${cfg.name} #${issue.number} [${labelsOf(issue).filter(l => /^p[1-3]$/.test(l)).join('') || 'no priority'}] ${issue.title}`);
    }
    return;
  }

  const template = readFileSync(join(HERE, 'prompt.md'), 'utf8');
  const results = [];
  let failed = false;
  // A few at a time. After a failure nothing new starts: the cause is as likely
  // the setup (claude logged out, a usage limit) as the issue.
  const worker = async () => {
    while (picks.length && !failed) {
      const r = await runOne(picks.shift(), template, config.runs);
      results.push(r);
      if (r.outcome === 'failed' || r.outcome === 'not started') failed = true;
    }
  };
  await Promise.all(Array.from({ length: config.runs.atOnce }, worker));
  if (failed) throw new Error(`a run failed (${results.filter(r => r.outcome === 'failed' || r.outcome === 'not started').map(r => `#${r.issue}`).join(', ')}); ${picks.length} not started`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(e => { console.error(e.message); process.exit(1); });
}
