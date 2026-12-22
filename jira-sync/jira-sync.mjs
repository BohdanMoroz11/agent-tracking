// One-way mirror of the user's GitHub issues into Jira (HOW-IT-WORKS.md, RUNBOOK.md).
// GitHub is the source of truth: a Jira issue is overwritten from its GitHub issue,
// and edits made in Jira do not flow back.
//
// It runs on the devbox from a timer, every few minutes, the same way for every
// project: it reads the issues that changed since its last pass and brings their Jira
// issues up to date. No repo holds a workflow or a secret for it. The Jira token is in
// one file on the devbox.
//
//   node jira-sync/jira-sync.mjs            # one pass
//   node jira-sync/jira-sync.mjs --dry      # say what a pass would do, write nothing
//   node jira-sync/jira-sync.mjs --all      # every open issue, not only what changed
//   node jira-sync/jira-sync.mjs --check    # check each Jira project; writes nothing
//   node jira-sync/jira-sync.mjs --repo x   # only this project; repeatable
//
// Which issues: the user's, in every repo of a project that has a `jira` line in the
// settings file (config.mjs). The user's are the ones assigned to them; an issue that
// was mirrored once stays mirrored when it is handed on, so that it still closes.
// Several repos of one project go into one Jira project: every Jira issue carries its
// repo in a label and in its title.
//
// Jira is reached with ~/.config/agent-tracking/jira.env (mode 600):
//   JIRA_BASE_URL=https://<site>.atlassian.net
//   JIRA_EMAIL=...
//   JIRA_API_TOKEN=...
//   JIRA_ASSIGNEE_ACCOUNT_ID=...   (optional: who new Jira issues are assigned to; default the token's owner)
// The token is never printed. State (when each repo was last read) lives in
// ~/.local/state/agent-tracking/jira/.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { githubIo, githubToken, whoAmI } from '../brief/brief.mjs';
import { chosen, loadConfig } from '../config.mjs';

const HOME = homedir();
const STATE = process.env.AGENT_TRACKING_JIRA_STATE || join(HOME, '.local/state/agent-tracking/jira');
const JIRA_ENV = process.env.AGENT_TRACKING_JIRA_ENV || join(HOME, '.config/agent-tracking/jira.env');
// Issues changed this long before the last pass are read again: GitHub's clock and
// this machine's are not the same one.
const OVERLAP = 2 * 60 * 1000;

// ---------------------------------------------------------------- mapping

export const TYPE_BY_LABEL = { bug: 'Bug', feature: 'Story' }; // everything else: Task
export const STATUS = { later: 'To Do', next: 'To Do', now: 'In Progress', blocked: 'Blocked', closed: 'Done' };
export const PRIORITY_BY_LABEL = { p1: 'High', p2: 'Medium', p3: 'Low' }; // unlabeled: Jira's default

// Jira labels cannot contain spaces; `tenant:acme` becomes `tenant-acme`.
export const jiraLabel = l => l.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');

// The repo's name without its owner, as it stands in a Jira title, and the Jira
// label that says which repo an issue is from. Two repos mirrored into one Jira
// project both have a #5; the label is what tells their Jira issues apart.
export const shortName = repo => repo.split('/').pop();
export const REPO_LABEL = /^repo-/;
export const repoLabel = repo => `repo-${jiraLabel(shortName(repo))}`;

export function mapIssue(gh, repo) {
  const labels = gh.labels.map(l => (typeof l === 'string' ? l : l.name));
  const type = labels.map(l => TYPE_BY_LABEL[l]).find(Boolean) ?? 'Task';
  const state =
    gh.state.toLowerCase() === 'closed'
      ? 'closed'
      : ['now', 'blocked', 'next'].find(s => labels.includes(s)) ?? 'later';
  const jiraLabels = ['github', `gh-${gh.number}`, repoLabel(repo), ...labels.map(jiraLabel).filter(Boolean)];
  const reason = (gh.state_reason ?? gh.stateReason ?? '').toLowerCase();
  if (state === 'closed' && reason === 'not_planned') jiraLabels.push('not-now');
  return {
    number: gh.number,
    summary: `${gh.title.slice(0, 200)} (${shortName(repo)}#${gh.number})`,
    type,
    status: STATUS[state],
    priority: labels.map(l => PRIORITY_BY_LABEL[l]).find(Boolean) ?? null,
    labels: [...new Set(jiraLabels)],
    description: toAdf(gh.body ?? '', gh.html_url ?? gh.url),
  };
}

// Just enough markdown → Atlassian Document Format for our issue bodies:
// headings, bullet/numbered lists, paragraphs, **bold**, `code`, [links](…).
export function toAdf(md, url) {
  const content = [
    { type: 'paragraph', content: [
      { type: 'text', text: 'Mirrored from GitHub — edit it there: ' },
      { type: 'text', text: url, marks: [{ type: 'link', attrs: { href: url } }] },
    ] },
  ];
  const lines = md.replace(/\r/g, '').replace(/<!--[\s\S]*?-->/g, '').split('\n');
  let para = null;
  let list = null;
  const flush = () => {
    if (para) content.push({ type: 'paragraph', content: para });
    if (list) content.push(list);
    para = list = null;
  };
  for (const line of lines) {
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    const item = line.match(/^\s*([-*]|\d+\.)\s+(.*)$/);
    if (!line.trim()) {
      flush();
    } else if (h) {
      flush();
      content.push({ type: 'heading', attrs: { level: Math.min(h[1].length + 1, 6) }, content: inline(h[2]) });
    } else if (item) {
      const kind = /\d/.test(item[1]) ? 'orderedList' : 'bulletList';
      if (para || (list && list.type !== kind)) flush();
      list ??= { type: kind, content: [] };
      list.content.push({ type: 'listItem', content: [{ type: 'paragraph', content: inline(item[2]) }] });
    } else if (list && /^\s+/.test(line)) {
      list.content.at(-1).content[0].content.push({ type: 'hardBreak' }, ...inline(line.trim()));
    } else {
      if (list) flush();
      if (para) para.push({ type: 'hardBreak' });
      para = [...(para ?? []), ...inline(line)];
    }
  }
  flush();
  return { type: 'doc', version: 1, content };
}

function inline(s) {
  const out = [];
  const re = /\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)/g;
  let last = 0;
  for (let m; (m = re.exec(s)); ) {
    if (m.index > last) out.push({ type: 'text', text: s.slice(last, m.index) });
    if (m[1]) out.push({ type: 'text', text: m[1], marks: [{ type: 'strong' }] });
    else if (m[2]) out.push({ type: 'text', text: m[2], marks: [{ type: 'code' }] });
    else out.push({ type: 'text', text: m[3], marks: [{ type: 'link', attrs: { href: m[4] } }] });
    last = re.lastIndex;
  }
  if (last < s.length) out.push({ type: 'text', text: s.slice(last) });
  return out.length ? out : [{ type: 'text', text: ' ' }];
}

// ---------------------------------------------------------------- sync

export const TWIN_MARK = /^Mirrored to Jira as \[([A-Z][A-Z0-9]*-\d+)\]/;

// Of the Jira issues that carry this issue's number, the one from this repo. One
// with no repo label at all was mirrored before repos were labelled, when a Jira
// project had one repo, so it is this repo's too. Another repo's is never taken.
export function pickTwin(candidates, repo) {
  const labelsOf = c => c.fields?.labels ?? [];
  return candidates.find(c => labelsOf(c).includes(repoLabel(repo)))
    ?? candidates.find(c => !labelsOf(c).some(l => REPO_LABEL.test(l)))
    ?? null;
}

export const isAssignedTo = (gh, login) => (gh.assignees ?? []).some(a => a.login?.toLowerCase() === login.toLowerCase());

const FIELDS = ['summary', 'status', 'issuetype', 'labels', 'assignee', 'priority'];

// One GitHub issue into Jira. `to` is where: { repo, key (the Jira project), me (the
// user's GitHub login), jira(method, path, body), github (get, all, send), dry }.
// Returns what it did: 'skipped' (not the user's), 'created' or 'updated'.
export async function syncOne(gh, to) {
  const { repo, key, jira, github } = to;
  const m = mapIssue(gh, repo);
  const say = to.say ?? console.log;
  // The twin is found first through the "Mirrored to Jira as KEY" comment left on the
  // GitHub issue: GitHub reads are consistent at once, while Jira search can lag a few
  // seconds. The label search is the fallback.
  const comments = await github.all(`/repos/${repo}/issues/${m.number}/comments`);
  const marked = comments.map(c => c.body?.match(TWIN_MARK)).find(Boolean)?.[1] ?? null;
  // Somebody else's issue is left alone. One that was mirrored while it was the
  // user's keeps its Jira issue up to date after it is handed on, so it still closes.
  if (!marked && !isAssignedTo(gh, to.me)) return 'skipped';
  const twin = marked
    ? await jira('GET', `/rest/api/3/issue/${marked}?fields=${FIELDS.join(',')}`)
    : pickTwin((await jira('POST', '/rest/api/3/search/jql', { jql: `project = "${key}" AND labels = "gh-${m.number}"`, fields: FIELDS, maxResults: 20 })).issues ?? [], repo);
  const fields = { summary: m.summary, description: m.description, labels: m.labels };
  const ref = `${shortName(repo)}#${m.number}`;
  let jiraKey = twin?.key;

  if (!twin) {
    say(`${ref} → create ${m.type} "${m.summary}" [${m.status}] priority=${m.priority ?? '-'} labels=${m.labels.join(',')}`);
    if (to.dry) return 'created';
    const created = await writeIssue(to, 'POST', '/rest/api/3/issue', {
      ...fields, project: { key }, issuetype: { name: m.type }, assignee: { accountId: await to.assigneeId() },
    }, m.priority);
    jiraKey = created.key;
    await github.send('POST', `/repos/${repo}/issues/${m.number}/comments`, {
      body: `Mirrored to Jira as [${jiraKey}](${to.browse}/browse/${jiraKey}). GitHub stays the source of truth; edits in Jira are overwritten.`,
    });
  } else {
    const typeNote = twin.fields.issuetype?.name !== m.type ? ` (type stays ${twin.fields.issuetype?.name}; wanted ${m.type})` : '';
    const who = twin.fields.assignee ? '' : ' (unassigned → assign)';
    const prio = m.priority && twin.fields.priority?.name !== m.priority ? ` (priority ${twin.fields.priority?.name ?? '-'} → ${m.priority})` : '';
    say(`${ref} → update ${jiraKey} [${twin.fields.status?.name} → ${m.status}]${typeNote}${who}${prio}`);
    if (to.dry) return 'updated';
    // Only an unassigned Jira issue gets an assignee: a reassignment made in Jira is
    // kept, the one field this mirror leaves to Jira.
    const assign = twin.fields.assignee ? {} : { assignee: { accountId: await to.assigneeId() } };
    await writeIssue(to, 'PUT', `/rest/api/3/issue/${jiraKey}`, { ...fields, ...assign }, m.priority);
  }

  const current = twin?.fields.status?.name ?? null;
  if (current === m.status) return twin ? 'updated' : 'created';
  const { transitions } = await jira('GET', `/rest/api/3/issue/${jiraKey}/transitions`);
  const t = transitions.find(x => x.to?.name?.toLowerCase() === m.status.toLowerCase());
  if (t) await jira('POST', `/rest/api/3/issue/${jiraKey}/transitions`, { transition: { id: t.id } });
  else if (current !== null || m.status !== 'To Do') say(`  ! no transition to "${m.status}" from ${jiraKey}; available: ${transitions.map(x => x.to?.name).join(', ')}`);
  return twin ? 'updated' : 'created';
}

// A project whose screens lack the priority field rejects it with a 400; the
// sync then carries on without it rather than failing every issue.
async function writeIssue(to, method, path, fields, priority) {
  if (!priority || to.noPriority) return to.jira(method, path, { fields });
  try {
    return await to.jira(method, path, { fields: { ...fields, priority: { name: priority } } });
  } catch (e) {
    if (!/→ 400:.*priority/i.test(e.message)) throw e;
    to.noPriority = true;
    (to.say ?? console.log)(`  ! Jira refused the priority field, syncing without it: ${e.message}`);
    return to.jira(method, path, { fields });
  }
}

// One repo's pass: the issues that changed since `since` (an ISO time), or every open
// one when there is none. One issue failing does not stop the others; the pass is then
// not counted as done, so the next one reads the same issues again.
export async function passRepo(to, since) {
  const path = since
    ? `/repos/${to.repo}/issues?state=all&since=${since}&sort=updated&direction=asc`
    : `/repos/${to.repo}/issues?state=open&sort=created&direction=asc`;
  const issues = (await to.github.all(path)).filter(i => !i.pull_request);
  const done = { read: issues.length, created: 0, updated: 0, skipped: 0, failed: [] };
  for (const issue of issues) {
    try { done[await syncOne(issue, to)]++; } catch (e) { done.failed.push(`${shortName(to.repo)}#${issue.number}: ${e.message}`); }
  }
  return done;
}

// ---------------------------------------------------------------- I/O

function jiraEnv() {
  const env = existsSync(JIRA_ENV)
    ? Object.fromEntries(readFileSync(JIRA_ENV, 'utf8').split('\n').map(l => l.match(/^\s*([A-Z_]+)=(.*)$/)).filter(Boolean).map(m => [m[1], m[2].trim()]))
    : {};
  const need = name => env[name] || process.env[name] || (() => { throw new Error(`${name} is not set: put it in ${JIRA_ENV.replace(HOME, '~')} (RUNBOOK.md, "Once, for all projects")`); })();
  return { base: need('JIRA_BASE_URL').replace(/\/$/, ''), email: need('JIRA_EMAIL'), token: need('JIRA_API_TOKEN'), assignee: env.JIRA_ASSIGNEE_ACCOUNT_ID || process.env.JIRA_ASSIGNEE_ACCOUNT_ID };
}

function jiraClient({ base, email, token }) {
  const auth = Buffer.from(`${email}:${token}`).toString('base64');
  return async (method, path, body) => {
    const res = await fetch(base + path, {
      method,
      headers: { Authorization: `Basic ${auth}`, Accept: 'application/json', 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Jira ${method} ${path.split('?')[0]} → ${res.status}: ${text.slice(0, 500)}`);
    return text ? JSON.parse(text) : null;
  };
}

// Checks everything the mirror relies on in one Jira project, so a new project is
// verified before the first write: auth, the project, the issue types and statuses it
// maps to, priorities, and permissions. Returns the problems found.
async function check(jira, key) {
  const me = await jira('GET', '/rest/api/3/myself');
  console.log(`auth ok as: ${me.displayName} (${me.accountType})`);
  const proj = await jira('GET', `/rest/api/3/project/${key}`);
  console.log(`project ${key}: "${proj.name}" style=${proj.style}`);
  const types = proj.issueTypes.map(t => t.name);
  console.log(`issue types: ${types.join(', ')}`);
  const statuses = await jira('GET', `/rest/api/3/project/${key}/statuses`);
  for (const t of statuses) console.log(`  statuses for ${t.name}: ${t.statuses.map(s => s.name).join(' | ')}`);
  const prios = await jira('GET', '/rest/api/3/priority');
  console.log(`priorities: ${prios.map(p => p.name).join(', ')}`);
  const perms = await jira('GET', `/rest/api/3/mypermissions?projectKey=${key}&permissions=CREATE_ISSUES,EDIT_ISSUES,TRANSITION_ISSUES`);
  console.log(`permissions: ${Object.values(perms.permissions).map(p => `${p.key}=${p.havePermission}`).join(' ')}`);

  const problems = [];
  for (const t of new Set([...Object.values(TYPE_BY_LABEL), 'Task'])) {
    if (!types.includes(t)) problems.push(`issue type "${t}" is missing`);
  }
  const allStatuses = new Set(statuses.flatMap(t => t.statuses.map(s => s.name.toLowerCase())));
  for (const s of new Set(Object.values(STATUS))) {
    if (!allStatuses.has(s.toLowerCase())) problems.push(`status "${s}" is missing from the workflow`);
  }
  const prioNames = prios.map(p => p.name);
  for (const p of Object.values(PRIORITY_BY_LABEL)) {
    if (!prioNames.includes(p)) problems.push(`priority "${p}" does not exist`);
  }
  for (const p of Object.values(perms.permissions)) if (!p.havePermission) problems.push(`no ${p.key} permission`);
  console.log(problems.length ? `PROBLEMS:\n- ${problems.join('\n- ')}` : 'ready: everything the mirror needs is there');
  return problems;
}

async function main() {
  const args = process.argv.slice(2);
  const dry = args.includes('--dry');
  const only = args.flatMap((a, i) => (a === '--repo' ? [args[i + 1]] : []));
  const projects = chosen(loadConfig().projects, only).filter(p => p.jira);
  if (!projects.length) { console.error('no project has a `jira` line in the settings file: nothing to mirror'); return; }
  const env = jiraEnv();
  const jira = jiraClient(env);

  if (args.includes('--check')) {
    let bad = false;
    for (const p of projects) { console.log(`\n${p.name} → ${p.jira}`); bad = (await check(jira, p.jira)).length > 0 || bad; }
    if (bad) process.exitCode = 1;
    return;
  }

  const token = githubToken();
  const me = await whoAmI(token);
  let assignee;
  const assigneeId = async () => (assignee ??= env.assignee || (await jira('GET', '/rest/api/3/myself')).accountId);
  if (dry) console.log('dry run: nothing is written');
  const failed = [];
  for (const p of projects) {
    for (const { repo, short } of p.repos) {
      const file = join(STATE, p.name, `${short}.last-pass`);
      const last = !args.includes('--all') && existsSync(file) ? readFileSync(file, 'utf8').trim() : null;
      const started = new Date();
      const to = { repo, key: p.jira, me, jira, github: githubIo(token), dry, assigneeId, browse: env.base };
      try {
        const done = await passRepo(to, last ? new Date(Date.parse(last) - OVERLAP).toISOString() : null);
        if (done.read) console.log(`${repo} → ${p.jira}: ${done.read} ${last ? 'changed' : 'open'}, ${done.created} created, ${done.updated} updated, ${done.skipped} not yours${done.failed.length ? `, ${done.failed.length} FAILED` : ''}`);
        failed.push(...done.failed);
        if (!dry && !done.failed.length) { mkdirSync(join(STATE, p.name), { recursive: true }); writeFileSync(file, started.toISOString()); }
      } catch (e) { failed.push(`${repo}: ${e.message}`); }
    }
  }
  return { failed, dry };
}

// A pass that fails is repeated by the next one, so one failure is not worth an alert:
// GitHub and Jira both have their bad minutes. The timer's alert goes out when two
// passes in a row have failed, and not again while the mirror stays down. `before` is
// how many passes in a row had failed before this one.
export const alertsNow = before => before === ALERT_AFTER - 1;
const ALERT_AFTER = 2;

// A trial (--dry, --check) leaves no trace, and fails whenever something failed.
function report({ failed, dry }) {
  const flag = join(STATE, 'failing');
  const before = existsSync(flag) ? Number(readFileSync(flag, 'utf8')) || ALERT_AFTER : 0;
  for (const f of failed) console.error(f);
  if (!failed.length) { if (!dry && before) { rmSync(flag); console.log('the mirror works again'); } return; }
  if (dry) { process.exitCode = 1; return; }
  mkdirSync(STATE, { recursive: true });
  writeFileSync(flag, String(before + 1));
  if (alertsNow(before)) process.exitCode = 1;
  else console.error(before ? 'still failing (the alert for it went out already)' : 'this pass failed; the next one repeats it, and alerts if it fails too');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const trial = process.argv.includes('--dry') || process.argv.includes('--check');
  main().then(r => r && report(r), e => report({ failed: [e.message], dry: trial }));
}
