# vLLM PR Manager

在 GitHub Pages 跟踪 [@YujianGuo](https://github.com/YujianGuo) 提交到 `vllm-project/vllm-ascend` 和 `vllm-project/vllm-omni` 的 PR。

打开 [PR 管理站点](https://yujianguo.github.io/vLLM-PR-Manager/)。列表按 Open、Draft、Closed 和 Merged 分组，组内按 GitHub 的 PR 创建时间倒序。可以按仓库、状态、编号、标题和备注筛选。备注保存在当前浏览器，可以在对应 PR 的备注栏编辑或清空。

Approvals 按拥有目标仓库写权限的 reviewer 去重，统计 GitHub 最新有效评审意见为 `APPROVED` 的人数。同步每小时尝试运行一次，也可以在 Actions 中手动运行 **Sync PRs and deploy Pages**。同步成功后才发布新数据快照。

## 本地预览

使用 Node.js 20 或以上版本生成数据，再通过 HTTP 提供 `site/` 目录。

```sh
node scripts/sync-prs.mjs --public-preview
npx --yes serve site
```

公开预览模式生成真实 PR 列表，审批数显示为 `—`。设置 `GITHUB_TOKEN` 后去掉 `--public-preview` 即可生成包含审批数的快照。工作流在配置了 `PR_SYNC_TOKEN` 仓库密钥时优先使用该密钥读取 GitHub API。
