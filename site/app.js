import { findPullRequests, repoNames, resolveAuthor } from './github.mjs?v=author-search';
import { refreshFileApprovals } from './file-approvals.mjs';

const statusNames = ['Open', 'Draft', 'Closed', 'Merged'];
const shortDate = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeZone: 'Asia/Shanghai' });
const syncDate = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Shanghai' });
const storageKey = 'vllm-pr-manager:notes:v1';
const $ = (selector) => document.querySelector(selector);
const tableWrap = $('#table-wrap');
const table = $('table');
const listMessage = $('#list-message');
const repoFilter = $('#repo-filter');
const search = $('#search');
const allStatus = $('#all-status');
const statusCards = [...document.querySelectorAll('.status-card')];
const dialog = $('#note-dialog');
const noteText = $('#note-text');
const noteError = $('#note-error');
const refresh = $('#refresh-prs');
const authorForm = $('#author-search');
const authorInput = $('#author-query');
const authorSearchButton = $('#author-search-button');
const authorLink = $('.author');
const listTitle = $('#list-title');
const syncState = $('#sync-state');
const syncTime = $('#sync-time');
const syncMessage = $('#sync-message');
const syncActions = $('#sync-actions');

let entries = [];
let snapshot = null;
let currentAuthor = 'YujianGuo';
let syncing = false;
let selectedStatus = '';
let activeNote = null;
let activeButton = null;
let notes = readNotes();

function readNotes() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? '{}');
    return new Map(Object.entries(saved).filter(([, value]) => typeof value === 'string'));
  } catch {
    return new Map();
  }
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function statusLabel(label, className) {
  const node = element('span', `${className} ${label.toLowerCase()}`);
  const dot = element('i');
  dot.setAttribute('aria-hidden', 'true');
  node.append(dot, label);
  return node;
}

function noteKey(pr) {
  return `${pr.repo}#${pr.number}`;
}

function noteButton(pr) {
  const value = notes.get(noteKey(pr));
  const button = element('button');
  button.type = 'button';
  button.dataset.noteKey = noteKey(pr);
  button.setAttribute('aria-label', `${value ? '编辑' : '添加'} ${repoNames.get(pr.repo)} #${pr.number} 的备注`);
  button.append(element('span', 'note-text', value || '+ 添加备注'));
  button.addEventListener('click', () => {
    activeNote = pr;
    activeButton = button;
    $('#note-pr').textContent = `${repoNames.get(pr.repo)} #${pr.number} · ${pr.title}`;
    noteText.value = notes.get(noteKey(pr)) ?? '';
    noteError.hidden = true;
    dialog.showModal();
  });
  return button;
}

function prRow(pr) {
  const row = element('tr', 'pr');
  const number = row.insertCell();
  number.append(element('span', 'number', `#${pr.number}`), element('span', 'repo', repoNames.get(pr.repo)));

  const title = row.insertCell();
  const created = element('time', 'created', shortDate.format(new Date(pr.createdAt)));
  created.dateTime = pr.createdAt;
  title.append(element('span', 'pr-title', pr.title), created);
  row.insertCell().append(statusLabel(pr.status, 'badge'));

  const approval = row.insertCell();
  const progress = pr.fileApprovals;
  approval.className = progress ? 'approvals' : 'approvals unknown';
  approval.textContent = progress ? `${progress.approved}/${progress.required}` : '—';
  approval.title = progress ? `已批准 ${progress.approved} 个文件，共 ${progress.required} 个文件需要批准` : '文件审批待核验';

  const note = row.insertCell();
  note.className = 'note';
  note.append(noteButton(pr));

  const link = element('a', 'external', 'GitHub ↗');
  link.href = `https://github.com/vllm-project/${pr.repo}/pull/${pr.number}`;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.setAttribute('aria-label', `在 GitHub 打开 ${repoNames.get(pr.repo)} #${pr.number}（新标签页）`);
  row.insertCell().append(link);
  return row;
}

function render() {
  const term = search.value.trim().toLowerCase();
  const candidates = entries.filter((pr) => {
    if (repoFilter.value && repoFilter.value !== pr.repo) return false;
    const searchable = `#${pr.number} ${pr.title} ${pr.repo} ${notes.get(noteKey(pr)) ?? ''}`;
    return searchable.toLowerCase().includes(term);
  });

  const groups = [];
  let visible = 0;
  for (const card of statusCards) {
    const status = card.dataset.status;
    const items = candidates.filter((pr) => pr.status === status);
    card.querySelector('strong').textContent = items.length;
    card.setAttribute('aria-pressed', status === selectedStatus);
    if (!items.length || (selectedStatus && selectedStatus !== status)) continue;

    const body = element('tbody');
    const group = element('tr', 'group');
    const heading = element('th');
    const label = statusLabel(status, 'group-label');
    label.append(element('span', '', `(${items.length})`));
    heading.scope = 'rowgroup';
    heading.colSpan = 6;
    heading.className = status.toLowerCase();
    heading.append(label);
    group.append(heading);
    body.append(group, ...items.map(prRow));
    groups.push(body);
    visible += items.length;
  }

  allStatus.setAttribute('aria-pressed', !selectedStatus);
  table.replaceChildren(table.tHead, ...groups);
  $('#result-count').textContent = `${visible} 条`;
  tableWrap.hidden = visible === 0;
  listMessage.hidden = visible !== 0;
  if (!visible) listMessage.textContent = '没有符合当前筛选条件的 PR。';
}

for (const card of statusCards) {
  card.addEventListener('click', () => {
    selectedStatus = selectedStatus === card.dataset.status ? '' : card.dataset.status;
    render();
  });
}
allStatus.addEventListener('click', () => {
  selectedStatus = '';
  render();
});
repoFilter.addEventListener('change', render);
search.addEventListener('input', render);

$('#note-cancel').addEventListener('click', () => dialog.close());
dialog.addEventListener('close', () => {
  const key = activeButton?.dataset.noteKey;
  const button = [...table.querySelectorAll('[data-note-key]')].find((item) => item.dataset.noteKey === key);
  (button ?? search).focus();
  activeButton = null;
  activeNote = null;
});
$('#note-form').addEventListener('submit', (event) => {
  event.preventDefault();
  if (!activeNote) return;
  const updated = new Map(notes);
  const key = noteKey(activeNote);
  const value = noteText.value.trim();
  if (value) updated.set(key, value);
  else updated.delete(key);
  try {
    localStorage.setItem(storageKey, JSON.stringify(Object.fromEntries(updated)));
  } catch {
    noteError.hidden = false;
    return;
  }
  notes = updated;
  render();
  dialog.close();
});
window.addEventListener('storage', (event) => {
  if (event.key === storageKey || event.key === null) {
    notes = readNotes();
    render();
  }
});

async function loadSnapshot() {
  const response = await fetch('./prs.json', { cache: 'no-cache', signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const data = await response.json();
  if (!Array.isArray(data.pullRequests) || !Number.isFinite(Date.parse(data.updatedAt))) {
    throw new Error('Invalid snapshot');
  }
  return data;
}

function showEntries(pullRequests) {
  entries = pullRequests.filter((pr) => repoNames.has(pr.repo) && statusNames.includes(pr.status));
  entries.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.number - a.number);
  render();
  for (const control of [...statusCards, allStatus, repoFilter, search]) control.disabled = false;
}

function showAuthor(login) {
  currentAuthor = login;
  authorLink.href = `https://github.com/${encodeURIComponent(login)}`;
  authorLink.replaceChildren(`${login.startsWith('@') ? '' : '@'}${login} `, element('span', '', '↗'));
  authorLink.querySelector('span').setAttribute('aria-hidden', 'true');
  listTitle.textContent = `@${login.replace(/^@/, '')} 的 PR 列表`;
}

function showSync(state, message = '', updatedAt) {
  syncState.dataset.state = state;
  syncMessage.textContent = message;
  syncActions.hidden = state !== 'partial' || currentAuthor.toLowerCase() !== 'yujianguo';
  if (updatedAt) {
    syncTime.dateTime = updatedAt;
    syncTime.textContent = `${syncDate.format(new Date(updatedAt))} 北京时间`;
  }
}

async function synchronize(authorInputValue, { resolveInput = false, snapshotPromise } = {}) {
  if (syncing) return;
  syncing = true;
  refresh.disabled = true;
  refresh.textContent = '刷新中…';
  authorInput.disabled = true;
  authorSearchButton.disabled = true;
  showSync('loading', resolveInput ? '正在查询 GitHub 用户…' : '正在连接 GitHub…');
  const latestSnapshot = snapshotPromise ?? loadSnapshot().then((data) => {
    snapshot = data;
    return data;
  }).catch(() => snapshot);
  try {
    const login = resolveInput ? await resolveAuthor(authorInputValue) : authorInputValue;
    const pullRequests = await findPullRequests(undefined, login);
    const updatedAt = new Date().toISOString();
    showAuthor(login);
    selectedStatus = '';
    repoFilter.value = '';
    search.value = '';
    showEntries(pullRequests);
    showSync('loading', 'PR 列表已更新，正在核对文件审批…', updatedAt);
    snapshot = await latestSnapshot;
    await refreshFileApprovals(pullRequests, { previous: snapshot?.pullRequests ?? [] });
    render();
    if (pullRequests.some((pr) => !pr.fileApprovals)) {
      showSync('partial', '列表已更新，部分文件审批待核验。');
    } else {
      showSync('ready', '已从 GitHub 刷新。');
    }
  } catch (error) {
    console.error('Could not refresh pull requests', error);
    showSync('error', error.rateLimited ? 'GitHub 请求达到限额，请稍后重试。' : 'GitHub 刷新失败，请重试。');
  } finally {
    syncing = false;
    refresh.disabled = false;
    refresh.textContent = '立即刷新';
    authorInput.disabled = false;
    authorSearchButton.disabled = false;
  }
}

refresh.addEventListener('click', () => synchronize(currentAuthor));
authorForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const query = authorInput.value.trim();
  if (!query) {
    showSync('error', '请输入 GitHub 用户名或公开邮箱。');
    authorInput.focus();
    return;
  }
  synchronize(query, { resolveInput: true });
});

const initialSnapshot = loadSnapshot().then((data) => {
  snapshot = data;
  showEntries(data.pullRequests);
  showSync('loading', '页面打开后正在自动同步最新状态。', data.updatedAt);
  return data;
}).catch((error) => {
  console.error('Could not load the PR snapshot', error);
  syncTime.textContent = '正在连接 GitHub…';
  listMessage.textContent = '快照暂不可用，正在直接从 GitHub 同步 PR。';
  return null;
});
void synchronize(currentAuthor, { snapshotPromise: initialSnapshot });
