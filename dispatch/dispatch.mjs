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
// model, how many run at once and for how long, and the projects in priority order
// with their runs a day. The order is the project, then the issue's priority, then
// age. Issues that are `now` or `blocked` are skipped.
//
// With `orca on` each run is a session in Orca: a workspace linked to its issue, with
// Claude running in a tab the user can watch (orca.mjs). Otherwise it is `claude -p`
// in a plain git worktree. Either is removed once its issue is closed.
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { all, githubToken, readRuns, runLine, runsFile } from '../brief/brief.mjs';
import { CONFIG_FILE, describe, loadConfig, staleTimers } from '../config.mjs';
import { GATES, labelsOf, localDate } from '../digest/digest.mjs';
import { closeSession, createWorkspace, markWorkspace, openSession, orcaReady, removeWorkspace, startSession, watchSession } from '../orca.mjs';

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

// Where a run of this issue worked, if that is still there: it is not started twice.
const ranIn = (cfg, number, runs) => [
  join(runs.worktrees, cfg.name, String(number)),
  ...readRuns(cfg.name).filter(r => r.issue === number && r.worktree).map(r => r.worktree),
].find(existsSync);

// Worktrees of closed issues are done with: merged, rejected or closed by the run.
function prune(cfg, open, runs) {
  const openNumbers = new Set(open.map(i => String(i.number)));
  const dir = join(runs.worktrees, cfg.name);
  for (const n of existsSync(dir) ? readdirSync(dir) : []) {
    if (openNumbers.has(n)) continue;
    try {
      git(cfg.checkout, 'worktree', 'remove', '--force', join(dir, n));
      git(cfg.checkout, 'branch', '-D', `auto/${n}`);
      console.error(`${cfg.name}: removed the worktree of #${n} (closed)`);
    } catch (e) { console.error(`${cfg.name}: could not remove the worktree of #${n}: ${clip(e.stderr || e.message, 200)}`); }
  }
  // The same for the workspaces Orca made, with their tabs.
  for (const r of readRuns(cfg.name)) {
    if (!r.orca || openNumbers.has(String(r.issue)) || !existsSync(r.worktree)) continue;
    try {
      removeWorkspace(r.worktree);
      console.error(`${cfg.name}: removed the Orca workspace ${r.orca} (#${r.issue} is closed)`);
    } catch (e) { console.error(`${cfg.name}: could not remove the Orca workspace ${r.orca}: ${clip(e.message, 200)}`); }
  }
}

// The run as a live session in its Orca workspace. The prompt goes through a file
// beside the run records. A session that runs out of time is stopped, and reopened
// so that the user can still go on with it.
async function sessionInOrca(run, prompt, runs, promptFile) {
  const flags = ['--model', runs.model, '--permission-mode', runs.permissionMode];
  mkdirSync(dirname(promptFile), { recursive: true });
  writeFileSync(promptFile, prompt);
  let tab;
  try {
    tab = startSession({ path: run.worktree, title: `run #${run.issue}`, sessionId: run.sessionId, promptFile, flags });
  } catch (e) { return { error: `could not start the session in Orca: ${clip(e.message, 300)}` }; }
  const r = await watchSession({ sessionId: run.sessionId, done: text => parseResult(text).outcome !== 'unclear', timeout: runs.hours * 3600000, timing: runs.timing });
  if (r.timedOut) {
    try {
      closeSession(tab);
      openSession({ path: run.worktree, title: `run #${run.issue}`, sessionId: run.sessionId, flags });
    } catch (e) { console.error(`#${run.issue}: could not stop the session in Orca: ${clip(e.message, 200)}`); }
    return { error: `timed out after ${runs.hours} hours` };
  }
  return r.error ? { error: clip(r.error, 300) } : { text: r.text };
}

// What the user finds on the board: the workspace marked with how the run ended. The
// session is already there, in its tab. A slip here does not undo the run.
function leaveInOrca(run) {
  const [status, note] = {
    pr: ['in-review', `PR ${run.detail}`],
    closed: ['completed', `Closed the issue: ${run.detail}`],
    stopped: ['in-progress', `Stopped, needs you: ${run.detail}`],
    failed: ['in-progress', `Failed: ${run.detail}`],
  }[run.outcome] ?? ['in-progress', `Ended without saying how: ${run.detail}`];
  try {
    markWorkspace(run.worktree, { status, comment: clip(note.replace(/\s+/g, ' '), 200), unread: true });
  } catch (e) { console.error(`#${run.issue}: could not mark the workspace in Orca: ${clip(e.message, 200)}`); }
}

// Where the user goes on with a run's session.
const whereToGoOn = run => (run.orca
  ? `its session is open in Orca, in the workspace \`${run.orca}\``
  : `\`cd ${run.worktree.replace(HOME, '~')} && claude --resume ${run.sessionId}\``);

// A run that failed leaves the issue to the user, so it is not tried again every night.
function handOver({ cfg, issue }, run) {
  const n = String(issue.number);
  for (const args of [['--add-label', 'gate:manual'], ['--remove-label', 'gate:auto'], ['--remove-label', 'now']]) {
    try { ghCli('issue', 'edit', n, '-R', cfg.repo, ...args); } catch { /* the label was not there */ }
  }
  try {
    ghCli('issue', 'comment', n, '-R', cfg.repo, '--body',
      `gate: auto → manual: the unattended run on this issue failed (${run.detail}). Nothing was merged. To see how far it got: ${whereToGoOn(run)}.`);
  } catch (e) { console.error(`${cfg.name}: could not comment on #${n}: ${clip(e.stderr || e.message, 200)}`); }
}

// `runs` is the settings file's part about the runs (config.mjs), with `orca` on or off.
export async function runOne(pick, template, runs) {
  const { cfg, issue } = pick;
  const sessionId = randomUUID();
  const run = { issue: issue.number, title: issue.title, started: new Date().toISOString(), sessionId, model: runs.model };
  let branch;
  try {
    if (runs.orca) {
      const name = `auto-${issue.number}`;
      const made = createWorkspace({
        checkout: cfg.checkout, name, issue: issue.number, comment: `Unattended run of #${issue.number}, going since ${run.started.slice(0, 16).replace('T', ' ')} UTC`,
        base: git(cfg.checkout, 'rev-parse', '--abbrev-ref', 'origin/HEAD').trim(),
      });
      Object.assign(run, { worktree: made.path, orca: name });
      branch = made.branch;
    } else {
      branch = `auto/${issue.number}`;
      run.worktree = join(runs.worktrees, cfg.name, String(issue.number));
      mkdirSync(dirname(run.worktree), { recursive: true });
      git(cfg.checkout, 'worktree', 'add', '-b', branch, run.worktree, 'origin/HEAD');
    }
  } catch (e) {
    // Nothing ran, so the issue is left as it is: this is the setup's problem, not the issue's.
    console.error(`${cfg.name} #${issue.number}: no worktree, not started: ${clip(e.stderr || e.message, 300)}`);
    return { ...run, outcome: 'not started' };
  }
  const { worktree } = run;
  console.error(`${cfg.name} #${issue.number}: started (${issue.title})`);
  const prompt = template.replaceAll('{{REPO}}', cfg.repo).replaceAll('{{NUMBER}}', issue.number)
    .replaceAll('{{BRANCH}}', branch).replaceAll('{{TITLE}}', issue.title);
  const r = runs.orca
    ? await sessionInOrca(run, prompt, runs, join(dirname(runsFile(cfg.name)), 'prompts', `${issue.number}.txt`))
    : await claude(worktree, prompt, sessionId, runs);
  Object.assign(run, r.error ? { outcome: 'failed', detail: r.error } : { ...parseResult(r.text), cost: r.cost, turns: r.turns }, { ended: new Date().toISOString() });
  if (runs.orca) leaveInOrca(run);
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
  const settings = { ...config.runs, orca: config.use.orca };
  console.error(`settings (${CONFIG_FILE.replace(HOME, '~')}):\n${describe(config).map(l => `  ${l}`).join('\n')}`);
  for (const l of staleTimers(config)) console.error(`  warning: ${l}`);
  if (settings.orca && !orcaReady()) {
    // No second way of running: what starts must be on the user's board.
    const down = 'Orca is not running on this machine (its server comes back when the Orca app connects to it again)';
    if (run) throw new Error(`${down}, so nothing was started`);
    console.error(`  ${down}: the runs would not start`);
  }

  const gathered = [];
  for (const cfg of repos) {
    const open = (await all(token, `/repos/${cfg.repo}/issues?state=open`)).filter(i => !i.pull_request);
    if (run) {
      try { git(cfg.checkout, 'fetch', '-q', 'origin'); } catch (e) { console.error(`${cfg.name}: git fetch failed: ${clip(e.stderr || e.message, 200)}`); }
      prune(cfg, open, settings);
    }
    gathered.push({ cfg, open });
  }
  // An issue whose worktree is still there has had its run: it is not started twice.
  const waiting = queue(gathered).filter(({ cfg, issue }) => !ranIn(cfg, issue.number, settings));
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
      const r = await runOne(picks.shift(), template, settings);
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
