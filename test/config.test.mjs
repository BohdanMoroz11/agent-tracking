import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { describe, parseConfig } from '../config.mjs';

const example = readFileSync(new URL('../scheduler/config.example', import.meta.url), 'utf8');

test('the example file is a complete settings file, with no project yet', () => {
  const c = parseConfig(example);
  assert.deepEqual(c.problems, []);
  assert.deepEqual(c.use, { orca: true });
  assert.deepEqual(c.brief, { model: 'fable' });
  assert.deepEqual({ ...c.runs, worktrees: null }, { model: 'opus', atOnce: 3, hours: 2, permissionMode: 'auto', worktrees: null });
  assert.ok(!c.runs.worktrees.startsWith('~'));
  assert.deepEqual(c.projects, []);
});

test('projects keep their order; checkout and title are optional', () => {
  const c = parseConfig(`${example}\nacme/api 2\nacme/portal 0 ~/w/sp Acme Portal  # note\n`);
  assert.deepEqual(c.problems, []);
  const [a, b] = c.projects;
  assert.deepEqual([a.repo, a.name, a.order, a.runs, a.title], ['acme/api', 'api', 0, 2, 'api']);
  assert.match(a.checkout, /\/projects\/api$/);
  assert.deepEqual([b.name, b.order, b.runs, b.title], ['portal', 1, 0, 'Acme Portal']);
  assert.match(b.checkout, /\/w\/sp$/);
  assert.ok(!b.checkout.startsWith('~'));
  assert.match(describe(c).join('\n'), /runs: model opus, 3 at once, 2 hours each at most[\s\S]*api \(2 a day\), portal \(0 a day\)/);
});

test('a file with a missing setting, a typo or a project without its number is not used', () => {
  const c = parseConfig('orca maybe\nbrief-model fable\nruns-model\nruns-at-once many\nrun-hours 2\nruns-permission-mode auto\nruns-worktrees ~/w\nacme/api\nacme/shop ~/w/shop\n');
  assert.deepEqual(c.problems, [
    'orca: "maybe" is not a value it takes',
    'runs-model: "" is not a value it takes',
    'runs-at-once: "many" is not a value it takes',
    '"run-hours 2": not a setting (orca, brief-model, runs-model, runs-at-once, runs-hours, runs-permission-mode, runs-worktrees) and not a project (owner/name)',
    'acme/api: the runs a day must be a number after the name (0 for none), like "acme/api 2"',
    'acme/shop: the runs a day must be a number after the name (0 for none), like "acme/shop 2"',
    'runs-hours: missing',
  ]);
  assert.deepEqual(c.projects, []);
});
