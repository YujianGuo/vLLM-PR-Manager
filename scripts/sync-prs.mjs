import { rename, rm, writeFile } from 'node:fs/promises';
import { author, findPullRequests, githubRequest, repoNames } from '../site/github.mjs';

const token = process.env.GITHUB_TOKEN;
const preview = process.argv.includes('--public-preview');
const output = new URL('../site/prs.json', import.meta.url);
const stagingFile = new URL('../site/.prs.tmp', import.meta.url);

if (!token && !preview) {
  throw new Error('Set GITHUB_TOKEN to read GitHub’s repository write-access review data.');
}

const reviewFields = `
  nodes { state authorCanPushToRepository author { login } }
  pageInfo { hasNextPage endCursor }
`;

async function graphql(query, variables) {
  const result = await githubRequest('/graphql', { token, body: { query, variables } });
  if (result.errors?.length) throw new Error(result.errors.map((error) => error.message).join('\n'));
  return result.data;
}

async function readApprovals(pr, firstPage) {
  const reviewers = new Map();
  let page = firstPage;
  while (true) {
    for (const review of page.nodes) {
      const login = review?.author?.login.toLowerCase();
      if (login && login !== author.toLowerCase() && review.state === 'APPROVED') {
        reviewers.set(login, review.authorCanPushToRepository);
      }
    }
    if (!page.pageInfo.hasNextPage) break;
    const data = await graphql(`query ($id: ID!, $cursor: String!) {
      node(id: $id) { ... on PullRequest {
        latestOpinionatedReviews(first: 50, after: $cursor) { ${reviewFields} }
      } }
    }`, { id: pr.id, cursor: page.pageInfo.endCursor });
    page = data.node.latestOpinionatedReviews;
  }
  pr.approvedReviewers = [...reviewers.keys()].sort();
  pr.approvals = [...reviewers.values()].filter(Boolean).length;
}

async function populateApprovals(pullRequests) {
  const byId = new Map(pullRequests.map((pr) => [pr.id, pr]));
  for (let start = 0; start < pullRequests.length; start += 25) {
    const ids = pullRequests.slice(start, start + 25).map((pr) => pr.id);
    const { nodes } = await graphql(`query ($ids: [ID!]!) {
      nodes(ids: $ids) { ... on PullRequest {
        id
        latestOpinionatedReviews(first: 50) { ${reviewFields} }
      } }
    }`, { ids });
    if (nodes.length !== ids.length || nodes.some((node) => !node?.latestOpinionatedReviews)) {
      throw new Error('GitHub did not return all requested PR reviews.');
    }
    for (const node of nodes) {
      const pr = byId.get(node.id);
      await readApprovals(pr, node.latestOpinionatedReviews);
    }
  }
}

const pullRequests = await findPullRequests((path) => githubRequest(path, { token }));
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
console.log([...repoNames.keys()].map((repo) => `${repo}=${pullRequests.filter((pr) => pr.repo === repo).length}`).join(', '));
if (preview) console.log('Public preview: approval counts were omitted.');
