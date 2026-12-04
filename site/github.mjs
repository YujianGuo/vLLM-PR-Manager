export const author = 'YujianGuo';
export const repoNames = new Map([['vllm-ascend', 'vLLM-Ascend'], ['vllm-omni', 'vLLM-Omni']]);
const authorLogin = author.toLowerCase();

export async function githubRequest(path, { token, accept } = {}) {
  const headers = { Accept: accept ?? 'application/vnd.github+json' };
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

async function findRepositoryPullRequests(repo, request, login) {
  const matches = new Map();
  const loginLower = login.toLowerCase();
  const query = new URLSearchParams({
    q: `repo:vllm-project/${repo} is:pr author:${login}`,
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
      if (item.user?.login?.toLowerCase() !== loginLower || !item.pull_request) {
        throw new Error(`Unexpected GitHub search result for ${repo} #${item.number}.`);
      }
      matches.set(item.node_id, {
        id: item.node_id,
        repo,
        number: item.number,
        title: item.title,
        authorLogin: login,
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

export async function findPullRequests(request = githubRequest, login = author) {
  return (await Promise.all([...repoNames.keys()].map((repo) => findRepositoryPullRequests(repo, request, login)))).flat();
}

export async function resolveAuthor(input, request = githubRequest) {
  const value = input.trim().replace(/^@/, '');
  if (!value.includes('@')) {
    if (!/^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?$/i.test(value)) {
      throw new Error('请输入有效的 GitHub 用户名或公开邮箱。');
    }
    return value;
  }

  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value)) {
    throw new Error('请输入有效的 GitHub 用户名或公开邮箱。');
  }
  const email = value.toLowerCase();
  const query = new URLSearchParams({ q: `${value} in:email`, per_page: '100' });
  const result = await request(`/search/users?${query}`, { accept: 'application/vnd.github.text-match+json' });
  if (result.incomplete_results) throw new Error('GitHub 邮箱搜索结果不完整，请改用 GitHub 用户名。');
  const matches = result.items.filter((user) => user.text_matches?.some((match) => (
    match.property === 'email' && match.fragment?.trim().toLowerCase() === email
  )));
  if (matches.length === 0) {
    throw new Error('没有找到公开邮箱匹配的帐号；请确认该邮箱已在 GitHub 个人资料中公开，或改用用户名。');
  }
  if (matches.length > 1) throw new Error('这个公开邮箱匹配多个 GitHub 帐号，请改用用户名查询。');
  return matches[0].login;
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
