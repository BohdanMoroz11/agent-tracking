import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyBlock, applyPointer, applyRulesFile, applyWorkflow, PROJECT_HEADING, rulesFileOf } from '../install.mjs';

const block = '<!-- agent-tracking:start — x -->\n## Work tracking\nv1\n<!-- agent-tracking:end -->\n';
const stub = `${PROJECT_HEADING}\n\nstub\n`;
const doc = '# Project\n\nIntro.\n\n## Layout\n\nstuff\n';

test('first install puts the block and the stub before the first section', () => {
  const out = applyBlock(doc, block, stub);
  assert.equal(out, `# Project\n\nIntro.\n\n${block.trimEnd()}\n\n${stub.trimEnd()}\n\n## Layout\n\nstuff\n`);
});

test('re-install replaces only the block and keeps the project section', () => {
  const first = applyBlock(doc, block, stub).replace('stub', 'our priorities');
  const out = applyBlock(first, block.replace('v1', 'v2'), stub);
  assert.match(out, /v2/);
  assert.doesNotMatch(out, /v1/);
  assert.match(out, /our priorities/);
  assert.equal(out.split(PROJECT_HEADING).length, 2);
  assert.equal(applyBlock(out, block.replace('v1', 'v2'), stub), out);
});

test('a file with no sections gets the block appended', () => {
  assert.match(applyBlock('# AGENTS.md\n', block, stub), /^# AGENTS\.md\n\n<!-- agent-tracking:start/);
});

// A repo shared with other people: AGENTS.md is theirs too, so it only points to the rules.
const pointer = '<!-- agent-tracking:pointer AGENTS.tracking.md — keep this line -->\n\n## Work tracking: read this first\n\nIf you work for X, read AGENTS.tracking.md.\n';

test('in a shared repo AGENTS.md gets a pointer as its first section, and the rules a file of their own', () => {
  const out = applyPointer(doc, pointer);
  assert.equal(out, `# Project\n\nIntro.\n\n${pointer.trimEnd()}\n\n## Layout\n\nstuff\n`);
  assert.equal(rulesFileOf(out), 'AGENTS.tracking.md');
  assert.equal(rulesFileOf(doc), undefined);
  assert.doesNotMatch(out, /agent-tracking:start/);
  const header = '# Work tracking\n\n## A shared repo\n\nOthers work here.\n';
  const rules = applyRulesFile(null, header, block, stub);
  assert.equal(rules, `${header.trimEnd()}\n\n${block.trimEnd()}\n\n${stub.trimEnd()}\n`);
});

test('a later install leaves a reworded pointer alone and replaces only the block of the rules file', () => {
  const translated = applyPointer(doc, pointer).replace('If you work for X, read', 'Если вы работаете на X, прочитайте');
  assert.equal(applyPointer(translated, pointer), translated);
  const rules = applyRulesFile(null, '# Work tracking\n\n## A shared repo\n\nOthers work here.\n', block, stub).replace('Others work here', 'Another team works here').replace('stub', 'our priorities');
  const out = applyRulesFile(rules, 'IGNORED', block.replace('v1', 'v2'), stub);
  assert.match(out, /v2/);
  assert.doesNotMatch(out, /v1|IGNORED/);
  assert.match(out, /Another team works here/);
  assert.match(out, /our priorities/);
  assert.equal(out.split(PROJECT_HEADING).length, 2);
});

// A workflow the repo has changed since the install wrote it.
const workflow = 'name: Sync\non:\n  issues:\n    types: [opened]\njobs:\n  sync:\n    steps:\n      - uses: acme/sync@v1\n        with:\n          mode: event\n      - uses: actions/script@v7\n';
const sha = 'f'.repeat(40);

test('a workflow is written as the kit has it when the repo has none', () => {
  assert.equal(applyWorkflow(workflow, null), workflow);
});

test('an action the repo pinned to a commit stays pinned, with its comment', () => {
  const pinned = workflow.replace('acme/sync@v1', `acme/sync@${sha} # v1`);
  assert.equal(applyWorkflow(workflow, pinned), pinned);
  const out = applyWorkflow(workflow.replace('[opened]', '[opened, closed]').replace('script@v7', 'script@v8'), pinned);
  assert.match(out, new RegExp(`uses: acme/sync@${sha} # v1\n`));
  assert.match(out, /types: \[opened, closed\]/);
  assert.match(out, /uses: actions\/script@v8\n/);
});

test('a tag the repo did not pin follows the kit', () => {
  assert.match(applyWorkflow(workflow, workflow.replace('script@v7', 'script@v6')), /script@v7/);
});

test('a workflow that differs only in indentation is left as the repo has it', () => {
  const indented = workflow.replace(/^ +/gm, m => m + m);
  assert.notEqual(indented, workflow);
  assert.equal(applyWorkflow(workflow, indented), indented);
  assert.equal(applyWorkflow(workflow.replace('[opened]', '[opened, closed]'), indented), workflow.replace('[opened]', '[opened, closed]'));
});

test('rules that differ only in indentation are left as the repo has them', () => {
  const nested = block.replace('v1', '- one\n  - two');
  const formatted = applyBlock(doc, nested, stub).replace('  - two', '    - two');
  assert.equal(applyBlock(formatted, nested, stub), formatted);
  assert.match(applyBlock(formatted, nested.replace('two', 'three'), stub), /\n  - three\n/);
});
