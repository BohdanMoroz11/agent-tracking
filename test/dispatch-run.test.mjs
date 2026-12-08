// A run end to end, with a stand-in `claude` and `gh` on PATH and a throwaway repo.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

const tmp = mkdtempSync(join(tmpdir(), 'dispatch-'));
after(() => rmSync(tmp, { recursive: true, force: true }));
const bin = join(tmp, 'bin');
mkdirSync(bin);
// `claude` answers with whatever $FAKE_REPLY holds, or fails when it is empty; it
// keeps the prompt it was given. `gh` only records its arguments.
writeFileSync(join(bin, 'claude'), `#!/usr/bin/env bash
cat > "$PWD/prompt.txt"
echo "$@" > "$PWD/args.txt"
[[ -n "$FAKE_REPLY" ]] || { echo "not logged in" >&2; exit 1; }
printf '{"result":"%s","total_cost_usd":0.5,"num_turns":4,"is_error":false}' "$FAKE_REPLY"
`);
writeFileSync(join(bin, 'gh'), `#!/usr/bin/env bash\necho "$@" >> "${tmp}/gh.log"\n`);
chmodSync(join(bin, 'claude'), 0o755);
chmodSync(join(bin, 'gh'), 0o755);
process.env.PATH = `${bin}:${process.env.PATH}`;
process.env.AGENT_TRACKING_RUNS = join(tmp, 'runs');

const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
const origin = join(tmp, 'origin');
mkdirSync(origin);
git(origin, 'init', '-q', '-b', 'main');
writeFileSync(join(origin, 'README.md'), 'x\n');
git(origin, 'add', '.');
git(origin, 'commit', '-q', '-m', 'init');
const checkout = join(tmp, 'checkout');
git(tmp, 'clone', '-q', origin, checkout);

const { runOne } = await import('../dispatch/dispatch.mjs');
const { readRuns } = await import('../brief/brief.mjs');
const cfg = { repo: 'o/r', name: 'r', checkout };
const template = 'Issue #{{NUMBER}} of {{REPO}} on {{BRANCH}}: {{TITLE}}';
const settings = { model: 'opus', permissionMode: 'auto', hours: 2, atOnce: 3, worktrees: join(tmp, 'worktrees') };

test('a run gets its own worktree and branch, the prompt, and a record the brief reads', async () => {
  process.env.FAKE_REPLY = 'Done.\\nRESULT: PR https://github.com/o/r/pull/9';
  const run = await runOne({ cfg, issue: { number: 7, title: 'flaky spec' } }, template, settings);
  assert.equal(run.outcome, 'pr');
  assert.equal(run.detail, 'https://github.com/o/r/pull/9');
  const worktree = join(tmp, 'worktrees', 'r', '7');
  assert.equal(readFileSync(join(worktree, 'prompt.txt'), 'utf8'), 'Issue #7 of o/r on auto/7: flaky spec');
  assert.equal(git(worktree, 'branch', '--show-current').toString().trim(), 'auto/7');
  // The model and the permission mode are the settings file's, never Claude's own default.
  assert.match(readFileSync(join(worktree, 'args.txt'), 'utf8'), /--model opus --permission-mode auto/);
  const [rec] = readRuns('r');
  assert.deepEqual([rec.issue, rec.outcome, rec.worktree, rec.cost, rec.model], [7, 'pr', worktree, 0.5, 'opus']);
  assert.ok(rec.sessionId && rec.started && rec.ended);
  assert.ok(!existsSync(join(tmp, 'gh.log')));
});

test('a failed run hands the issue to the user: gate:manual, and a comment with the resume command', async () => {
  process.env.FAKE_REPLY = '';
  const run = await runOne({ cfg, issue: { number: 8, title: 'other' } }, template, settings);
  assert.equal(run.outcome, 'failed');
  assert.match(run.detail, /claude failed \(exit 1\): not logged in/);
  const log = readFileSync(join(tmp, 'gh.log'), 'utf8');
  assert.match(log, /issue edit 8 -R o\/r --add-label gate:manual/);
  assert.match(log, /issue edit 8 -R o\/r --remove-label gate:auto/);
  assert.match(log, /issue edit 8 -R o\/r --remove-label now/);
  assert.match(log, /issue comment 8 -R o\/r --body gate: auto → manual: the unattended run on this issue failed .*claude --resume /);
  assert.equal(readRuns('r').length, 2);
});

test('an issue whose branch already exists is not started', async () => {
  process.env.FAKE_REPLY = 'RESULT: PR x';
  git(checkout, 'branch', 'auto/9');
  const run = await runOne({ cfg, issue: { number: 9, title: 'taken' } }, template, settings);
  assert.equal(run.outcome, 'not started');
  assert.equal(readRuns('r').length, 2);
});
