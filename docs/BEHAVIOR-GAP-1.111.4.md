# artdekt 与 1.111.4 行为对照报告（M2）

日期：2026-11-27。对照双方：artdekt `0.18.23`（本仓库 `886653c`，基于 anjian `d66b119`）与 ryugi-artifacts `1.111.4`（本机已有安装包，daemon 二进制 `1.111.3 (src 9b0cb1c2c0d3)`）。

## 总述

这轮把两边同时跑起来，用同一组输入比对外部行为，得出 4 类差距：

1. **幻灯片格式不兼容**：影响最大。1.111.4 的幻灯片是一个 reveal.js 结构的 `index.html`，artdekt 是一个纯文本 `deck.json`，双方互相打不开对方的作品。
2. **CLI 输出契约不同**：1.111.4 所有命令输出统一信封 `ryugi.cli/v1`，并带 `--format/--fields/--quiet` 等全局选项；artdekt 输出一行以 `type` 区分的 JSON。按 1.111.4 写的 Agent 指引在 artdekt 上读不懂结果。
3. **命令面差异**：1.111.4 独有 23 个命令里的 16 个，其中一部分属于官方云和安装分发，按产品边界不需要补；另一部分（`write-document`、`scene`、`get`、`icons`、`report` 等）是本地可用能力，需要逐项评估。
4. **v1.111.0 → v1.111.4 发布说明里的增量**：拆成 19 条。其中 4 条是官方自更新和 macOS daemon 打包问题，与 artdekt 无关；其余 15 条需要在 M3 逐条核实或实现。

HTML 作品渲染、作品列表接口（`/api/artifacts`、`/api/hub/artifacts`）的响应结构两边一致，不需要改。

提纲：

- 一、怎么对照的（方法、边界）
- 二、差距清单（按优先级）
- 三、发布说明增量逐条映射
- 四、两边一致、不需要动的部分
- 五、需要介入的事项

## 一、怎么对照的

**是什么问题**：是指我们不能读 1.111.4 的打包代码（许可证不允许，包内 `AGENTS.md` 也要求先确认），只能把它当黑盒，看它对外表现成什么样，再拿 artdekt 对比。

**怎么做**：

1. 最开始，准备两个内容相同的测试项目：一个 HTML 作品 `html/hello`、一个幻灯片 `slides/deck`。1.111.4 的放在 `.ryugi/artifacts/`，artdekt 的放在 `.artdekt/artifacts/`。
2. 接着，两边各起一个前台服务：1.111.4 在 27391 端口、使用临时 HOME；artdekt 在 27392 端口、使用临时 `ARTDEKT_SERVER_HOME`。
3. 然后做三层比对：
   - CLI：比 `--help` 列出的命令，以及 7 个共有命令的选项名；
   - HTTP：用浏览器打开首页、HTML 作品页、幻灯片页，记录页面实际发出的请求（路径、状态码），再对 JSON 接口比字段路径和类型；
   - 页面：同样三个页面各截一张图，人工对比。
4. 如果某个页面两边都没渲染出来（本轮幻灯片就是），换成各自合法的格式再跑一次，并把"格式不兼容"本身记为差距。

```mermaid
sequenceDiagram
  participant T as 对照脚本
  participant U as 1.111.4 服务(27391)
  participant A as artdekt 服务(27392)
  T->>U: 同一组 CLI 命令 / HTTP 请求 / 页面
  T->>A: 同一组 CLI 命令 / HTTP 请求 / 页面
  U-->>T: help 文本、状态码、JSON 字段、截图
  A-->>T: help 文本、状态码、JSON 字段、截图
  T->>T: 只比较选项名、字段路径、状态码和页面表现
```

```mermaid
flowchart LR
  P[打开幻灯片页] --> Q{两边都渲染出来?}
  Q -- 是 --> R[记录请求与截图]
  Q -- 否 --> S[按各自文档换成合法格式重跑]
  S --> T[把格式不兼容记为差距]
```

**缺点与边界**：

- 这台机器上已经在跑你的 Artideck hub 1.115.1（launchd 标签 `dev.ryugi.daemon`），它占着按用户号命名的 agent socket `/tmp/ryugi-501/hub.sock`。所以本轮 1.111.4 实例启动时报 `another hub owns the agent socket`，**它的 Agent 通道相关功能没有被测到**：评论推送给 Agent、会话订阅、选案轮次送达。这一块的差距只能依据发布说明，没有实测。
- 只覆盖了 HTML 和幻灯片两类作品；文档、画板、白板、分镜的页面没有比对。
- 原始证据（help 全文、截图、响应体）放在临时目录 `/tmp/artdekt-m2.52lH/`，**不进仓库**：上游包是专有许可，本报告只记录选项名、字段名和观察结论，不摘录上游文本。

## 二、差距清单

优先级的意思：P0 是会让同一份作品或同一份 Agent 指引在两边表现不一致的；P1 是 1.111.4 有、artdekt 没有的本地能力；P2 是体验细节。

### P0-1 幻灯片存储格式不兼容

**是什么问题**：是指同一个幻灯片作品在两边用的是两种完全不同的文件。

|                               | 1.111.4                                                                                    | artdekt                                          |
| ----------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------ |
| 文件                          | `slides/<id>/index.html`                                                                   | `slides/<id>/deck.json`                          |
| 结构                          | `<div class="reveal"><div class="slides">` 里每页一个带 `id` 的 `<section>`，1280×720 画布 | `slides` 数组，每页 `id/title/body/notes` 纯文本 |
| 服务端补充能力（README 所述） | reveal.js 引擎、代码高亮与分步、Magic Move、Mermaid、KaTeX                                 | 无（纯文本）                                     |
| 查看器                        | 单页/网格切换、导出、演讲者模式、胶片条                                                    | 可编辑、Agent 反馈、分享、放映                   |

实测现象：

- 把只有 `<section>`、没有 reveal 外层的 `index.html` 给 1.111.4，页面提示 `index.html has no <div class="reveal"><div class="slides">`；
- 同一个文件给 artdekt，artdekt 不报错，而是显示一页默认模板"本页标题 / 本页正文"。也就是说，**1.111.4 的幻灯片拷到 artdekt 下会被静默当成空稿**。注意和"文件被覆盖"区分：实测原文件没有被改，只多了一个 `.artifact-id`。

两边合法格式的示例（示例，字段名真实）：

```html
<!-- 1.111.4：.ryugi/artifacts/slides/deck/index.html -->
<div class="reveal">
  <div class="slides">
    <section id="opening">
      <h1>Launch briefing</h1>
      <p>What ships this week</p>
    </section>
  </div>
</div>
```

```json
// artdekt：.artdekt/artifacts/slides/deck/deck.json
{
  "slides": [
    { "id": "opening", "title": "Launch briefing", "body": "What ships this week", "notes": "" }
  ],
  "title": "Launch briefing",
  "version": 1
}
```

**怎么做（M3 建议步骤）**：

1. 最开始，让 artdekt 识别 `index.html` 幻灯片：目录里没有 `deck.json`、但有符合 reveal 结构的 `index.html` 时，按 `<section id>` 读出页面。
2. 接着，渲染层先支持纯 HTML 页面内容；代码高亮、Mermaid、KaTeX 复用 artdekt 文档里已有的渲染能力（Mermaid 已有）。
3. 如果 `index.html` 结构不合法，给出和 1.111.4 一样明确的提示，而不是静默显示默认模板。
4. Magic Move、演讲者模式、导出这类增强功能单独排期。

**缺点与边界**：两种格式并存后，编辑器写回时必须保持原格式，否则会把 HTML 稿降级成纯文本。工作量估计是 M3 里最大的一项（假设：约 3–5 天）。

### P0-2 CLI 输出契约不同

**是什么问题**：是指同一条命令的 JSON 输出结构不同。按 1.111.4 写的 Agent 指引读的是 `data.status`、`next[]`，在 artdekt 上读不到。

实测 `check --json --artifact html/hello` 的字段（值为本次实测）：

| 1.111.4                                                                                   | artdekt                 |
| ----------------------------------------------------------------------------------------- | ----------------------- |
| `schema: "ryugi.cli/v1"`，也就是输出格式的版本号                                          | 无                      |
| `command: "check"`、`outcome: "success"`                                                  | `type: "checked"`       |
| `data.status / data.static / data.runtime: "clean"`，也就是总体、静态、运行时三项检查结论 | 无，只有 `warnings: []` |
| `data.issues[]`、`data.pending[]`、`data.evidence{...}`、`data.file`                      | 无                      |
| `next[]`：建议的下一条命令（`argv` + `label`）                                            | 无                      |

另外，1.111.4 所有命令共有 5 个全局选项，artdekt 都没有：`--format <brief|table|json|jsonl|raw>`、`--fields`、`--quiet`、`--detail`、`--verbose`。

**怎么做**：

1. 最开始，在 artdekt CLI 出口加一层信封，`--json` 时输出 `{schema, command, outcome, data, next}`，`data` 里放原来的字段。
2. 接着，补 `--format`、`--fields`、`--quiet`。
3. 最后，`check` 的结果补齐 `status/static/runtime/issues/pending`，需要先定义 artdekt 的静态检查和运行时检查各查什么。

**缺点与边界**：这是对 artdekt 现有 Agent 指引（`skills/artifacts/*.md`）和测试的破坏性改动，现有用例里断言 `type` 字段的都要改（数量待统计）。可选做法是用 schema 名区分新旧两种输出，见第五节决策 1。

### P1 只在 1.111.4 存在的命令

共 16 个。按"是否属于 artdekt 产品范围"分两组（产品边界来自 `docs/UPSTREAM-AGENTS.md`：不接入官方云、不下载上游包）。

需要评估的本地能力：

| 命令             | 作用（据 help 一句话说明）           | 相关发布说明                         |
| ---------------- | ------------------------------------ | ------------------------------------ |
| `write-document` | 以调用方 Agent 的身份保存文档修订    | v1.111.3"Writes bound to the caller" |
| `scene`          | 读白板：渲染图和结构摘要             | —                                    |
| `get`            | 列出本地作品、读源文件               | —                                    |
| `icons`          | 按描述查 Lucide 图标名               | anjian 已有离线图标检索 #250，需对照 |
| `report`         | 在本机运行数据报告的数据源           | anjian #249 在对照                   |
| `storyboard`     | 分镜配音、导出、登记剪辑             | —                                    |
| `preview`        | 管理本地开发服务器预览及其评论       | —                                    |
| `modules`        | 列出项目业务模块，或设置作品所属模块 | —                                    |

按产品边界不补的：`publish`、`config`（自动发布到官方云）、`update`、`install`、`uninstall`、`dev`、`hook`、`daemon`（官方分发与手机端会话控制）。`pull` 名字相同但语义不同：1.111.4 是从官方云拉取，artdekt 是从自建 Hub 拉取，保持 artdekt 语义。

只在 artdekt 存在的 16 个命令（`version`、`skills`、`service`、`design-spec`、`verify-report`、`feedback-host`、`approval`、`question-answer`、`review`、`login`、`logout`、`link`、`unlink`、`remote`、`push`、`watch`）是 anjian 自研的自建服务和验收能力，保留。

### P1 共有命令的选项差异

全局选项见 P0-2，下表只列命令自己的选项。

| 命令      | 只在 1.111.4                                                                                                                                                                              | 只在 artdekt                         |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| `start`   | —                                                                                                                                                                                         | `--exclusive`                        |
| `check`   | `--page`                                                                                                                                                                                  | —                                    |
| `comment` | `--ask --at --choice --choice-state --claim --cursor --cut --edge --element --gap --kind --limit --line --node --point --receipt --row --section --sections --shot --status --waiting-on` | `--clip --elements --peek --session` |
| `changes` | `--all --cursor --limit --receipt --save --snapshot`                                                                                                                                      | `--from --to --versions`             |
| `pull`    | `--as --dry-run --force --project`                                                                                                                                                        | `--backup-local`                     |
| `doctor`  | `--install-dir`                                                                                                                                                                           | `--codex-bin`                        |

`comment` 差距最大。1.111.4 多出的选项指向这几类能力：按位置评论（`--at/--point/--line/--row/--node/--edge`）、认领与回执（`--claim/--receipt/--waiting-on`）、分页（`--cursor/--limit`）、在评论里提问和选项（`--ask/--choice`）。M3 需要逐个对照 help 说明确认语义，再决定补哪些。

### P2 HTTP 与页面差异

页面实际发出的请求里，接口层面的差异：

| 页面        | 只在 1.111.4                                           | 只在 artdekt                                             |
| ----------- | ------------------------------------------------------ | -------------------------------------------------------- |
| 首页        | `/api/cloud/status`                                    | `/api/browser-session`、`/api/account`、`/api/hub/trash` |
| HTML 作品页 | `/api/cloud/status`                                    | `/api/browser-session`、`/api/hub/codex-tasks`           |
| 幻灯片页    | `/api/artifacts/slides/<id>`、`/api/slides/<id>/state` | `/api/slides/<id>`                                       |

`/api/status` 字段差异：1.111.4 多 `relay.connected/relay.announced/live.relay`（也就是手机端中继的连接状态）和 `latest`（更新检查）；artdekt 多 `build.*`、`deployment`、`authenticationRequired`（自建部署信息）。两边各自服务自己的功能，不需要对齐。

`/library` 在 1.111.4 返回 404，在 artdekt 返回作品库页面。1.111.4 的作品库就在首页 `/`。不影响使用。

页面观察：首页布局相近；1.111.4 顶栏有 Preview 入口和"连接 Cloud"按钮，artdekt 有语言切换、设备与 CLI、存储设置、成员管理、回收站。HTML 作品页两边渲染一致。

**缺点与边界**：以上只是首屏请求；评论、保存、WebSocket 推送这类交互后才发生的请求没有采集。

## 三、发布说明增量逐条映射（v1.111.0 → v1.111.4）

来源：公开发布说明 `Innei/artideck` 的 v1.111.0、v1.111.1、v1.111.3、v1.111.4（没有 v1.111.2）。"artdekt 现状"一列只写已确认的事实，没核实的写"待核实"。

| 版本    | 条目                                                                         | artdekt 现状                                                      | M3 处理          |
| ------- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------- | ---------------- |
| 1.111.0 | `update` 不在开发链接机器上自更新                                            | 无此命令                                                          | 不做（产品边界） |
| 1.111.0 | macOS 上 hub 以 Ryugi.app 运行                                               | 无独立 hub 二进制                                                 | 不做             |
| 1.111.0 | 画板选案轮次先写入、再推评论，确保送达                                       | anjian 有队列逐轮隔离回归，写入顺序仍在复查（UPSTREAM.md）        | 核实 + 补用例    |
| 1.111.0 | 文档里双击改 Mermaid 标签、放大视图编辑源码                                  | 已能渲染、放大、复制源码；编辑在 #246 跟踪                        | 实现编辑         |
| 1.111.0 | 评论/标注/测量框随画布同帧移动                                               | #247 跟踪                                                         | 核实             |
| 1.111.0 | 单行标签不再裁掉下行笔画                                                     | #247 跟踪                                                         | 核实             |
| 1.111.1 | 开发链接 hub 固定位置运行，保留 macOS 权限                                   | 不适用                                                            | 不做             |
| 1.111.1 | 打不开的文档返回 503，不再返回 404；检查不再误报干净；空文档读取不清空所有块 | 待核实                                                            | 核实 + 补用例    |
| 1.111.3 | 新画板第一次提交能送达 Agent                                                 | 待核实                                                            | 核实 + 补用例    |
| 1.111.3 | 已回答的评论不再推给新会话或其他 Agent，待推送的在回答后撤回                 | 待核实                                                            | 核实 + 补用例    |
| 1.111.3 | 作品记录 Agent 真名（OMP 不再记成 Pi），Pi 与 DeepSeek Harness 有独立图标    | 待核实                                                            | 核实             |
| 1.111.3 | 文档每次编辑和评论记录各自作者                                               | 待核实                                                            | 核实             |
| 1.111.3 | 画板去掉状态点和末尾分隔线                                                   | 待核实                                                            | 核实             |
| 1.111.3 | 已读标记默认清除，读完滚动后淡出                                             | 待核实                                                            | 核实             |
| 1.111.3 | 竖版分镜（9:16）按高度适配                                                   | 待核实                                                            | 核实 + 补用例    |
| 1.111.3 | check/export/changes/评论回复都订阅调用方会话，恢复或交接的会话仍能收到评论  | 待核实                                                            | 核实 + 补用例    |
| 1.111.3 | 通知里直接内联 Agent 要执行的评论列表，宿主装不下时才退回摘要加一条运行命令  | 待核实                                                            | 核实             |
| 1.111.4 | macOS hub 直接启动 daemon，避开 Gatekeeper                                   | 不适用                                                            | 不做             |
| 1.111.4 | 旧版本不替换正在运行的新版本 hub                                             | artdekt 有"发行版 CLI 保留健康的源码 Hub"用例，规则是否相同待核实 | 核实             |

## 四、两边一致、不需要动的部分

- HTML 作品：同一份 `index.html` 两边渲染结果一致。
- 作品列表：`/api/artifacts`、`/api/hub/artifacts` 的 JSON 字段路径和类型完全一致（分别 9 个、15 个字段路径）。
- `/`、`/api/status`、`/robots.txt` 两边都返回 200，类型一致。
- 服务端口规则一致：都从一个默认端口起找空闲端口（1.111.4 从 27319 起，artdekt 从 27419 起，改名时换开以免和本机的上游服务冲突），都支持 `--port`、`--host`、`--foreground`、`--background`。

## 五、需要介入的事项

### 现在需要拍板

1. **CLI 输出契约要不要改成 `ryugi.cli/v1` 风格的信封**（P0-2）。
   - 方案 A：直接切换到信封格式。好处是和 1.111.4 的 Agent 指引一致；代价是现有 Skill 文档和依赖 `type` 字段的测试全部要改。
   - 方案 B：新增 `--format json` 输出信封，`--json` 维持旧格式一个过渡期。代价是两套输出并存，要维护两份测试。
   - 推荐 B：不破坏现有用户；等 Skill 文档全部迁移后再把 `--json` 切过去。
   - 注意：信封的 schema 名不要用 `ryugi.cli/v1`，建议 `artdekt.cli/v1`。
2. **幻灯片 HTML 格式支持到什么程度**（P0-1）。
   - 方案 A：只做"能读能显示" `index.html` 幻灯片。
   - 方案 B：再补代码分步高亮、Magic Move、KaTeX。
   - 推荐先 A：解决"上游作品被静默当成空稿"这个最伤人的问题；B 放到 M3 后半。
3. **P1 本地命令补哪些**。推荐先补 `write-document`（和 v1.111.3 的作者归属是同一件事）和 `get`；`scene`、`icons`、`report` 在已有 issue 基础上对照；`storyboard`、`preview`、`modules` 推迟。

### 后续/联调再确认

- **Agent 通道相关行为**：评论推送、会话订阅、选案送达，本轮因为你的 Artideck hub 占着 `/tmp/ryugi-501/hub.sock` 而没测到。
  - 要补测，需要在 hub 不运行的时间窗口里重跑，或者在另一个用户账号或虚拟机里跑。
  - 结果会决定第三节里 5 条"核实 + 补用例"的预期值。
- **文档、画板、白板、分镜四类作品的页面对照**：需要先按两边各自格式准备测试作品，在 M3 开工前补齐。

### 需发给其他团队的问题

无。上游是专有软件，不对外询问。

## 六、M3 进展

进度和已定决策已迁到 [工程进度](ENGINEERING-SOURCE-STATUS.md)。
