export const author = 'YujianGuo';
export const repoNames = new Map([['vllm-ascend', 'vLLM-Ascend'], ['vllm-omni', 'vLLM-Omni']]);
const authorLogin = author.toLowerCase();

export async function githubRequest(path, { token } = {}) {
  const headers = { Accept: 'application/vnd.github+json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  let response;
  for (let attempt = 0; ; attempt += 1) {
    try {
      response = await fetch(`https://api.github.com${path}`, {
        headers,
        cache: 'no-cache',
        signal: AbortSignal.timeout(12_000),
      });
      if (response.status < 500 || attempt === 2) break;
      await response.body?.cancel();
    } catch (error) {
      if (attempt === 2) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
  }
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    const error = new Error(`GitHub ${path.split('?')[0]} returned ${response.status}: ${detail.message ?? response.statusText}`);
    error.status = response.status;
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
        updatedAt: item.updated_at,
        fileApprovals: null,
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

export async function listGitHubPages(path, request, maxPages = Infinity) {
  const items = [];
  for (let page = 1; page <= maxPages; page += 1) {
    const data = await request(`${path}?per_page=100&page=${page}`);
    if (!Array.isArray(data)) throw new Error(`Invalid GitHub list response for ${path}`);
    items.push(...data);
    if (data.length < 100) break;
  }
  return items;
}
