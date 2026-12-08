// Orca from the command line. Orca is the app the user manages their agent sessions
// in; with `orca on` in the settings file, what the timers start shows up there beside
// what the user starts by hand: each unattended run in a workspace of its own, linked
// to its issue, and every finished session as a tab the user can type into.
//
// The sessions themselves still run under the script (`claude -p`), which is what
// tells exactly when a run ended, how, and what it cost. Orca gets the worktree
// before the run and the session after it.
import { execFileSync } from 'node:child_process';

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

// The finished session as a tab in its workspace, waiting for the user to go on with it.
// `flags` are claude's own, so the tab keeps the model and permission mode of the run
// whatever Orca's defaults for a new agent are. Returns the tab's handle.
export function openSession({ path, title, sessionId, flags = [] }) {
  const r = orca('terminal', 'create', '--worktree', `path:${path}`, '--title', title,
    '--command', ['claude', '--resume', sessionId, ...flags].join(' '));
  return r.terminal?.handle ?? r.handle;
}

export function closeSession(handle) {
  orca('terminal', 'close', '--terminal', handle, '--tab');
}

// Removes the worktree, its tabs and its local branch.
export function removeWorkspace(path) {
  orca('worktree', 'rm', '--worktree', `path:${path}`, '--force');
}
