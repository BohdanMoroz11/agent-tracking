// The settings file: everything the timers decide with, in one place the user edits.
// ~/.config/agent-tracking/config, read at each start of the brief, the standup digest
// and the runs. Their start times are read by scheduler/install.sh, which writes them
// into the timers. scheduler/config.example is the file with every setting explained.
//
//   brief-model  fable                    a setting: name, value
//   owner/name   2  [checkout]  [title]   a project: runs a day, then the optional parts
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
};

// `problems` lists what is wrong with the file, in words for the user; a file with
// problems is not used.
export function parseConfig(text) {
  const config = { use: {}, brief: {}, standup: {}, runs: {}, projects: [], problems: [] };
  for (const line of text.split('\n').map(l => l.replace(/#.*/, '').trim()).filter(Boolean)) {
    const [key, ...rest] = line.split(/\s+/);
    if (key.includes('/')) {
      const [runs, checkout, ...title] = rest;
      const name = key.split('/')[1];
      if (count(0)(runs ?? '') === undefined) { config.problems.push(`${key}: the runs a day must be a number after the name (0 for none), like "${key} 2"`); continue; }
      config.projects.push({
        repo: key, name, order: config.projects.length, runs: Number(runs),
        checkout: home(checkout ?? `~/projects/${name}`),
        title: title.join(' ') || name,
      });
    } else if (SETTINGS[key]) {
      const [section, field, read] = SETTINGS[key];
      const value = read(rest.join(' '));
      if (value === undefined) config.problems.push(`${key}: "${rest.join(' ')}" is not a value it takes`);
      else config[section][field] = value;
    } else {
      config.problems.push(`"${line}": not a setting (${Object.keys(SETTINGS).join(', ')}) and not a project (owner/name)`);
    }
  }
  for (const [key, [section, field]] of Object.entries(SETTINGS)) {
    if (config[section][field] === undefined && !config.problems.some(p => p.startsWith(`${key}:`))) config.problems.push(`${key}: missing`);
  }
  return config;
}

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
    `projects, first goes first: ${projects.map(p => `${p.name} (${p.runs} a day)`).join(', ') || 'none'}`,
  ];
}

// ---------------------------------------------------------------- the timers' times

// The timers and the setting each one's time comes from. systemd reads a timer's time
// when the timer is installed, so scheduler/install.sh writes them from this file, and
// a changed time applies once it has run again.
export const TIMERS = { brief: 'brief', standup: 'standup', dispatch: 'runs' };
const UNITS = join(HOME, '.config/systemd/user');

// The time an installed timer fires at, from its OnCalendar= line.
export const timerTime = unit => unit.match(/^OnCalendar=.*\s(\d\d:\d\d):00\b/m)?.[1];

// The timers whose installed time is not the settings file's, in words for the user.
export function staleTimers(config, units = UNITS) {
  return Object.entries(TIMERS).flatMap(([timer, section]) => {
    const file = join(units, `agent-tracking-${timer}.timer`);
    const installed = existsSync(file) ? timerTime(readFileSync(file, 'utf8')) : undefined;
    const want = config[section].at;
    if (installed === want) return [];
    return [`the ${timer} timer ${installed ? `fires at ${installed}` : 'is not installed'}, the settings file says ${want}: run scheduler/install.sh`];
  });
}

// For scheduler/install.sh: a line per timer, its name and the time it fires at.
if (import.meta.url === `file://${process.argv[1]}` && process.argv[2] === '--times') {
  try {
    const config = loadConfig();
    for (const [timer, section] of Object.entries(TIMERS)) console.log(`${timer} ${config[section].at}`);
  } catch (e) { console.error(e.message); process.exit(1); }
}
