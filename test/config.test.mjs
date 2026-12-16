import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { describe, parseConfig, staleTimers, timerTime } from '../config.mjs';

const example = readFileSync(new URL('../scheduler/config.example', import.meta.url), 'utf8');

test('the example file is a complete settings file, with no project yet', () => {
  const c = parseConfig(example);
  assert.deepEqual(c.problems, []);
  assert.deepEqual(c.use, { orca: true });
  assert.deepEqual(c.brief, { at: '08:00', model: 'fable' });
  assert.deepEqual(c.standup, { at: '15:30', model: 'sonnet' });
  assert.deepEqual({ ...c.runs, worktrees: null }, { at: '02:00', model: 'opus', atOnce: 3, hours: 2, permissionMode: 'auto', worktrees: null });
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
  assert.match(describe(c).join('\n'), /standup digest: workdays at 15:30 Kyiv, model sonnet\nruns: workdays at 02:00 Kyiv, model opus, 3 at once, 2 hours each at most[\s\S]*api \(2 a day\), portal \(0 a day\)/);
});

test('a file with a missing setting, a typo or a project without its number is not used', () => {
  const c = parseConfig('orca maybe\nbrief-at 8:00\nbrief-model fable\nstandup-at 15:30\nstandup-model sonnet\nruns-at 24:00\nruns-model\nruns-at-once many\nrun-hours 2\nruns-permission-mode auto\nruns-worktrees ~/w\nacme/api\nacme/shop ~/w/shop\n');
  assert.deepEqual(c.problems, [
    'orca: "maybe" is not a value it takes',
    'brief-at: "8:00" is not a value it takes',
    'runs-at: "24:00" is not a value it takes',
    'runs-model: "" is not a value it takes',
    'runs-at-once: "many" is not a value it takes',
    '"run-hours 2": not a setting (orca, brief-at, brief-model, standup-at, standup-model, runs-at, runs-model, runs-at-once, runs-hours, runs-permission-mode, runs-worktrees) and not a project (owner/name)',
    'acme/api: the runs a day must be a number after the name (0 for none), like "acme/api 2"',
    'acme/shop: the runs a day must be a number after the name (0 for none), like "acme/shop 2"',
    'runs-hours: missing',
  ]);
  assert.deepEqual(c.projects, []);
});

test('a timer whose installed time is not the settings file\'s is named, with what to run', () => {
  const timer = at => `[Timer]\nOnCalendar=Mon..Fri *-*-* ${at}:00 Europe/Kyiv\n`;
  assert.equal(timerTime(timer('15:30')), '15:30');
  const units = mkdtempSync(join(tmpdir(), 'units-'));
  writeFileSync(join(units, 'agent-tracking-brief.timer'), timer('08:00'));
  writeFileSync(join(units, 'agent-tracking-dispatch.timer'), timer('01:00'));
  assert.deepEqual(staleTimers(parseConfig(example), units), [
    'the standup timer is not installed, the settings file says 15:30: run scheduler/install.sh',
    'the dispatch timer fires at 01:00, the settings file says 02:00: run scheduler/install.sh',
  ]);
});

test('every timer in the kit takes its time from install.sh', () => {
  for (const t of ['brief', 'standup', 'dispatch']) {
    const unit = readFileSync(new URL(`../scheduler/agent-tracking-${t}.timer`, import.meta.url), 'utf8');
    assert.match(unit, /^OnCalendar=Mon\.\.Fri \*-\*-\* %AT%:00 Europe\/Kyiv$/m);
  }
});
