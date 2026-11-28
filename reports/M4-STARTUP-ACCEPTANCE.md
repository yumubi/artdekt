# M4 启动验收报告

这份报告确认 artdekt 能按 SPEC §7 M4 的要求从源码构建产物启动，并在浏览器里打开四类作品。结论：`node artifacts/dist/cli.cjs <fixture> --no-open` 启动后，查看器返回 HTTP 200；HTML、文档、画板、幻灯片四类作品都能渲染；评论在服务重启后保留。17 项检查全部通过。

提纲：怎么验 → 结果 → 证据文件 → 缺点与边界 → 怎么复跑。

## 1. 怎么验

是指：用一套脚本生成的样例项目，从 `artifacts/dist/cli.cjs` 前台启动服务，再逐项检查页面、接口、`check` 和评论持久化。服务跑在独立的临时目录和随机端口上，不碰本机正在用的 artdekt 或 Ryugi 服务。

```mermaid
flowchart LR
  A[生成样例项目<br/>html / document / artboard / slides 各一个] --> B[前台启动<br/>node artifacts/dist/cli.cjs fixture --no-open]
  B --> C[查看器首页 HTTP 200]
  C --> D[每个作品：页面 200<br/>+ check 无警告]
  D --> E[Hub 作品列表里<br/>标题与文件一致]
  E --> F[文档状态接口 200<br/>不存在的文档 404]
  F --> G[加一条评论 → 重启服务<br/>评论还在]
```

基本步骤：

1. 最开始，脚本在临时目录写入四个作品，并设置独立的 `ARTDEKT_SERVER_HOME`、`ARTDEKT_RUNTIME_DIR` 和端口 0（也就是让系统随机分配空闲端口）。
2. 接着，前台启动 CLI，读取它打印的查看器地址，请求首页。
3. 然后，对每个作品用 `start --artifact` 取得链接（确认复用的是同一个服务），请求页面，再跑 `check`。
4. 再通过 Hub 的作品列表接口 `/api/hub/artifacts` 确认服务端确实读到了每个作品的内容，并用一个不存在的文档做反例。
5. 最后，给文档加一条评论，停掉服务再前台启动一次，读评论列表确认它还在。

浏览器截图用 agent-browser 在同一次运行里截取（脚本加 `--keep` 让服务保持运行）。

## 2. 结果

构建：`0.18.23`。截图来自提交 `62ae5cb` 的构建；`reports/m4/smoke.json` 在全分支评审修正脚本后，最近一次于提交 `740f982` 重新生成（构建时工作区干净，`state: clean`），17 项仍全部通过。

| 检查                                                                                 | 结果     |
| ------------------------------------------------------------------------------------ | -------- |
| 前台启动打印查看器地址                                                               | 通过     |
| 查看器首页 HTTP 200                                                                  | 通过     |
| html/tuner、document/plan、artboard/nav、slides/talk 页面 HTTP 200，且复用同一个服务 | 4 项通过 |
| 上述四个作品 `check` 无警告                                                          | 4 项通过 |
| 文档、画板、幻灯片在 Hub 列表里的标题与文件一致（`M4 文档冒烟` 等）                  | 3 项通过 |
| 文档状态接口 `/api/document/plan/state` 返回 200                                     | 通过     |
| 反例：不存在的文档状态接口返回 404                                                   | 通过     |
| 加评论后重启服务，评论仍在                                                           | 2 项通过 |

浏览器里看到的内容（截图见下一节）：

- HTML：标题"M4 HTML 冒烟"和"点我"按钮。
- 文档：标题和正文"文档能打开、能渲染。"，右侧评论数 1（就是持久化检查加的那条）。
- 画板：标题"导航 — 第 1 轮"，选择组 q1 的两个方案，底部提交栏。
- 幻灯片：两页缩略图和第 1 页正文。

## 3. 证据文件

- `reports/m4/smoke.json`：每一步的结果、HTTP 状态码、构建版本和提交号。
- `reports/m4/html-tuner.png`、`document-plan.png`、`artboard-nav.png`、`slides-talk.png`：四类作品的浏览器截图。
- `scripts/m4-smoke.mjs`：验收脚本本身。

## 4. 缺点与边界

- 页面路由的 200 证明不了作品能打开。实测 `/document/doesNotExist123` 也返回 200，因为查看器是单页应用，任何作品路径都先返回同一个页面。所以内容是靠 Hub 列表里的标题和文档状态接口证明的，渲染是靠截图证明的。注意和"接口返回 200"区分：接口对不存在的作品会返回 404。
- HTML 作品的内容放在另一个端口的 iframe 里，页面文字里读不到；脚本也没有对 HTML 作品做标题检查，所以 HTML 只有截图这一种渲染证据。
- 截图不是脚本自动截的，要用 agent-browser 手动截。脚本只负责 HTTP、`check` 和持久化。
- 全分支评审发现，`62ae5cb` 版本脚本的第 1 步写死为通过、出错时不写报告也不清理。已修正（`eb2f526`）：每一步都能失败，出错会写出 `passed: false` 并清理临时目录，开跑前先删掉旧的 `smoke.json`。
- 幻灯片只做了渲染冒烟。你已决定不再投入幻灯片功能，这一项只是因为 SPEC 的 M4 清单列了它。
- 这次在开发机上运行，Node 24、pnpm 11。SPEC 要求的"干净机器可跑通 M4"属于 M5。

## 5. 怎么复跑

```bash
cd artifacts && pnpm build && cd ..
node scripts/m4-smoke.mjs        # 结果写进 reports/m4/smoke.json，全部通过时退出码 0
node scripts/m4-smoke.mjs --keep # 跑完保留服务并打印各作品链接，用来截图；Ctrl+C 结束
```
