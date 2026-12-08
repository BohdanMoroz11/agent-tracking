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
// `orca` records its arguments and answers as the real one does. For a new workspace
// it makes a real worktree, since the session runs in it.
writeFileSync(join(bin, 'orca'), `#!/usr/bin/env bash
echo "$@" >> "${tmp}/orca.log"
case "$1 $2" in
  "worktree create")
    while [[ $# -gt 0 ]]; do case "$1" in --repo) repo="\${2#path:}";; --name) name="$2";; --base-branch) base="$2";; esac; shift; done
    git -C "$repo" worktree add -q -b "me/$name" "${tmp}/orca-ws/$name" "$base" || { echo '{"ok":false,"error":{"message":"a workspace of that name exists"}}'; exit 1; }
    printf '{"ok":true,"result":{"worktree":{"path":"%s","branch":"refs/heads/me/%s"}}}' "${tmp}/orca-ws/$name" "$name";;
  "terminal create") echo '{"ok":true,"result":{"terminal":{"handle":"term_1"}}}';;
  *) echo '{"ok":true,"result":{}}';;
esac
`);
chmodSync(join(bin, 'orca'), 0o755);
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
const settings = { model: 'opus', permissionMode: 'auto', hours: 2, atOnce: 3, worktrees: join(tmp, 'worktrees'), orca: false };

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

test('with orca on, a run works in an Orca workspace linked to its issue, and its session is left there as a tab', async () => {
  process.env.FAKE_REPLY = 'RESULT: PR https://github.com/o/r/pull/12';
  const run = await runOne({ cfg, issue: { number: 10, title: 'on the board' } }, template, { ...settings, orca: true });
  const workspace = join(tmp, 'orca-ws', 'auto-10');
  assert.deepEqual([run.outcome, run.worktree, run.orca], ['pr', workspace, 'auto-10']);
  // The branch is the one Orca named, and the session ran in the workspace.
  assert.equal(readFileSync(join(workspace, 'prompt.txt'), 'utf8'), 'Issue #10 of o/r on me/auto-10: on the board');
  const log = readFileSync(join(tmp, 'orca.log'), 'utf8').split('\n');
  assert.match(log[0], new RegExp(`^worktree create --repo path:${checkout} --name auto-10 --issue 10 --comment Unattended run of #10, .* --base-branch origin/main --setup skip --no-parent --json$`));
  assert.equal(log[1], `terminal create --worktree path:${workspace} --title run #10 --command claude --resume ${run.sessionId} --model opus --permission-mode auto --json`);
  assert.equal(log[2], `worktree set --worktree path:${workspace} --workspace-status in-review --comment PR https://github.com/o/r/pull/12 --unread --json`);
  assert.equal(readRuns('r').at(-1).orca, 'auto-10');
});

test('with orca on, a failed run still leaves its session in Orca, and the comment says where', async () => {
  process.env.FAKE_REPLY = '';
  const run = await runOne({ cfg, issue: { number: 11, title: 'fails' } }, template, { ...settings, orca: true });
  assert.equal(run.outcome, 'failed');
  const orca = readFileSync(join(tmp, 'orca.log'), 'utf8');
  assert.match(orca, /worktree set --worktree path:\S+auto-11 --workspace-status in-progress --comment Failed: claude failed/);
  assert.match(readFileSync(join(tmp, 'gh.log'), 'utf8'), /issue comment 11 -R o\/r --body .*its session is open in Orca, in the workspace `auto-11`\./);
});

test('with orca on, an issue that already has its workspace is not started', async () => {
  const run = await runOne({ cfg, issue: { number: 10, title: 'again' } }, template, { ...settings, orca: true });
  assert.equal(run.outcome, 'not started');
});
