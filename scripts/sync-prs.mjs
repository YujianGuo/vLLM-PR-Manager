import { rename, rm, writeFile } from 'node:fs/promises';

const author = 'YujianGuo';
const repositories = ['vllm-ascend', 'vllm-omni'];
const token = process.env.GITHUB_TOKEN;
const preview = process.argv.includes('--public-preview');
const output = new URL('../site/prs.json', import.meta.url);
const stagingFile = new URL('../site/.prs.tmp', import.meta.url);

if (!token && !preview) {
  throw new Error('Set GITHUB_TOKEN to read GitHub’s repository write-access review data.');
}

async function api(path, body) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'vLLM-PR-Manager',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch(`https://api.github.com${path}`, {
    method: body ? 'POST' : 'GET',
    headers,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    throw new Error(`GitHub ${path.split('?')[0]} returned ${response.status}: ${detail.message ?? response.statusText}`);
  }
  return response.json();
}

async function findPullRequests(repo) {
  const matches = new Map();
  const query = new URLSearchParams({
    q: `repo:vllm-project/${repo} is:pr author:${author}`,
    sort: 'created',
    order: 'desc',
    per_page: '100',
  });

  for (let page = 1; page <= 10; page += 1) {
    query.set('page', page);
    const result = await api(`/search/issues?${query}`);
    if (result.incomplete_results || result.total_count > 1000) {
      throw new Error(`GitHub returned incomplete search results for ${repo}.`);
    }
    for (const item of result.items) {
      if (item.user.login.toLowerCase() !== author.toLowerCase() || !item.pull_request) {
        throw new Error(`Unexpected GitHub search result for ${repo} #${item.number}.`);
      }
      matches.set(item.node_id, {
        id: item.node_id,
        repo,
        number: item.number,
        title: item.title,
        status: item.pull_request.merged_at ? 'Merged' : item.state === 'closed' ? 'Closed' : item.draft ? 'Draft' : 'Open',
        createdAt: item.created_at,
        approvals: null,
      });
    }
    if (result.items.length < 100 || page * 100 === result.total_count) {
      if (matches.size !== result.total_count) throw new Error(`GitHub search changed during pagination for ${repo}.`);
      return [...matches.values()];
    }
  }
  throw new Error(`GitHub pagination did not finish for ${repo}.`);
}

const reviewFields = `
  nodes { state author { login } }
  pageInfo { hasNextPage endCursor }
`;

async function graphql(query, variables) {
  const result = await api('/graphql', { query, variables });
  if (result.errors?.length) throw new Error(result.errors.map((error) => error.message).join('\n'));
  return result.data;
}

async function readApprovals(pr, firstPage) {
  const reviewers = new Set();
  let page = firstPage;
  while (true) {
    for (const review of page.nodes) {
      const login = review?.author?.login.toLowerCase();
      if (login && login !== author.toLowerCase() && review.state === 'APPROVED') reviewers.add(login);
    }
    if (!page.pageInfo.hasNextPage) return reviewers.size;
    const data = await graphql(`query ($id: ID!, $cursor: String!) {
      node(id: $id) { ... on PullRequest {
        latestOpinionatedReviews(first: 50, after: $cursor, writersOnly: true) { ${reviewFields} }
      } }
    }`, { id: pr.id, cursor: page.pageInfo.endCursor });
    page = data.node.latestOpinionatedReviews;
  }
}

async function populateApprovals(pullRequests) {
  const byId = new Map(pullRequests.map((pr) => [pr.id, pr]));
  for (let start = 0; start < pullRequests.length; start += 25) {
    const ids = pullRequests.slice(start, start + 25).map((pr) => pr.id);
    const { nodes } = await graphql(`query ($ids: [ID!]!) {
      nodes(ids: $ids) { ... on PullRequest {
        id
        latestOpinionatedReviews(first: 50, writersOnly: true) { ${reviewFields} }
      } }
    }`, { ids });
    if (nodes.length !== ids.length || nodes.some((node) => !node?.latestOpinionatedReviews)) {
      throw new Error('GitHub did not return all requested PR reviews.');
    }
    for (const node of nodes) {
      const pr = byId.get(node.id);
      pr.approvals = await readApprovals(pr, node.latestOpinionatedReviews);
    }
  }
}

const pullRequests = (await Promise.all(repositories.map(findPullRequests))).flat();
if (!preview) await populateApprovals(pullRequests);
pullRequests.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.number - a.number);
const snapshot = {
  updatedAt: new Date().toISOString(),
  pullRequests: pullRequests.map(({ id, ...pr }) => pr),
};

try {
  await writeFile(stagingFile, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
  await rename(stagingFile, output);
} finally {
  await rm(stagingFile, { force: true });
}
console.log(repositories.map((repo) => `${repo}=${pullRequests.filter((pr) => pr.repo === repo).length}`).join(', '));
if (preview) console.log('Public preview: approval counts were omitted.');
