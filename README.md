# vLLM PR Manager

在 GitHub Pages 跟踪 [@YujianGuo](https://github.com/YujianGuo) 提交到 `vllm-project/vllm-ascend` 和 `vllm-project/vllm-omni` 的 PR。

打开 [PR 管理站点](https://yujianguo.github.io/vLLM-PR-Manager/)。列表按 Open、Draft、Closed 和 Merged 分组，组内按 GitHub 的 PR 创建时间倒序。可以按仓库、状态、编号、标题和备注筛选。备注保存在当前浏览器，可以在对应 PR 的备注栏编辑或清空。

页面打开时会自动从 GitHub 刷新 PR 和文件审批状态；也可以点击「立即刷新」。每天北京时间 08:55，GitHub Actions 仍会同步并发布快照。页面默认显示 `@YujianGuo`，上方搜索框可按 GitHub 用户名或公开邮箱查看其他用户在这两个仓库的公开 PR。邮箱必须已在 GitHub 个人资料中公开；私有邮箱无法用于反查帐号。

Approvals 显示「已批准文件数 / 需要批准文件数」。vLLM-Ascend 按目标分支的 CODEOWNERS 和上游 `ci-gate` 的审批规则统计。无 owner、仅由 PR 作者负责或已获有效豁免的文件不计入。vLLM-Omni 按目标分支的 GitHub CODEOWNERS 匹配规则统计。`0/0` 表示没有需要 owner 批准的文件，`—` 表示文件审批暂无法核验。

## 本地预览

使用 Node.js 20 或以上版本生成数据，再通过 HTTP 提供 `site/` 目录。

```sh
node scripts/sync-prs.mjs --public-preview
npx --yes serve site
```

公开预览模式生成真实 PR 列表，审批数显示为 `—`。设置 `GITHUB_TOKEN` 后去掉 `--public-preview` 即可生成包含审批数的快照。工作流在配置了 `PR_SYNC_TOKEN` 仓库密钥时优先使用该密钥读取 GitHub API。
