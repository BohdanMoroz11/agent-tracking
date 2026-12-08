// Orca from the command line. Orca is the app the user manages their agent sessions
// in; with `orca on` in the settings file, what the timers start shows up there beside
// what the user starts by hand.
//
// An unattended run IS a session in Orca: a workspace of its own, linked to its issue,
// with Claude running in a tab the user can watch and type into. The script only
// starts it and reads the session's transcript to learn how it ended (`watchSession`).
// The brief's sessions run under the script and are left as tabs afterwards.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

function orca(...args) {
  let out;
  try {
    out = execFileSync('orca', [...args, '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 2 * 60 * 1000 });
  } catch (e) {
    // A refused command still answers in JSON, on stdout.
    out = e.stdout || '';
    if (!out.trim().startsWith('{')) throw new Error(`orca ${args[0]} ${args[1]}: ${(e.stderr || e.message).trim().slice(0, 300)}`);
  }
  const r = JSON.parse(out);
  if (!r.ok) throw new Error(`orca ${args[0]} ${args[1]}: ${r.error?.message ?? JSON.stringify(r.error ?? r).slice(0, 300)}`);
  return r.result;
}

// Orca's server on this machine is started by the user's app and stays up when the
// app closes, but nothing brings it back after a reboot until the app connects again.
export function orcaReady() {
  try {
    const { runtime } = orca('status');
    return runtime?.reachable === true && runtime?.state === 'ready';
  } catch { return false; }
}

// A workspace for one issue, cut from `base`. The repo's own setup hook is skipped:
// it runs in a terminal with nothing to tell when it is done, and a run sets up what
// it needs itself.
export function createWorkspace({ checkout, name, issue, comment, base }) {
  const { worktree } = orca('worktree', 'create', '--repo', `path:${checkout}`, '--name', name, '--issue', String(issue),
    '--comment', comment, '--base-branch', base, '--setup', 'skip', '--no-parent');
  return { path: worktree.path, branch: worktree.branch.replace(/^refs\/heads\//, '') };
}

// Board status ids are Orca's defaults: todo, in-progress, in-review, completed.
export function markWorkspace(path, { status, comment, unread }) {
  orca('worktree', 'set', '--worktree', `path:${path}`, ...(status ? ['--workspace-status', status] : []),
    ...(comment ? ['--comment', comment] : []), ...(unread ? ['--unread'] : []));
}

// A tab in a workspace running this command, which Orca types into the tab's shell.
// Returns the tab's handle.
function openTab({ path, title, command }) {
  const r = orca('terminal', 'create', '--worktree', `path:${path}`, '--title', title, '--command', command);
  return r.terminal?.handle ?? r.handle;
}

// A new Claude session in a tab, working on the prompt in `promptFile` (a file, so that
// nothing long or quoted is typed into the shell). `flags` are claude's own: the model
// and permission mode are the caller's, whatever Orca's defaults for a new agent are.
export const startSession = ({ path, title, sessionId, promptFile, flags = [] }) =>
  openTab({ path, title, command: `${['claude', '--session-id', sessionId, ...flags].join(' ')} "$(cat '${promptFile}')"` });

// A session that already ran, as a tab waiting for the user to go on with it.
export const openSession = ({ path, title, sessionId, flags = [] }) =>
  openTab({ path, title, command: ['claude', '--resume', sessionId, ...flags].join(' ') });

export function closeSession(handle) {
  orca('terminal', 'close', '--terminal', handle, '--tab');
}

// Removes the worktree, its tabs and its local branch.
export function removeWorkspace(path) {
  orca('worktree', 'rm', '--worktree', `path:${path}`, '--force');
}

// ---------------------------------------------------------------- how a session in a tab ended

// A session typed into a tab never exits, and Orca's idle signal can fire while it is
// still working, so the end is read from the transcript Claude Code keeps of every
// session: <claude dir>/projects/<folder>/<session id>.jsonl, a line per message.
const transcriptOf = sessionId => {
  const projects = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects');
  return (existsSync(projects) ? readdirSync(projects) : []).map(d => join(projects, d, `${sessionId}.jsonl`)).find(existsSync);
};

// The session's last own message (not a subagent's): its text, whether it closed the
// turn, and whether it is Claude Code reporting a failed request (a usage limit, say).
export function lastMessage(transcript) {
  const lines = transcript.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    let e;
    try { e = JSON.parse(lines[i]); } catch { continue; }
    if (e.type !== 'assistant' || e.isSidechain) continue;
    const text = (e.message?.content ?? []).filter(c => c.type === 'text').map(c => c.text).join('\n').trim();
    return { text, error: e.isApiErrorMessage === true, closed: e.message?.stop_reason !== 'tool_use' };
  }
  return null;
}

const TIMING = { every: 10 * 1000, settle: 20 * 1000, quiet: 10 * 60 * 1000, start: 3 * 60 * 1000 };

// Waits for the session to end and says how: `{ text }` is its last message, `{ error }`
// is what went wrong. `done(text)` tells a finished reply from a pause in the work (the
// session can close a turn while a background task of its own still runs). A reply that
// is not `done` counts as the end only after the session has been quiet for a long while.
export async function watchSession({ sessionId, done, timeout, timing = TIMING }) {
  const began = Date.now();
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  for (;;) {
    await sleep(timing.every);
    const waited = Date.now() - began;
    const file = transcriptOf(sessionId);
    if (!file) {
      if (waited > timing.start) return { error: 'the session did not start in its Orca tab' };
      continue;
    }
    const still = Date.now() - statSync(file).mtimeMs;
    const last = lastMessage(readFileSync(file, 'utf8'));
    if (last?.closed && still >= timing.settle) {
      if (last.error) return { error: `claude failed: ${last.text}` };
      if (done(last.text) || still >= timing.quiet) return { text: last.text };
    }
    if (waited > timeout) return { error: 'timed out', timedOut: true };
  }
}
