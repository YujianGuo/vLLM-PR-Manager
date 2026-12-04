import { author, githubRequest, listGitHubPages } from './github.mjs?v=author-search';

const authorLogin = author.toLowerCase();
const normalizePath = (path) => path.replace(/^\/+|\/+$/g, '');
const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const omniWildcards = new Map([['**/', '(?:.*/)?'], ['**', '.*'], ['*', '[^/]*'], ['?', '[^/]']]);

// The Ascend CI gate unions owners across matching rules and keeps * within one path segment.
function ascendMatcher(raw) {
  const path = normalizePath(raw);
  if (!path.includes('*')) return (file) => file === path || file.startsWith(`${path}/`);
  const regexp = new RegExp(`^${path.split('*').map(escapeRegex).join('[^/]*')}$`);
  return (file) => regexp.test(file);
}

function omniMatcher(raw) {
  const path = normalizePath(raw);
  const prefix = raw.startsWith('/') || path.includes('/') ? '^' : '(?:^|/)';
  const pattern = path.split(/(\*\*\/|\*\*|\*|\?)/).map((part) => omniWildcards.get(part) ?? escapeRegex(part)).join('');
  const suffix = raw.endsWith('/') ? '/' : '(?:/|$)';
  const regexp = new RegExp(`${prefix}${pattern}${suffix}`);
  return (file) => regexp.test(file);
}

export function parseCodeowners(text, ascend) {
  const rules = [];
  const lines = text.split(/\r?\n/).map((line) => line.trim());
  const matcher = ascend ? ascendMatcher : omniMatcher;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line) continue;
    const marker = ascend && line.match(/^#\s*(TODO|SKIP)\(owner\):\s*(\S+)/);
    if (marker) {
      const [, type, pattern] = marker;
      const following = lines[index + 1] ?? '';
      const owners = type === 'TODO' && following.startsWith('# /') ? following.split(/\s+/).slice(2) : [];
      rules.push({ match: matcher(pattern), type, owners: owners.filter((name) => name.startsWith('@')).map((name) => name.slice(1).toLowerCase()) });
      if (type === 'TODO') index += 1;
      continue;
    }
    if (line.startsWith('#')) continue;
    const [pattern, ...owners] = (ascend ? line : line.split(/\s+#/, 1)[0]).split(/\s+/);
    rules.push({ match: matcher(pattern), type: 'active', owners: owners.filter((name) => name.startsWith('@')).map((name) => name.slice(1).toLowerCase()) });
  }
  return rules;
}

function ownersOf(path, rules, ascend, pullAuthor = authorLogin) {
  let owners = [];
  let skipped = false;
  for (const rule of rules) {
    if (!rule.match(path)) continue;
    if (!ascend) owners = rule.owners;
    else if (rule.type === 'SKIP') {
      owners = [];
      skipped = true;
    } else if (rule.type === 'active' && rule.owners.length) {
      owners = [...owners, ...rule.owners];
      skipped = false;
    } else if (rule.type === 'TODO' && !owners.length && !skipped) {
      owners = rule.owners;
    }
  }
  return owners.filter((owner) => owner !== pullAuthor.toLowerCase());
}

export function countFileApprovals(files, rules, reviews, ascend, waived, pullAuthor = authorLogin) {
  let approved = 0;
  let required = 0;
  const ignored = waived.paths.map(ascendMatcher);
  for (const file of files) {
    if (waived.all || ignored.some((matches) => matches(file))) continue;
    const owners = ownersOf(file, rules, ascend, pullAuthor);
    if (!owners.length) continue;
    if (owners.some((owner) => owner.includes('/'))) return null; // Team membership is not always public.
    required += 1;
    const veto = ascend && owners.some((owner) => reviews.get(owner) === 'changes_requested');
    if (!veto && owners.some((owner) => reviews.get(owner) === 'approved')) approved += 1;
  }
  return { approved, required };
}

function reviewOpinions(reviews, ascend) {
  const opinions = new Map();
  for (const review of reviews) {
    if (!review.user?.login) continue;
    let state = review.state.toLowerCase();
    if (state === 'dismissed' && ascend) state = 'approved'; // Ascend retains approvals dismissed by GitHub.
    if (['approved', 'changes_requested', 'dismissed'].includes(state)) opinions.set(review.user.login.toLowerCase(), state);
  }
  return opinions;
}

function waiverCommands(comments) {
  return comments.filter((entry) => entry.user?.type === 'User')
    .map((entry) => ({ login: entry.user.login, command: (entry.body ?? '').trim().split(/\r?\n/, 1)[0].trim() }))
    .filter(({ command }) => /^(?:\/ignore-owner-clear$|\/ignore-owner(?: |$))/.test(command));
}

async function getWaiver(commands, previous, repo, canPush) {
  const none = { all: false, paths: [] };
  if (!commands.length) return none;
  if (!canPush) return previous?.waiverKey === JSON.stringify(commands) ? previous.waived ?? null : null;
  for (const { login, command } of [...commands].reverse()) {
    const allowed = await canPush(repo, login);
    if (allowed === null) return null;
    if (!allowed) continue;
    if (command === '/ignore-owner-clear') return none;
    const paths = command.split(/\s+/).slice(1);
    return { all: paths.length === 0, paths };
  }
  return none;
}

async function readCodeowners(repo, ref, request) {
  const ascend = repo === 'vllm-ascend';
  const paths = ascend ? ['.github/CODEOWNERS'] : ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS'];
  for (const path of paths) {
    try {
      const file = await request(`/repos/vllm-project/${repo}/contents/${path}?ref=${encodeURIComponent(ref)}`);
      if (file.encoding !== 'base64') throw new Error(`Unable to read ${repo} ${ref} ${path}`);
      const bytes = Uint8Array.from(atob(file.content), (char) => char.charCodeAt(0));
      return parseCodeowners(new TextDecoder().decode(bytes), ascend);
    } catch (error) {
      if (error.status !== 404) throw error;
    }
  }
  // A removed base branch is unavailable rather than a branch with no owners.
  await request(`/repos/vllm-project/${repo}/branches/${encodeURIComponent(ref)}`);
  return [];
}

async function readScope(pr, previous, request) {
  if (pr.updatedAt && pr.updatedAt === previous?.updatedAt && previous.reviewScope) return previous.reviewScope;
  const path = `/repos/vllm-project/${pr.repo}/pulls/${pr.number}`;
  const [detail, files] = await Promise.all([request(path), listGitHubPages(`${path}/files`, request, 30)]);
  if (files.length !== detail.changed_files) throw new Error(`Incomplete changed files for ${pr.repo} #${pr.number}`);
  return { baseRef: detail.base.ref, files: files.map((file) => file.filename) };
}

async function readActivity(pr, ascend, request, useTimeline) {
  const path = `/repos/vllm-project/${pr.repo}`;
  if (useTimeline) {
    try {
      const events = await listGitHubPages(`${path}/issues/${pr.number}/timeline`, request);
      const reviews = events.filter((entry) => entry.event === 'reviewed')
        .sort((a, b) => String(a.submitted_at).localeCompare(String(b.submitted_at)) || a.id - b.id);
      return [reviews, events.filter((entry) => entry.event === 'commented')];
    } catch (error) {
      if (error.status < 500 || error.rateLimited) throw error;
    }
  }
  return Promise.all([
    listGitHubPages(`${path}/pulls/${pr.number}/reviews`, request),
    ascend ? listGitHubPages(`${path}/issues/${pr.number}/comments`, request) : [],
  ]);
}

export async function refreshFileApprovals(pullRequests, { previous = [], request = githubRequest, canPush, strict = false } = {}) {
  const snapshots = new Map(previous.map((pr) => [`${pr.repo}#${pr.number}`, pr]));
  const codeowners = new Map();
  for (let start = 0; start < pullRequests.length; start += 4) {
    const batch = pullRequests.slice(start, start + 4);
    const results = await Promise.allSettled(batch.map(async (pr) => {
      const prior = snapshots.get(`${pr.repo}#${pr.number}`);
      const ascend = pr.repo === 'vllm-ascend';
      const [scope, [reviews, comments]] = await Promise.all([
        readScope(pr, prior, request),
        readActivity(pr, ascend, request, !strict),
      ]);
      const commands = ascend ? waiverCommands(comments) : [];
      const waived = await getWaiver(commands, prior?.reviewScope, pr.repo, canPush);
      pr.reviewScope = { ...scope, waiverKey: JSON.stringify(commands), waived };
      if (waived === null) return;
      if (waived.all) {
        pr.fileApprovals = { approved: 0, required: 0 };
        return;
      }
      const key = `${pr.repo}/${scope.baseRef}`;
      if (!codeowners.has(key)) codeowners.set(key, readCodeowners(pr.repo, scope.baseRef, request));
      const rules = await codeowners.get(key);
      pr.fileApprovals = countFileApprovals(
        scope.files, rules, reviewOpinions(reviews, ascend), ascend, waived, pr.authorLogin ?? authorLogin,
      );
    }));
    const failures = results.filter((result) => result.status === 'rejected');
    const failure = failures.find(({ reason }) => reason.status !== 404);
    if (strict && failure) throw failure.reason;
    if (failures.some(({ reason }) => reason.rateLimited)) break;
  }
}
