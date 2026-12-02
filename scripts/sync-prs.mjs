import { rename, rm, writeFile } from 'node:fs/promises';
import { findPullRequests, githubRequest, repoNames } from '../site/github.mjs';
import { refreshFileApprovals } from '../site/file-approvals.mjs';

const token = process.env.GITHUB_TOKEN;
const preview = process.argv.includes('--public-preview');
const output = new URL('../site/prs.json', import.meta.url);
const stagingFile = new URL('../site/.prs.tmp', import.meta.url);

if (!token && !preview) {
  throw new Error('Set GITHUB_TOKEN for the full GitHub file approval sync.');
}

const request = (path) => githubRequest(path, { token });
const permissions = new Map();
function canPush(repo, login) {
  const path = `/repos/vllm-project/${repo}/collaborators/${encodeURIComponent(login)}/permission`;
  if (!permissions.has(path)) {
    permissions.set(path, request(path).then((data) => (
      ['write', 'maintain', 'admin'].includes(data.role_name) || ['write', 'admin'].includes(data.permission)
    )).catch((error) => {
      if (error.status === 404) return false;
      if ([401, 403].includes(error.status) && !error.rateLimited) {
        console.warn(`GitHub could not verify waiver permission for ${repo} / ${login}.`);
        return null;
      }
      throw error;
    }));
  }
  return permissions.get(path);
}

const pullRequests = await findPullRequests(request);
if (!preview) await refreshFileApprovals(pullRequests, { request, canPush, strict: true });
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
if (preview) console.log('Public preview: file approval counts were omitted.');
