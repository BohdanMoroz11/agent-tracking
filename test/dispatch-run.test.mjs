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
// keeps the prompt and the arguments it was given. With -p it answers on stdout, as
// the real one does; without, it is a session in a tab, and all it leaves is its
// transcript ($FAKE_REPLY "BUSY": still working). `gh` only records its arguments.
writeFileSync(join(bin, 'claude'), `#!/usr/bin/env bash
echo "$@" > "$PWD/args.txt"
if [[ " $* " == *" -p "* ]]; then
  cat > "$PWD/prompt.txt"
  [[ -n "$FAKE_REPLY" ]] || { echo "not logged in" >&2; exit 1; }
  printf '{"result":"%s","total_cost_usd":0.5,"num_turns":4,"is_error":false}' "$FAKE_REPLY"
  exit
fi
[[ " $* " == *" --resume "* ]] && exit
while [[ $# -gt 1 ]]; do [[ "$1" == --session-id ]] && id="$2"; shift; done
printf '%s' "$1" > "$PWD/prompt.txt"
mkdir -p "$CLAUDE_CONFIG_DIR/projects/p"
{
  echo '{"type":"assistant","isSidechain":true,"message":{"stop_reason":"end_turn","content":[{"type":"text","text":"RESULT: PR a-subagent-said-this"}]}}'
  case "$FAKE_REPLY" in
    "") echo '{"type":"assistant","isApiErrorMessage":true,"message":{"stop_reason":"stop_sequence","content":[{"type":"text","text":"You have hit your limit"}]}}';;
    BUSY) echo '{"type":"assistant","message":{"stop_reason":"tool_use","content":[{"type":"text","text":"Looking."},{"type":"tool_use"}]}}';;
    *) printf '{"type":"assistant","message":{"stop_reason":"end_turn","content":[{"type":"text","text":"%s"}]}}\\n' "$FAKE_REPLY";;
  esac
} > "$CLAUDE_CONFIG_DIR/projects/p/$id.jsonl"
`);
writeFileSync(join(bin, 'gh'), `#!/usr/bin/env bash\necho "$@" >> "${tmp}/gh.log"\n`);
// `orca` records its arguments and answers as the real one does. For a new workspace
// it makes a real worktree, and for a new tab it runs the tab's command there.
writeFileSync(join(bin, 'orca'), `#!/usr/bin/env bash
echo "$@" >> "${tmp}/orca.log"
case "$1 $2" in
  "worktree create")
    while [[ $# -gt 0 ]]; do case "$1" in --repo) repo="\${2#path:}";; --name) name="$2";; --base-branch) base="$2";; esac; shift; done
    git -C "$repo" worktree add -q -b "me/$name" "${tmp}/orca-ws/$name" "$base" || { echo '{"ok":false,"error":{"message":"a workspace of that name exists"}}'; exit 1; }
    printf '{"ok":true,"result":{"worktree":{"path":"%s","branch":"refs/heads/me/%s"}}}' "${tmp}/orca-ws/$name" "$name";;
  "terminal create")
    while [[ $# -gt 0 ]]; do case "$1" in --worktree) dir="\${2#path:}";; --command) command="$2";; esac; shift; done
    (cd "$dir" && bash -c "$command")
    echo '{"ok":true,"result":{"terminal":{"handle":"term_1"}}}';;
  *) echo '{"ok":true,"result":{}}';;
esac
`);
chmodSync(join(bin, 'orca'), 0o755);
chmodSync(join(bin, 'claude'), 0o755);
chmodSync(join(bin, 'gh'), 0o755);
process.env.PATH = `${bin}:${process.env.PATH}`;
process.env.AGENT_TRACKING_RUNS = join(tmp, 'runs');
process.env.CLAUDE_CONFIG_DIR = join(tmp, 'claude');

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
const settings = { model: 'opus', permissionMode: 'auto', hours: 2, atOnce: 3, worktrees: join(tmp, 'worktrees'), orca: false, timing: { every: 20, settle: 60, quiet: 400, start: 2000 } };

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

test('in a project of several repos a run is recorded with its repo, and works under that repo\'s name', async () => {
  process.env.FAKE_REPLY = 'Done.\\nRESULT: PR https://github.com/o/front/pull/3';
  // Two repos of one project can both have an issue 7: each run has its own folder.
  const project = { name: 'assistant', first: 'api' };
  const made = [];
  for (const tag of ['api', 'front']) {
    const clone = join(tmp, `checkout-${tag}`);
    git(tmp, 'clone', '-q', origin, clone);
    const run = await runOne({ cfg: { ...project, repo: `o/${tag}`, tag, checkout: clone }, issue: { number: 7, title: 'chat' } }, template, settings);
    const worktree = join(tmp, 'worktrees', 'assistant', tag, '7');
    assert.deepEqual([run.outcome, run.repo, run.worktree], ['pr', tag, worktree]);
    assert.equal(readFileSync(join(worktree, 'prompt.txt'), 'utf8'), `Issue #7 of o/${tag} on auto/7: chat`);
    made.push(worktree);
  }
  assert.notEqual(made[0], made[1]);
  assert.deepEqual(readRuns('assistant').map(r => [r.repo, r.issue]), [['api', 7], ['front', 7]]);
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

test('with orca on, a run is a session in a tab of its own Orca workspace, linked to its issue', async () => {
  process.env.FAKE_REPLY = 'Done.\\nRESULT: PR https://github.com/o/r/pull/12';
  const run = await runOne({ cfg, issue: { number: 10, title: 'on the board' } }, template, { ...settings, orca: true });
  const workspace = join(tmp, 'orca-ws', 'auto-10');
  // How it ended is read from the session's transcript; a subagent's words are not the session's.
  assert.deepEqual([run.outcome, run.detail, run.worktree, run.orca], ['pr', 'https://github.com/o/r/pull/12', workspace, 'auto-10']);
  // The branch is the one Orca named, and the session got the prompt, the model and the permission mode.
  assert.equal(readFileSync(join(workspace, 'prompt.txt'), 'utf8'), 'Issue #10 of o/r on me/auto-10: on the board');
  assert.match(readFileSync(join(workspace, 'args.txt'), 'utf8'), new RegExp(`^--session-id ${run.sessionId} --model opus --permission-mode auto Issue #10`));
  const log = readFileSync(join(tmp, 'orca.log'), 'utf8').split('\n');
  assert.match(log[0], new RegExp(`^worktree create --repo path:${checkout} --name auto-10 --issue 10 --comment Unattended run of #10, .* --base-branch origin/main --setup skip --no-parent --json$`));
  assert.match(log[1], new RegExp(`^terminal create --worktree path:${workspace} --title run #10 --command claude --session-id ${run.sessionId} --model opus --permission-mode auto "\\$\\(cat '.*/runs/r/prompts/10.txt'\\)" --json$`));
  assert.equal(log[2], `worktree set --worktree path:${workspace} --workspace-status in-review --comment PR https://github.com/o/r/pull/12 --unread --json`);
  assert.equal(readRuns('r').at(-1).orca, 'auto-10');
});

test('with orca on, a session that fails (a usage limit) is a failed run, and the comment says where it is', async () => {
  process.env.FAKE_REPLY = '';
  const run = await runOne({ cfg, issue: { number: 11, title: 'fails' } }, template, { ...settings, orca: true });
  assert.deepEqual([run.outcome, run.detail], ['failed', 'claude failed: You have hit your limit']);
  const orca = readFileSync(join(tmp, 'orca.log'), 'utf8');
  assert.match(orca, /worktree set --worktree path:\S+auto-11 --workspace-status in-progress --comment Failed: claude failed/);
  assert.match(readFileSync(join(tmp, 'gh.log'), 'utf8'), /issue comment 11 -R o\/r --body .*its session is open in Orca, in the workspace `auto-11`\./);
});

test('with orca on, a session still working when its time is up is stopped and reopened for the user', async () => {
  process.env.FAKE_REPLY = 'BUSY';
  const run = await runOne({ cfg, issue: { number: 12, title: 'slow' } }, template, { ...settings, orca: true, hours: 0.0001 });
  assert.deepEqual([run.outcome, run.detail], ['failed', 'timed out after 0.0001 hours']);
  const log = readFileSync(join(tmp, 'orca.log'), 'utf8');
  assert.match(log, /terminal close --terminal term_1 --tab --json\nterminal create --worktree path:\S+auto-12 --title run #12 --command claude --resume \S+ --model opus --permission-mode auto --json/);
});

test('with orca on, an issue that already has its workspace is not started', async () => {
  const run = await runOne({ cfg, issue: { number: 10, title: 'again' } }, template, { ...settings, orca: true });
  assert.equal(run.outcome, 'not started');
});
