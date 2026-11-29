<div align="center">

# Artdekt

**给你和 AI Agent 用的开源作品工作台**

画板 · 文档 · HTML 预览 · 白板 · 幻灯片 · 分镜 · 本机运行与自托管

[使用文档](website/content/docs/index.mdx) · [English README](README.en.md)

</div>

---

## 这是什么？

和 AI Agent 一起做设计、写技术方案或搭原型时，光靠聊天框很难看清效果，也没法指着某个按钮说「这里往左挪一点」。

**Artdekt**把 Agent 生成的**画板、文档、HTML、白板、幻灯片和分镜**直接呈现在浏览器里：你在具体位置留下批注，Agent 通过本地 CLI 拉取评论、修改源文件、推送新版，再在原评论下回复。

## 核心功能

- **画板（Artboard）**：多页设计稿并排对比，支持缩放平移、元素图层与样式检查、定点批注、方案投票、验收打回、手机样机和交互原型。
- **文档（Document）**：富文本方案评审，支持划词评论、浏览器直接改字、引用其他作品与块定位、发起问答/批准、验收报告和历史差异对比。
- **HTML 预览**：在独立沙盒域里运行网页原型，边点交互边把选区反馈发给 Agent。
- **白板、幻灯片与分镜**：画流程图、带演讲者备注放演示文稿、剪辑分镜导出 MP4。
- **多宿主 Agent 集成**：内置 Skill（`artdekt skills get artifacts`），支持 Claude Code、Codex（含审批与规划任务）、Pi、Antigravity、GitHub Copilot CLI、DeepSeek Harness 及自定义宿主。
- **公开分享与好友空间**：一键生成免登录只读快照链接，或通过 GitHub 邀请朋友拥有完全独立的工作空间。
- **本机优先 & 自托管**：从源码构建后本机运行，也支持 Docker Compose / Dokploy 部署、共享容量管理与 S3 存储接入。

> Artdekt 不连任何官方云服务，没有订阅，也不会自动下载上游包。所有数据都在你自己的电脑或服务器上。

---

## 当前进度（2026-11-29）

这个仓库目前处于**学习/验证场景下的本地作品工作台**阶段：主干功能可用，按项目逐块补齐命令行和评审能力。每一块都有设计稿（`docs/specs/`）、测试和独立审阅记录，详细进度见 [工程进度](docs/ENGINEERING-SOURCE-STATUS.md)。

| 部分                     | 状态   | 用户能做什么                                                                                                  |
| ------------------------ | ------ | ------------------------------------------------------------------------------------------------------------- |
| 画板、文档、HTML、白板   | 可用   | 浏览器里查看、批注、改字；Agent 用 CLI 读批注、改源文件、回复                                                 |
| 评审协议（项目 A）       | 完成   | 文档里的问题整页提交、终端代答；核验报告的通过 / 打回 / 豁免                                                  |
| 开发服务器预览（项目 E） | 完成   | 把本机正在跑的网页（如 `localhost:5173`）接进工作台，在页面上直接批注                                         |
| 小命令（项目 B）         | 完成   | `icons` 离线找图标名；`modules` 给作品打业务模块标签；`scene` 读白板结构并标出谁画的；`check --page` 检查单页 |
| pull 整批拉取（项目 C）  | 完成   | 从自建 Hub 一次拉全部作品，每个作品给出状态；`--dry-run`、`--force`、`--as`、`--project`、按链接拉            |
| 数据报告（项目 D）       | 未开始 | —                                                                                                             |
| 幻灯片编辑、分镜视频     | 不投入 | 幻灯片只能只读打开；分镜视频这一轮不做                                                                        |

**测试**：`artifacts` 下 288 个测试文件、2323 条用例，另有 hooks 56 条、Pi 14 条、发布脚本 19 条、文档站 18 条。最近一轮只有 1 条与启动打开浏览器有关的用例偶发失败，单独重跑通过。

**已知问题**（不影响日常使用，记录在各项目的审阅台账里）：

- 用 IP 登录 Hub、却从页面复制了域名形式的作品链接时，`pull <链接>` 会被拒绝；改用 `--artifact`。
- 重新 `link` 会清空同步记录，之前用 `--project` 拉来的作品再 push 会推到新绑定的项目。
- 同时保存白板和 Agent 写白板时，Agent 新加的元素可能被记成人画的。

---

## 给团队成员：从这个私有仓库安装

前提：已被加入仓库协作者；本机有 Git、Node.js 22、pnpm 10。

```bash
git clone https://github.com/yumubi/artdekt.git
cd artdekt/artifacts
pnpm install --frozen-lockfile
pnpm build
```

构建完成后有两种用法：

1. **自己在浏览器里看作品**：

   ```bash
   node dist/cli.cjs start --project-dir /绝对路径/你的项目 --no-open --foreground
   ```

   打开终端打印的完整 URL（带 `key`）。作品放在项目的 `.artdekt/artifacts/` 下，关掉进程不会删除作品。

2. **让 Agent 用它**（以 Claude Code 为例）：

   ```bash
   cd /绝对路径/你的项目
   claude --plugin-dir /绝对路径/artdekt
   ```

   插件会带上 `artifacts` Skill；在对话里让 Agent 画白板、写方案文档或做画板，它会自己调用 `skills/artifacts/app/artdekt.cjs`。Codex、Pi、Antigravity、GitHub Copilot CLI 的接法见 [安装说明](docs/install.md#agent-集成)。

想多台电脑共用一个工作台时，按 [自托管部署](docs/self-hosting.md) 起一台 Hub，再用 [远程 CLI](docs/remote-cli.md) 的 `login`、`link`、`pull`、`push`。

更新：`git pull` 后在 `artifacts/` 里重新 `pnpm install --frozen-lockfile && pnpm build`，再重启 `start`。

---

## 快速开始

### 1. 从源码构建

artdekt 目前不提供安装包，在本机从源码构建（需要 Git、Node.js 22 和 pnpm）：

```bash
# 在本仓库检出目录下执行
cd artifacts
pnpm install --frozen-lockfile
pnpm build
node dist/cli.cjs start --project-dir /绝对路径/你的项目 --no-open --foreground
```

打开终端打印的完整 URL 即可进入工作台。详见 [安装说明](docs/install.md) 和 [发布说明](docs/releasing.md)。

### 2. 部署到自己的服务器

需要两个 HTTPS 域名（主站 `27319` + 画板隔离预览 `27329`）：

```bash
export ARTDEKT_PUBLIC_ORIGIN=https://artdekt.example.com
export ARTDEKT_BOARD_ORIGIN=https://preview.example.net
docker compose up --build -d
```

反向代理、Dokploy 部署和 GitHub 登录配置见 [自托管部署](docs/self-hosting.md)。

### 3. 连接本地 CLI 与 Agent

```bash
# 查看内置 Skill 与当前绑定状态
artdekt skills get artifacts
artdekt remote status --json

# 配对远程工作台并绑定本地项目
artdekt login https://你的-artdekt-域名 --name "我的电脑"
artdekt link
artdekt push --artifact html/hello
```

更多用法见 [远程 CLI](docs/remote-cli.md) 和 [Agent 接入指南](website/content/docs/agent.mdx)。

---

## 文档导航

- [使用文档（中英双语，源码在 `website/content/docs/`，自托管实例在 `/docs` 提供）](website/content/docs/index.mdx)
- [源码构建与安装说明](docs/install.md)
- [Docker / Dokploy 自托管](docs/self-hosting.md)
- [HTTPS 远程 CLI 与设备配对](docs/remote-cli.md)
- [CLI 命令速查](docs/artifacts-cli.md)
- [公开只读分享](docs/public-sharing.md)
- [作品多选与回收站](docs/artifact-trash.md)
- [成员管理与 S3 存储](docs/members-storage.md)
- [文档站本地预览与构建](website/README.md)
- [上游能力对照](docs/upstream-capabilities.md) · [上游阶段交付记录](docs/upstream-history/DELIVERY_GOAL.md)

## 来源与许可证

Artdekt 基于 [yusixian/anjian](https://github.com/yusixian/anjian)（提交 `d66b11946f7eccf688cb1eaa0159590778e27f73`，AGPL-3.0）二次分叉并独立维护，与 Innei/ryugi、artideck 无关联。anjian 本身基于 [Innei/ryugi v1.51.2](https://github.com/Innei/ryugi/tree/v1.51.2)（提交 `6054b65ab9b2208a234a78632eb065cfeb3eb166`）分叉，持续对照上游正式版本并按授权实现适合本地与自托管的能力。感谢 Innei 与 Ryugi 贡献者，也感谢 Jesse Vincent 与 [Superpowers](https://github.com/obra/superpowers) 贡献者；完整历史来源见 [UPSTREAM.md](UPSTREAM.md)。

- **Skills、集成与文档**：[MIT License](LICENSE)
- **`artifacts/` 应用及构建产物**：[AGPL-3.0-only](artifacts/LICENSE)
- **第三方依赖**：遵循各自开源协议

项目改名不改变继承代码的许可证；如修改后对外提供网络服务，须遵守 AGPL-3.0 的对应源码开放要求。
