// The settings file: everything the timers decide with, in one place the user edits.
// ~/.config/agent-tracking/config, read at each start of the brief, the standup digest
// and the runs. Their start times are read by scheduler/install.sh, which writes them
// into the timers. scheduler/config.example is the file with every setting explained.
//
//   brief-model  fable                    a setting: name, value
//   owner/name   2  [checkout]  [title]   a project of one repo: runs a day, then the optional parts
//   project  name  2  [title]             a project of several repos, each on an indented
//     owner/name  [checkout]              line below it
//
// The projects are in priority order: the first one's runs start first.
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const HOME = homedir();
export const CONFIG_FILE = process.env.AGENT_TRACKING_CONFIG || join(HOME, '.config/agent-tracking/config');

const home = p => p.replace(/^~(?=\/|$)/, HOME);
const count = min => v => (/^\d+$/.test(v) && Number(v) >= min ? Number(v) : undefined);
const word = v => v || undefined;
const onOff = v => ({ on: true, off: false })[v];
// A time of day on the 24-hour clock, Kyiv time, as the timers take it: 08:00, 15:30.
const time = v => (/^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : undefined);
// Every setting must be in the file: nothing is taken from a default the user cannot see.
const SETTINGS = {
  orca: ['use', 'orca', onOff],
  'brief-at': ['brief', 'at', time],
  'brief-model': ['brief', 'model', word],
  'standup-at': ['standup', 'at', time],
  'standup-model': ['standup', 'model', word],
  'runs-at': ['runs', 'at', time],
  'runs-model': ['runs', 'model', word],
  'runs-at-once': ['runs', 'atOnce', count(1)],
  'runs-hours': ['runs', 'hours', count(1)],
  'runs-permission-mode': ['runs', 'permissionMode', word],
  'runs-worktrees': ['runs', 'worktrees', v => (v ? home(v) : undefined)],
  'jira-every': ['jira', 'every', v => (count(1)(v) < 60 ? Number(v) : undefined)],
};

// A repo of a project: where its issues are, and where it is checked out.
const repoOf = (key, checkout) => {
  const short = key.split('/')[1];
  return { repo: key, short, checkout: home(checkout ?? `~/projects/${short}`) };
};

// `problems` lists what is wrong with the file, in words for the user; a file with
// problems is not used.
//
// A project is `{ name, title, order, runs, repos }`, each repo `{ repo, short,
// checkout }`. Most have one repo. The project's own `repo` and `checkout` are its
// first repo's: where its sessions run and where a bare `#12` points.
export function parseConfig(text) {
  const config = { use: {}, brief: {}, standup: {}, runs: {}, jira: {}, projects: [], problems: [] };
  const jiraKeys = []; // `jira <project> <KEY>` lines, matched to their projects once all are read
  let group = null; // the `project` line that the indented repos below it belong to
  for (const raw of text.split('\n')) {
    const line = raw.replace(/#.*/, '').trim();
    if (!line) continue;
    const [key, ...rest] = line.split(/\s+/);
    if (key.includes('/') && /^\s/.test(raw)) {
      if (!group) config.problems.push(`${key}: indented, so it is a repo of a project, but there is no "project" line above it`);
      else if (rest.length > 1 || /^\d+$/.test(rest[0] ?? '')) config.problems.push(`${key}: a repo under a project takes only its checkout; the runs a day and the title are on the "project" line`);
      else group.repos.push(repoOf(key, rest[0]));
      continue;
    }
    group = null;
    if (key === 'project') {
      const [name, runs, ...title] = rest;
      group = { name, order: config.projects.length, runs: Number(runs), title: title.join(' ') || name, repos: [] };
      // A line that cannot be used still takes the repos below it, so they are not reported one by one.
      if (!name || !/^[\w.-]+$/.test(name)) config.problems.push(`"${line}": a project line is "project <name> <runs a day> [title]", the name without spaces or slashes`);
      else if (count(0)(runs ?? '') === undefined) config.problems.push(`project ${name}: the runs a day must be a number after the name (0 for none), like "project ${name} 2"`);
      else config.projects.push(group);
    } else if (key === 'jira') {
      const [name, jiraKey, ...more] = rest;
      if (!name || !/^[A-Z][A-Z0-9]*$/.test(jiraKey ?? '') || more.length) config.problems.push(`"${line}": a jira line is "jira <project> <KEY>", the project's name as it is in its line and the key of its Jira project`);
      else jiraKeys.push([name, jiraKey]);
    } else if (key.includes('/')) {
      const [runs, checkout, ...title] = rest;
      const name = key.split('/')[1];
      if (count(0)(runs ?? '') === undefined) { config.problems.push(`${key}: the runs a day must be a number after the name (0 for none), like "${key} 2"; a repo of a project of several repos goes on an indented line under its "project" line`); continue; }
      config.projects.push({ name, order: config.projects.length, runs: Number(runs), title: title.join(' ') || name, repos: [repoOf(key, checkout)] });
    } else if (SETTINGS[key]) {
      const [section, field, read] = SETTINGS[key];
      const value = read(rest.join(' '));
      if (value === undefined) config.problems.push(`${key}: "${rest.join(' ')}" is not a value it takes`);
      else config[section][field] = value;
    } else {
      config.problems.push(`"${line}": not a setting (${Object.keys(SETTINGS).join(', ')}) and not a project (owner/name, or a "project" line with its repos indented below it) or a "jira <project> <KEY>" line`);
    }
  }
  for (const [key, [section, field]] of Object.entries(SETTINGS)) {
    if (config[section][field] === undefined && !config.problems.some(p => p.startsWith(`${key}:`))) config.problems.push(`${key}: missing`);
  }
  const seen = new Set();
  for (const p of config.projects) {
    if (!p.repos.length) { config.problems.push(`project ${p.name}: no repos under it; put each on an indented line below, like "  owner/name"`); continue; }
    // State is kept under the project's name, and a repo's issues belong to one project.
    for (const id of [`project ${p.name}`, ...p.repos.map(r => r.repo)]) {
      if (seen.has(id)) config.problems.push(`${id}: listed twice`);
      seen.add(id);
    }
    Object.assign(p, { repo: p.repos[0].repo, checkout: p.repos[0].checkout });
  }
  for (const [name, jiraKey] of jiraKeys) {
    const p = config.projects.find(x => x.name === name);
    if (!p) config.problems.push(`jira ${name}: no project of that name is listed`);
    else if (p.jira) config.problems.push(`jira ${name}: listed twice`);
    else p.jira = jiraKey;
  }
  return config;
}

// A project's repos, each carrying what it needs of the project: the name its state
// and its daily limit are kept under, and its place in the order. `tag` is how an
// issue of that repo is told from another repo's in the same project (`front#12`);
// a project of one repo needs none.
export const reposOf = project => project.repos.map(r => ({
  ...r, name: project.name, title: project.title, order: project.order, runs: project.runs,
  tag: project.repos.length > 1 ? r.short : '',
}));

// The projects named on the command line (`--repo`), by project name or by one of
// their repos; all of them when none is named.
export const chosen = (projects, only) => projects.filter(p => !only.length
  || only.some(o => o === p.name || p.repos.some(r => r.short === o || r.repo === o)));

export function loadConfig(file = CONFIG_FILE) {
  if (!existsSync(file)) throw new Error(`no settings file at ${file}: copy scheduler/config.example there, or run scheduler/install.sh`);
  const config = parseConfig(readFileSync(file, 'utf8'));
  if (config.problems.length) throw new Error(`${file} cannot be used:\n${config.problems.map(p => `  - ${p}`).join('\n')}`);
  return config;
}

// The settings in words, for whoever wants to see what the timers will do.
export function describe(config) {
  const { use, brief, standup, runs, projects } = config;
  return [
    use.orca ? 'orca: on (each run gets a workspace on the board, and finished sessions are left as tabs)' : 'orca: off (plain git worktrees, and a resume command for each session)',
    `brief: workdays at ${brief.at} Kyiv, model ${brief.model}`,
    `standup digest: workdays at ${standup.at} Kyiv, model ${standup.model}`,
    `runs: workdays at ${runs.at} Kyiv, model ${runs.model}, ${runs.atOnce} at once, ${runs.hours} hours each at most, permission mode ${runs.permissionMode}${use.orca ? '' : `, worktrees in ${runs.worktrees.replace(HOME, '~')}`}`,
    `Jira mirror: every ${config.jira.every} minutes, ${projects.filter(p => p.jira).map(p => `${p.name} into ${p.jira}`).join(', ') || 'no project'}${projects.some(p => !p.jira) ? `; not mirrored: ${projects.filter(p => !p.jira).map(p => p.name).join(', ')}` : ''}`,
    `projects, first goes first: ${projects.map(p => `${p.name} (${p.runs} a day${p.repos.length > 1 ? `, in ${p.repos.map(r => r.short).join(' and ')}` : ''})`).join(', ') || 'none'}`,
  ];
}

// ---------------------------------------------------------------- the timers' times

// The timers and the setting each one's time comes from. systemd reads a timer's time
// when the timer is installed, so scheduler/install.sh writes them from this file, and
// a changed time applies once it has run again.
export const TIMERS = { brief: ['brief', 'at'], standup: ['standup', 'at'], dispatch: ['runs', 'at'], jira: ['jira', 'every'] };
const UNITS = join(HOME, '.config/systemd/user');

// What an installed timer is set to, from its OnCalendar= line: the time it fires at,
// or for the Jira mirror the minutes between two passes.
export const timerTime = unit => unit.match(/^OnCalendar=.*\s(\d\d:\d\d):00\b/m)?.[1] ?? unit.match(/^OnCalendar=\*:0\/(\d+)$/m)?.[1];

// The timers whose installed time is not the settings file's, in words for the user.
export function staleTimers(config, units = UNITS) {
  return Object.entries(TIMERS).flatMap(([timer, [section, field]]) => {
    const file = join(units, `agent-tracking-${timer}.timer`);
    const installed = existsSync(file) ? timerTime(readFileSync(file, 'utf8')) : undefined;
    const want = String(config[section][field]);
    if (installed === want) return [];
    const every = field === 'every';
    return [`the ${timer} timer ${installed ? (every ? `fires every ${installed} minutes` : `fires at ${installed}`) : 'is not installed'}, the settings file says ${want}: run scheduler/install.sh`];
  });
}

// For scheduler/install.sh: a line per timer, its name and what it is set to (the time
// it fires at; for the Jira mirror, the minutes between two passes).
if (import.meta.url === `file://${process.argv[1]}` && process.argv[2] === '--times') {
  try {
    const config = loadConfig();
    for (const [timer, [section, field]] of Object.entries(TIMERS)) console.log(`${timer} ${config[section][field]}`);
  } catch (e) { console.error(e.message); process.exit(1); }
}
