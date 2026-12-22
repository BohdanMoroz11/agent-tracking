#!/usr/bin/env node
// Install or update agent-tracking in a project (see RUNBOOK.md).
//
//   node install.mjs <path-to-project>
//   node install.mjs <path-to-project> --rules-file AGENTS.tracking.md    # a repo shared with other people
//
// Copies the workflows into .github/workflows/ (removing ones the kit dropped), and writes the shared
// Work tracking rules into AGENTS.md between the agent-tracking markers. The
// project's own section ("Work tracking in this repo") is added once from a
// stub and never touched again. Safe to re-run: that is how an update lands.
// A workflow keeps what the repo made of it: an action pinned to a commit stays
// pinned, and a file that differs only in how it is indented is left as it is.
//
// In a repo the user shares with other people, AGENTS.md is everyone's, and the rules
// are only for the user's work. With --rules-file they go into a file of their own,
// and AGENTS.md gets a short section at its start that says who should read that file.
// The section is written once, to be reworded or translated by hand; a later run finds
// the rules file through it, so the option is needed only the first time. The pull
// request link check is not installed there: it would warn on everyone's pull requests.
// The Jira mirror is, and the JIRA_MIRROR_ASSIGNEE repo variable keeps it to the user's issues.
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const KIT = dirname(fileURLToPath(import.meta.url));
const START = '<!-- agent-tracking:start';
const END = '<!-- agent-tracking:end -->';
export const PROJECT_HEADING = '## Work tracking in this repo';
// Workflows an older install wrote that the kit no longer ships. The daily
// digest became the morning brief, which runs on the devbox (brief/).
const OBSOLETE_WORKFLOWS = ['tracking-digest.yml'];
// In a shared repo the link check is left out: it would warn on other people's pull
// requests. Closing clears only the kit's own state labels and Waiting line, which
// nobody else's issue has, and the Jira mirror takes only the issues assigned to the
// login in the JIRA_MIRROR_ASSIGNEE repo variable.
const SHARED_WORKFLOWS = ['tracking-on-close.yml', 'tracking-jira-sync.yml'];
const POINTER = /<!-- agent-tracking:pointer (\S+)/;

// A text without its indentation and blank lines: what the repo's formatter may change.
const flat = text => text.split('\n').map(l => l.trim()).filter(Boolean).join('\n');

const USES = /^(\s*(?:-\s+)?uses:\s*)([^@\s]+)@(\S+)(.*)$/gm;
const PINNED = /^[0-9a-f]{40}$/;

// The kit's workflow as it goes into a repo that may already have it. A repo may pin
// an action to a commit where the kit names a tag (`uses: a/b@<sha> # v7`): the pin and
// its comment are kept, and moving it stays the repo's business. A file that then
// differs from the kit's only in indentation or blank lines, as after the repo's
// formatter, is returned as it is.
export function applyWorkflow(template, existing) {
  if (existing === null) return template;
  const pins = new Map();
  for (const [, , action, ref, rest] of existing.matchAll(USES)) if (PINNED.test(ref)) pins.set(action, `${ref}${rest}`);
  const next = template.replace(USES, (line, lead, action) => (pins.has(action) ? `${lead}${action}@${pins.get(action)}` : line));
  return flat(next) === flat(existing) ? existing : next;
}

// The file the rules are in when AGENTS.md only points to them, or nothing.
export const rulesFileOf = agentsText => agentsText.match(POINTER)?.[1];

// AGENTS.md with the pointer section as its first section (after the title and the
// intro), unless it has one already: that one may have been reworded since.
export function applyPointer(text, pointer) {
  if (POINTER.test(text)) return text;
  const at = text.search(/^## /m);
  if (at < 0) return `${text.trimEnd()}\n\n${pointer.trimEnd()}\n`;
  return `${text.slice(0, at)}${pointer.trimEnd()}\n\n${text.slice(at)}`;
}

// The rules file of a shared repo: what a shared repo means, then the rules and the
// project's own section, as in AGENTS.md elsewhere. Once it exists only the block changes.
export function applyRulesFile(text, header, block, stub) {
  if (text === null) return `${header.trimEnd()}\n\n${block.trimEnd()}\n\n${stub.trimEnd()}\n`;
  return applyBlock(text, block, stub);
}

// Returns AGENTS.md with the managed block in place: replaced if the markers
// exist, otherwise inserted before the first `## ` section (after the title
// and intro), followed by the project stub if the project has none yet. A block
// that differs from the kit's only in indentation, as after the repo's formatter,
// is left as it is.
export function applyBlock(text, block, stub) {
  block = block.trimEnd();
  const s = text.indexOf(START);
  const e = text.indexOf(END);
  if (s >= 0 && e > s) {
    if (flat(text.slice(s, e + END.length)) === flat(block)) return text;
    return text.slice(0, s) + block + text.slice(e + END.length);
  }
  const insert = `${block}\n\n${text.includes(PROJECT_HEADING) ? '' : `${stub.trimEnd()}\n\n`}`;
  const at = text.search(/^## /m);
  if (at < 0) return `${text.trimEnd()}\n\n${insert.trimEnd()}\n`;
  return text.slice(0, at) + insert + text.slice(at);
}

function main() {
  const args = process.argv.slice(2);
  const at = args.indexOf('--rules-file');
  const asked = at >= 0 ? args.splice(at, 2)[1] : undefined;
  const target = args[0];
  if (!target || !existsSync(target) || (at >= 0 && !asked)) throw new Error('usage: node install.mjs <path-to-project> [--rules-file <file for the rules, in a repo shared with others>]');
  const template = f => readFileSync(join(KIT, 'templates', f), 'utf8');

  // AGENTS.md is often the real file behind a CLAUDE.md symlink; resolve it so
  // the symlink survives.
  let agents = join(target, 'AGENTS.md');
  agents = existsSync(agents) ? realpathSync(agents) : agents;
  const before = existsSync(agents) ? readFileSync(agents, 'utf8') : '# AGENTS.md\n';
  const rulesFile = asked ?? rulesFileOf(before);
  if (rulesFile && before.includes(START)) throw new Error(`AGENTS.md already holds the rules themselves; take the block between the agent-tracking markers out of it before moving them to ${rulesFile}`);

  const wfDir = join(target, '.github', 'workflows');
  mkdirSync(wfDir, { recursive: true });
  for (const f of readdirSync(join(KIT, 'templates', 'workflows'))) {
    if (rulesFile && !SHARED_WORKFLOWS.includes(f)) { console.log(`left out .github/workflows/${f} (it would act on other people's work in a shared repo)`); continue; }
    const was = existsSync(join(wfDir, f)) ? readFileSync(join(wfDir, f), 'utf8') : null;
    const is = applyWorkflow(readFileSync(join(KIT, 'templates', 'workflows', f), 'utf8'), was);
    writeFileSync(join(wfDir, f), is);
    console.log(`${was === is ? 'unchanged' : was === null ? 'wrote' : 'updated'} .github/workflows/${f}${[...is.matchAll(USES)].some(m => PINNED.test(m[3])) ? ' (the repo pins its actions to commits; the pins are kept)' : ''}`);
  }
  for (const f of OBSOLETE_WORKFLOWS) {
    if (existsSync(join(wfDir, f))) {
      rmSync(join(wfDir, f));
      console.log(`removed .github/workflows/${f} (no longer part of the kit)`);
    }
  }

  const said = (file, was, is) => console.log(`${was === is ? 'unchanged' : was === null ? 'wrote' : 'updated'} ${file}`);
  let after = before;
  let rules;
  if (rulesFile) {
    const file = join(target, rulesFile);
    const was = existsSync(file) ? readFileSync(file, 'utf8') : null;
    rules = applyRulesFile(was, template('agents-shared.md'), template('agents-block.md'), template('agents-project.md'));
    writeFileSync(file, rules);
    said(rulesFile, was, rules);
    after = applyPointer(before, template('agents-pointer.md').replaceAll('{{FILE}}', rulesFile));
  } else {
    after = applyBlock(before, template('agents-block.md'), template('agents-project.md'));
    rules = after;
  }
  writeFileSync(agents, after);
  said(relative(target, agents) || 'AGENTS.md', before, after);
  if (rules.includes('TODO-KEY') || /`p[12]`: TODO/.test(rules)) {
    console.log(`\nfill in "${PROJECT_HEADING}" in ${rulesFile ?? 'AGENTS.md'}: the Jira key and the p1/p2 wording`);
  }
  if (rulesFile) {
    console.log('\nbefore the Jira mirror is switched on here, set the JIRA_MIRROR_ASSIGNEE repo variable to your GitHub login, so that only the issues assigned to you are mirrored');
  }
  if (rulesFile && /TODO \(/.test(`${after}${rules}`)) {
    console.log(`fill in the TODOs at the start of ${rulesFile} and in the "Work tracking: read this first" section of AGENTS.md: whose work the rules are for, and who else works in the repo`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    main();
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
