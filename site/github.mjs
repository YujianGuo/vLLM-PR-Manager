export const author = 'YujianGuo';
export const repoNames = new Map([['vllm-ascend', 'vLLM-Ascend'], ['vllm-omni', 'vLLM-Omni']]);
const authorLogin = author.toLowerCase();

export async function githubRequest(path, { token, body } = {}) {
  const headers = { Accept: 'application/vnd.github+json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body) headers['Content-Type'] = 'application/json';

  const response = await fetch(`https://api.github.com${path}`, {
    method: body ? 'POST' : 'GET',
    headers,
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-cache',
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    const error = new Error(`GitHub ${path.split('?')[0]} returned ${response.status}: ${detail.message ?? response.statusText}`);
    error.rateLimited = response.status === 429 || (response.status === 403 && (
      response.headers.get('x-ratelimit-remaining') === '0' || /rate limit/i.test(detail.message ?? '')
    ));
    throw error;
  }
  return response.json();
}

async function findRepositoryPullRequests(repo, request) {
  const matches = new Map();
  const query = new URLSearchParams({
    q: `repo:vllm-project/${repo} is:pr author:${author}`,
    sort: 'created',
    order: 'desc',
    per_page: '100',
  });

  for (let page = 1; page <= 10; page += 1) {
    query.set('page', page);
    const result = await request(`/search/issues?${query}`);
    if (result.incomplete_results || result.total_count > 1000) {
      throw new Error(`GitHub returned incomplete search results for ${repo}.`);
    }
    for (const item of result.items) {
      if (item.user?.login.toLowerCase() !== authorLogin || !item.pull_request) {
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

export async function findPullRequests(request = githubRequest) {
  return (await Promise.all([...repoNames.keys()].map((repo) => findRepositoryPullRequests(repo, request)))).flat();
}

async function listApprovedReviewers(pr, request) {
  const opinions = new Map();
  const path = `/repos/vllm-project/${pr.repo}/pulls/${pr.number}/reviews?per_page=100`;

  for (let page = 1; ; page += 1) {
    const reviews = await request(`${path}&page=${page}`);
    for (const review of reviews) {
      const login = review.user?.login.toLowerCase();
      if (!login || login === authorLogin) continue;
      // GitHub returns reviews oldest first. Comments do not replace a review opinion.
      if (['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(review.state)) opinions.set(login, review.state);
    }
    if (reviews.length < 100) break;
  }
  return [...opinions].filter(([, state]) => state === 'APPROVED').map(([login]) => login).sort();
}

export async function refreshApprovals(pullRequests, snapshot, request = githubRequest) {
  const byNumber = new Map(snapshot.map((pr) => [`${pr.repo}#${pr.number}`, pr]));
  const permissions = new Map();
  for (const pr of snapshot) {
    // A unanimous count identifies the write-access result of every public approver.
    if (pr.approvals !== 0 && pr.approvals !== pr.approvedReviewers?.length) continue;
    for (const login of pr.approvedReviewers ?? []) {
      const key = `${pr.repo}/${login}`;
      const canPush = pr.approvals > 0;
      permissions.set(key, !permissions.has(key) || permissions.get(key) === canPush ? canPush : null);
    }
  }

  for (let start = 0; start < pullRequests.length; start += 6) {
    const batch = pullRequests.slice(start, start + 6);
    const results = await Promise.allSettled(batch.map(async (pr) => {
      const approved = await listApprovedReviewers(pr, request);
      const previous = byNumber.get(`${pr.repo}#${pr.number}`);
      if (Array.isArray(previous?.approvedReviewers) &&
        approved.length === previous.approvedReviewers.length &&
        approved.every((login, index) => login === previous.approvedReviewers[index])) {
        pr.approvals = previous.approvals;
      } else {
        const canPush = approved.map((login) => permissions.get(`${pr.repo}/${login}`));
        if (canPush.every((permission) => typeof permission === 'boolean')) {
          pr.approvals = canPush.filter(Boolean).length;
        }
      }
    }));
    if (results.some((result) => result.status === 'rejected' && result.reason.rateLimited)) break;
  }
}
