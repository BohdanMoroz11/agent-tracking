import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chosen, describe, parseConfig, reposOf, staleTimers, timerTime } from '../config.mjs';

const example = readFileSync(new URL('../scheduler/config.example', import.meta.url), 'utf8');

test('the example file is a complete settings file, with no project yet', () => {
  const c = parseConfig(example);
  assert.deepEqual(c.problems, []);
  assert.deepEqual(c.use, { orca: true });
  assert.deepEqual(c.brief, { at: '08:00', model: 'fable' });
  assert.deepEqual(c.standup, { at: '15:30', model: 'sonnet' });
  assert.deepEqual({ ...c.runs, worktrees: null }, { at: '02:00', model: 'opus', atOnce: 3, hours: 2, permissionMode: 'auto', worktrees: null });
  assert.ok(!c.runs.worktrees.startsWith('~'));
  assert.deepEqual(c.jira, { every: 10 });
  assert.deepEqual(c.projects, []);
});

test('projects keep their order; checkout and title are optional', () => {
  const c = parseConfig(`${example}\nacme/api 2\nacme/portal 0 ~/w/sp Acme Portal  # note\n`);
  assert.deepEqual(c.problems, []);
  const [a, b] = c.projects;
  assert.deepEqual([a.repo, a.name, a.order, a.runs, a.title], ['acme/api', 'api', 0, 2, 'api']);
  // A project of one repo is that repo, and needs no tag to tell its issues apart.
  assert.deepEqual(a.repos, [{ repo: 'acme/api', short: 'api', checkout: a.checkout }]);
  assert.deepEqual(reposOf(a).map(r => [r.name, r.tag, r.runs]), [['api', '', 2]]);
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
    '"run-hours 2": not a setting (orca, brief-at, brief-model, standup-at, standup-model, runs-at, runs-model, runs-at-once, runs-hours, runs-permission-mode, runs-worktrees, jira-every) and not a project (owner/name, or a "project" line with its repos indented below it) or a "jira <project> <KEY>" line',
    'acme/api: the runs a day must be a number after the name (0 for none), like "acme/api 2"; a repo of a project of several repos goes on an indented line under its "project" line',
    'acme/shop: the runs a day must be a number after the name (0 for none), like "acme/shop 2"; a repo of a project of several repos goes on an indented line under its "project" line',
    'runs-hours: missing',
    'jira-every: missing',
  ]);
  assert.deepEqual(c.projects, []);
});

test('a project can be several repos: one name, one limit and one place in the order', () => {
  const c = parseConfig(`${example}\nacme/api 2\nproject assistant 1 Acme Assistant\n  acme/assistant-api\n\n  # shared with another team\n  acme/web-front ~/w/front\nacme/portal 0\n`);
  assert.deepEqual(c.problems, []);
  assert.deepEqual(c.projects.map(p => [p.name, p.order, p.runs, p.title]), [['api', 0, 2, 'api'], ['assistant', 1, 1, 'Acme Assistant'], ['portal', 2, 0, 'portal']]);
  const p = c.projects[1];
  // Its sessions run in its first repo, and a bare #12 is that repo's.
  assert.equal(p.repo, 'acme/assistant-api');
  assert.match(p.checkout, /\/projects\/assistant-api$/);
  assert.deepEqual(p.repos.map(r => [r.repo, r.short]), [['acme/assistant-api', 'assistant-api'], ['acme/web-front', 'web-front']]);
  assert.match(p.repos[1].checkout, /\/w\/front$/);
  // Each repo carries the project's name, limit and order, and a tag for its issues.
  assert.deepEqual(reposOf(p).map(r => [r.name, r.tag, r.repo, r.order, r.runs]), [['assistant', 'assistant-api', 'acme/assistant-api', 1, 1], ['assistant', 'web-front', 'acme/web-front', 1, 1]]);
  assert.match(describe(c).at(-1), /api \(2 a day\), assistant \(1 a day, in assistant-api and web-front\), portal \(0 a day\)/);
  // On the command line a project is named by its name or by one of its repos.
  for (const name of ['assistant', 'web-front', 'acme/assistant-api']) assert.deepEqual(chosen(c.projects, [name]).map(x => x.name), ['assistant']);
  assert.equal(chosen(c.projects, []).length, 3);
});

test('a project line that cannot be used, a stray repo and a repo listed twice are named', () => {
  const c = parseConfig(`${example}\n  acme/x\nproject a/b 1\n  acme/y\nproject p\n  acme/z 3\nproject q 1\nacme/api 1\nproject r 1\n  acme/api\n`);
  assert.deepEqual(c.problems, [
    'acme/x: indented, so it is a repo of a project, but there is no "project" line above it',
    '"project a/b 1": a project line is "project <name> <runs a day> [title]", the name without spaces or slashes',
    'project p: the runs a day must be a number after the name (0 for none), like "project p 2"',
    'acme/z: a repo under a project takes only its checkout; the runs a day and the title are on the "project" line',
    'project q: no repos under it; put each on an indented line below, like "  owner/name"',
    'acme/api: listed twice',
  ]);
});

test('a timer whose installed time is not the settings file\'s is named, with what to run', () => {
  const timer = at => `[Timer]\nOnCalendar=Mon..Fri *-*-* ${at}:00 Europe/Kyiv\n`;
  assert.equal(timerTime(timer('15:30')), '15:30');
  const units = mkdtempSync(join(tmpdir(), 'units-'));
  writeFileSync(join(units, 'agent-tracking-brief.timer'), timer('08:00'));
  writeFileSync(join(units, 'agent-tracking-dispatch.timer'), timer('01:00'));
  writeFileSync(join(units, 'agent-tracking-jira.timer'), '[Timer]\nOnCalendar=*:0/5\n');
  assert.deepEqual(staleTimers(parseConfig(example), units), [
    'the standup timer is not installed, the settings file says 15:30: run scheduler/install.sh',
    'the dispatch timer fires at 01:00, the settings file says 02:00: run scheduler/install.sh',
    'the jira timer fires every 5 minutes, the settings file says 10: run scheduler/install.sh',
  ]);
  writeFileSync(join(units, 'agent-tracking-jira.timer'), '[Timer]\nOnCalendar=*:0/10\n');
  assert.equal(staleTimers(parseConfig(example), units).length, 2);
});

test('a jira line gives a project its Jira project, and a project without one is not mirrored', () => {
  const c = parseConfig(`${example}\nacme/api 2\nproject assistant 0\n  acme/svc\n  acme/front\nacme/portal 1\njira api API\njira assistant AS2\n`);
  assert.deepEqual(c.problems, []);
  assert.deepEqual(c.projects.map(p => [p.name, p.jira]), [['api', 'API'], ['assistant', 'AS2'], ['portal', undefined]]);
  assert.match(describe(c).at(-2), /^Jira mirror: every 10 minutes, api into API, assistant into AS2; not mirrored: portal$/);
  const bad = parseConfig(`${example}\nacme/api 2\njira api API\njira api API2\njira shop SHOP\njira api\njira api lower\n`);
  assert.deepEqual(bad.problems, [
    '"jira api": a jira line is "jira <project> <KEY>", the project\'s name as it is in its line and the key of its Jira project',
    '"jira api lower": a jira line is "jira <project> <KEY>", the project\'s name as it is in its line and the key of its Jira project',
    'jira api: listed twice',
    'jira shop: no project of that name is listed',
  ]);
  assert.equal(parseConfig(example.replace(/^jira-every .*$/m, 'jira-every 60')).problems[0], 'jira-every: "60" is not a value it takes');
});

test('every timer in the kit takes its time from install.sh', () => {
  for (const t of ['brief', 'standup', 'dispatch']) {
    const unit = readFileSync(new URL(`../scheduler/agent-tracking-${t}.timer`, import.meta.url), 'utf8');
    assert.match(unit, /^OnCalendar=Mon\.\.Fri \*-\*-\* %AT%:00 Europe\/Kyiv$/m);
  }
  // The Jira mirror runs every so many minutes, on every day.
  assert.match(readFileSync(new URL('../scheduler/agent-tracking-jira.timer', import.meta.url), 'utf8'), /^OnCalendar=\*:0\/%AT%$/m);
});
