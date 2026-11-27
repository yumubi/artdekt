# artdekt 发布说明

artdekt 目前还没有自有的仓库地址，发布链路停用：

- 发布类 workflow（`release.yml`、`linux-package.yml`、`macos-package.yml`、`version-pr.yml`）的任务都设为不执行。
- `scripts/check-release.mjs`、`scripts/release/publish.mjs` 仍指向上游仓库，未启用。

交付方式是从源码构建，步骤见 [安装说明](install.md)：

```bash
cd artifacts
pnpm install --frozen-lockfile
pnpm build
```

上游 anjian 的发布操作手册保留在 [upstream-history/releasing.md](upstream-history/releasing.md)，仅作来源追溯。
