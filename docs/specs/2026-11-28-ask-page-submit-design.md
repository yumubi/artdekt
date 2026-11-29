# 文档问答整页提交与核验报告裁决：设计（项目 A 第 6 项，2026-11-28 已批准）

这份设计补完项目 A 搁置的第 6 项，并把核验报告文档上的裁决并进来（你 2026-11-28 的选择：「1 选 A，2 并入 1」）。做完以后：

- 人在文档页上答完问题，点一次「提交全部回答」，任何 Agent（包括 Claude Code）都能在终端用 `comment list --section asks` 读到这些回答，处理完用 `comment note` 记下说明。
- 人在终端里说出答案时，Agent 可以用 `comment answer` 代录、用 `comment submit` 代为整页提交。
- 核验报告文档上，Agent 可以按你的要求记下「通过、驳回、豁免」。

整体分三块：A. 整页提交的存储和页面；B. 终端里的代答、提交和处理命令；C. 核验报告的裁决。父设计是 `docs/specs/2026-11-28-review-protocol-design.md` 的 A.5、A.6，本文取代其中「答案和网页作答走同一条路」的前提。

## 1. 问题

### 1.1 现在的提问是怎么提交的

是指：文档里的 `<ask>` 块是 Agent 给人提的问题。人在页面上选一个选项或写一段文字，草稿存在本机反馈存储的 `questionDrafts` 里。提交时页面要求人**逐题**选一个接收方：

- 本机接收方：正在运行的 Codex、Pi、Antigravity、DeepSeek Harness 会话。它们的监听器在 `.state/<host>-comment-watch/questions/` 下写心跳文件，提交后记一条 `localQuestions`，由 `local-question-dispatch.cjs` 推一条消息过去，消息里带 `question-answer --submission <id>` 读取命令。
- 远程设备连接：自建 Hub 上登记的设备。提交后记一条 `tasks`（反馈任务），由那台设备上的 Agent 领取、回复。

代码位置：`artifacts/src/server/feedback/questions.ts`、`server/feedback/api.ts` 的 questions 路由、`server/feedback/local-question-recipients.ts`、`viewer/document/DocumentQuestionCard.tsx`、`cli/question-answer.ts`、`skills/artifacts/app/local-question-dispatch.cjs`。

### 1.2 这样做的问题

- **Claude Code 收不到**：接收方列表里没有 Claude Code，人在 Claude Code 的会话里答完问题，提交按钮没有可选的接收方，答案送不出去。
- **终端不能代答**：人在终端里说「选每月发布」，Agent 没有命令能把它记到页面上。
- **和 1.111.4 不一致**：1.111.4 是整页一次提交，提交后的回答出现在 `comment list --section asks` 里，每道题附一条 `Settle` 命令，Agent 处理完用 `comment note` 写说明（黑盒记录见 `.git/artdekt-blackbox/2026-11-28/log.md` 的 answer、submit、note 几段）。

### 1.3 目标、非目标、反目标

- 目标：整页提交；所有 Agent 都通过 `comment list` 拉取已提交的回答；终端可以代录、代提交、写处理说明；页面上能看到谁代录、谁处理、写了什么。
- 目标：核验报告文档上的「人工验收」条目可以记通过或驳回，「未验证」条目可以记豁免。
- 非目标：设计决定类问题（`<ask approve="…">`，也就是 `approval` 命令读取的那种需要人拍板的问题）仍然只能由人在页面上决定，Agent 不能代答、不能代提交。
- 非目标：不改 `<ask>` 的文档格式，不改远程设备领取任务的协议。
- 反目标：不新做页面，只把逐题的提交按钮换成一条整页的提交栏，并在答案下面加一行短标签。

## 2. 怎么做

### 2.1 一道题的状态

一道普通问题从无到处理完，经过下面几个状态：

```mermaid
stateDiagram-v2
  [*] --> 未作答
  未作答 --> 草稿: 人在页面上作答 / comment answer
  草稿 --> 未作答: 清空 / comment answer --clear
  草稿 --> 已提交: 页面「提交全部回答」/ comment submit
  已提交 --> 草稿: 撤回 / comment submit --withdraw（整页还没有任何一题处理过）
  已提交 --> 已处理: comment note
  已处理 --> 草稿: 人改了答案，开始下一轮
```

- **草稿**：人或 Agent 都可以改。记下最后一次是谁写的。
- **已提交**：这道题锁定，页面上不能再改，直到撤回或被处理。
- **已处理**：Agent 写了说明。人还想改，就重新作答，进入下一轮草稿，下次再整页提交。

### 2.2 正常路径：人在页面上答完

```mermaid
sequenceDiagram
  participant 人 as 人（文档页）
  participant 服务 as artdekt 服务
  participant 监听 as 会话监听器
  participant Agent
  人->>服务: 逐题作答（存草稿）
  人->>服务: 点「提交全部回答」
  服务->>服务: 写一条整页提交记录 askSubmissions
  服务-->>监听: 有新的已提交回答
  监听-->>Agent: 通知：document/plan 有 2 条回答待处理，附读取命令
  Agent->>服务: comment list --section asks --detail
  Agent->>Agent: 按回答改文档
  Agent->>服务: comment note --ask cadence --text 已改为每月发布
  服务-->>人: 答案下方显示「↳ Claude Code：已改为每月发布」
```

步骤：

1. 最开始，人逐题作答，草稿照旧存在 `questionDrafts`，新增一个 `by` 字段记下是谁写的。
2. 接着，人点页面底部的「提交全部回答（2）」。服务把所有有草稿的普通问题收进一条整页提交记录，每道题锁定。没有草稿的题不进这次提交。
3. 然后，各会话的监听器发现这条记录：Claude Code 和 Codex 的 comment-watch 钩子、`feedback-host`、本机接收方推送都发一条整页通知，内容是「哪个文档、几条回答」和读取命令。
4. Agent 用 `comment list --section asks --detail` 读到每道题的问题、答案和一条 `Settle` 命令，改完文档后逐题 `comment note`。
5. 如果提交时文档已经改过、问题本身被改了：提交照常成功；读取时这道题标成「问题已改动」，并同时给出提交时的问题原文（沿用现在的 `previousDefinition` 机制）。

### 2.3 代答路径：人在终端里说出答案

1. 人在终端说「cadence 选每月发布，notes 写先在测试环境跑一周，然后提交」。
2. Agent 跑 `comment answer --ask cadence --choice monthly` 和 `comment answer --ask notes --text 先在测试环境跑一周`，草稿的 `by` 记成这个 Agent。页面上答案下方显示「↳ Claude Code 代录」。
3. Agent 跑 `comment submit`，效果和人在页面上点提交一样，提交记录的 `submittedBy` 记成这个 Agent。
4. 之后的读取和处理同 2.2 的第 4 步。

skill 文档写明：只有人明确说了答案时 Agent 才能代录，只有人说了「提交」才能代提交。这和 1.111.4 的规则一致。

### 2.4 本机接收方、远程设备和旧记录

整页提交是唯一的提交方式，页面上不再逐题选接收方。整页提交记录是唯一的事实来源，所有 Agent 都从 `comment list --section asks` 读。

- **本机接收方**（Codex、Pi、Antigravity、DeepSeek Harness）：照旧收推送，但每次整页提交只推一条消息，消息里的读取命令换成 `comment list --section asks --detail`。推送对象不变：只推给在这份文档的心跳目录里有心跳的会话，也就是正在看这份文档的会话（我的处理）。
- **远程设备**：页面上不再为问题建远程任务，远程设备上的 Agent 和本机一样用 `comment list` 拉取（你的选择，见第 5 节）。已有的远程问题任务只读保留。
- **旧的逐题记录**：已有的 `localQuestions` 和问题任务（`tasks` 里带 `questionId` 的）不再锁题（我的处理）。也就是说，用旧方式提交过的题可以重新作答、整页提交。
  - 页面显示的优先顺序：进行中的整页提交 → 草稿 → 旧记录。
  - 旧记录照常能用 `question-answer` 读取，但不会出现在 asks 一节里。
  - 代码位置：现在 `questions.ts` 的 `writableQuestion` 遇到没取消的旧记录就报 `question_already_submitted`，这一判断改成只看整页提交。

### 2.4.1 多个会话同时在线

一次整页提交会通知所有订阅了这份文档的会话，没有认领机制，和现在的评论一样（我的处理）。

- 第一个写 `note` 的会话把这道题标成已处理。
- 第二个会话再写 `note` 时报错 `E_ASK_SETTLED`，并在报错里给出已有的说明和写的人，让它知道别人已经处理过了。
- 代价：两个会话可能都动手改文档。这和两个会话同时处理同一条评论的风险相同，靠 `--base` 合并和人工发现。

### 2.5 存储

新增一种记录 `askSubmissions`，和 `questionDrafts`、`localQuestions` 放在同一个反馈存储文件里（也就是本机 `<ARTDEKT_SERVER_HOME>` 下这个项目的 feedback 文件）。

「示例」一条整页提交记录：

```json
{
  "answers": [
    {
      "definition": {
        "id": "cadence",
        "prompt": "多久发布一次？",
        "options": [
          { "id": "weekly", "label": "每周" },
          { "id": "monthly", "label": "每月" }
        ]
      },
      "answer": "monthly",
      "answeredBy": { "kind": "agent", "name": "Claude Code" },
      "note": {
        "text": "已改为每月发布",
        "by": { "kind": "agent", "name": "Claude Code" },
        "at": 1764317000000
      }
    },
    {
      "definition": { "id": "notes", "prompt": "上线前还有什么要求？" },
      "answer": "先在测试环境跑一周",
      "answeredBy": { "kind": "human" }
    }
  ],
  "artifact": "document/plan",
  "artifactAddress": "local:7f3e…",
  "id": "6f1c2a9e-3b7d-4c55-9e21-8a0f4d6b7c13",
  "revision": "sha256:4b1d…",
  "state": "submitted",
  "submittedAt": 1764316800000,
  "submittedBy": { "kind": "agent", "name": "Claude Code", "session": "claude:3e2d9d34" }
}
```

- `state` 只有 `submitted` 和 `withdrawn` 两种。一道题「已处理」看它有没有 `note`。
- `submittedBy`、`answeredBy` 里的 Agent 名称取自评论用的 `detectAgent`，会话取自 `clientCommentSession`。识别不出 Agent 时，名称记成 `Agent`（我的处理）。
- 监听器怎么发现新的整页提交：反馈存储在 Hub 目录下，监听器读不到。所以服务在写整页提交记录时，同时在项目的 `.state/document/<id>/review/asks.json` 里写下最新的提交 id 和时间。监听器读这个文件，和现在读画板的 `rounds.json` 一样（我的处理）。
- 撤回时整条记录改成 `withdrawn`，答案回到草稿。只要有一道题写了 `note`，这条记录就不能再撤回。

### 2.6 终端命令

| 命令                                                                                                  | 作用                                                                      | 输出类型                            |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ----------------------------------- |
| `comment answer --artifact document/<id> --ask <id> (--choice <选项 id> \| --text <答案> \| --clear)` | 写或清空一道题的草稿                                                      | `ask-answered`                      |
| `comment submit --artifact document/<id> [--withdraw]`                                                | 整页提交，或撤回最近一次提交                                              | `asks-submitted` / `asks-withdrawn` |
| `comment note --artifact document/<id> --ask <id> --text <说明>`                                      | 把一道已提交的题标成已处理                                                | `ask-settled`                       |
| `comment list --artifact document/<id> --section asks [--detail]`                                     | 预览：各状态的题数；`--detail` 列出已提交未处理的题和它们的 `Settle` 命令 | `comments`（沿用）                  |

规则：

- `--choice` 只用于有选项的题，值必须是选项 id；`--text` 只用于没有选项的题。
- 对设计决定类问题执行 `answer` 或 `note`，报错「这道题需要人在页面上决定」。
- 对已提交的题执行 `answer`，报错「已提交，等处理或撤回」。
- 页面上没有任何草稿时执行 `submit`，报错，退出码 1。
- 对没有提交过的题执行 `note`，报错；对已处理的题再执行 `note`，报错 `E_ASK_SETTLED`，见 2.4.1。
- 现有代码里，`comment submit` 只认画板的 `--round`，`comment pass/reject` 对非画板报错，`--section asks` 被接受但什么都不做。这次改成按作品类型分开处理：画板的参数和行为保持不变，文档走本节的规则。
- asks 一节不用回执：`note` 本身就是「我用过了」的记录。和 threads 的 `ack` 注意区分，`note` 会改变题目状态，`ack` 不会。
- 写操作沿用项目 A 里评论写入的同一套保护：服务没起时报错，并给出启动命令。

「示例」`comment list --section asks --detail` 的文字输出：

```
Comment list: document/plan · 2 to apply
Asks · 2 to apply
  cadence · submitted → monthly（每月） · by Claude Code
  notes · submitted · "先在测试环境跑一周"
Settle (cadence): Apply this submitted human answer, then replace the note argument with what changed. Never invent an answer. · <launcher> comment note --artifact document/plan --project-dir <dir> --ask cadence --text '<what changed>'
Settle (notes): …
```

### 2.7 页面

- 每张问题卡片上原来的「提交给 <接收方>」按钮去掉，只保留作答和清空。
- 文档末尾加一条整页提交栏（问题块嵌在正文各处，没有集中的问题区），只在文档里有普通问题时出现：「提交全部回答（N）」。已提交时显示「已提交 · 等待处理」和「撤回」。
- 答案下方加一行短标签，最多两行：「↳ Claude Code 代录」；「↳ Claude Code：已改为每月发布」。
- 文案走现有的 i18n，中英文各一份。

### 2.8 核验报告的裁决（C 部分）

是指：`verify-report` 生成的核验报告文档里有两类条目需要人给结论：

- 「人工验收」：每条指向画板上的一个核验组。
- 「未验证」：列出没有验证的内容和原因。

现在这两类条目都没有稳定的块 id，Agent 没办法指着某一条记结论。

步骤：

1. **人工验收条目不靠块 id，从引用块反推**（我的处理）。报告在紧凑模式下，几条人工验收共用一个 `<ref type="artboard" groups="g1,g2">` 块，没法各放一个 id；所以不给它们加块 id。
   - 条目 id 定为 `review-` 加「画板 id + 核验组 id」SHA-256 的前 8 位，例如 `review-3fa9c1d2`（示例）。
   - 命令执行时，扫描报告里所有指向画板的引用块，展开成「画板、核验组」对，按同样的算法算出 id 去匹配。
   - 两条人工验收指向同一个核验组时，它们本来就是同一个结论，id 相同是对的。
   - 这样新旧报告都能用，报告的排版和文档格式都不用改。
2. **未验证条目加块 id**。`verify-report` 给每条「未验证」段落加 `id`：取输入 JSON 里这一行新增的可选字段 `id`；没写就用 `gap-` 加标题 SHA-256 的前 8 位。标题重复时，后出现的加 `-2`、`-3`。输入格式说明同步补上这个字段。旧报告的未验证段落没有 id，对它们执行 `waive` 会提示「请重新生成核验报告」。
3. **通过和驳回**：`comment pass --artifact document/<报告> (--claim <id> | --all) [--text]` 和 `comment reject --claim <id> --text <原因>`，找到条目指向的画板核验组，用第 7 项已有的画板裁决记下结论。
   - 结论只存在画板上，不在文档里再存一份，免得出现两个来源。
   - 文档里的引用块本来就会显示这个组的状态。
   - `--all` 只作用于这份报告引用到的核验组。
4. **豁免**：`comment waive --artifact document/<报告> --gap <id> [--text <原因>]`。「未验证」条目没有对应的画板，结论记成文档上挂在这个块的一条 Agent 评论。
   - 评论的锚点新增一个字段 `verdict: "waived"`，和画板评论锚点上已有的 `verdict` 同名（我的处理）。靠这个字段区分，不靠文字前缀，人手写的评论不会被误认。
   - 页面上这条评论卡片的引文位置显示「已豁免 · Claude Code 记录」。
   - 这条评论是 Agent 写的，在 threads 一节里算「等人回复」，不会在评论通知里提醒 Agent 自己。
   - 人把它标成已解决，表示认可豁免，状态仍是已豁免；删掉这条评论，才是取消豁免。这样「已解决」和普通评论的含义一致。
5. **查看**：`comment list --artifact document/<报告> --kind verify`，不需要再带 `--section`。列出每条人工验收的 id、标题和画板状态（待验收、通过、驳回、找不到核验组），以及每条未验证项的 id、标题和状态（未处理、已豁免）。现在 `--kind` 只在画板的 `--section groups` 下生效，这里对核验报告文档单独放开。

只有人明确要求时，Agent 才能记裁决。skill 文档写明这一点，和 1.111.4 一致。`check` 和 `approval` 不读这些裁决。

## 3. 缺点与边界

- **换掉了逐题的接收方选择**：用 Codex、Pi 的人以前可以一道题发给一个会话，现在是整页一次。好处是所有 Agent 走同一条路；代价是不能再一题发给 A 会话、另一题发给 B 会话。
- **旧记录只读**：已有的 `localQuestions` 逐题记录和远程任务照常能用 `question-answer` 读，但不会出现在 asks 一节里，也不再锁题。
- **核验条目 id 是算出来的**：人工验收的 id 由画板和核验组算出，画板或核验组改了 id，条目 id 也会变；Agent 要先跑 `--kind verify` 拿到当前的 id。
- **撤回的限制**：整页里只要有一题处理过，就不能整页撤回；人要改，只能等处理完重新作答。
- **代录靠 Agent 自觉**：服务端分不清这条答案是不是人真的说过。它只能记下是哪个 Agent 写的，并在页面上标出来，让人看得见。
- **核验裁决依赖画板**：「人工验收」的通过和驳回存在画板上。画板被删或核验组被改名后，报告里这条会显示「找不到核验组」。
- 注意和第 7 项的 `comment pass/reject --group` 区分：那是直接对画板执行；这里是从报告文档出发，按条目 id 找到画板。最后写的是同一处。

## 4. 留给实现者的

- 整页提交栏在页面上的具体位置和样式，沿用文档页现有的组件和间距。
- 监听器的通知文案：比照第 5 项给评论做的通知。
- 旧逐题记录在页面上怎么显示：维持现状即可。
- 远程设备上的 Agent 读 asks 一节时，请求经 `server/remote-api.ts` 转发到 Hub 上的同一条 Agent 路由。实现时先确认这条转发能读到 Hub 目录下的反馈存储；读不到的话，这一轮只支持本机，并在 skill 文档里写明（假设：能读到）。

## 5. 已拍板的决定

1. **远程设备还要不要收到问题任务**（本机接收方一律改为整页通知，见 2.4）：
   - **方案 1（推荐）**：不再为问题建远程任务，远程设备上的 Agent 和本机一样用 `comment list --section asks` 拉取。理由：只有一份状态，「已处理」只看 `note`，撤回和锁定都只判断整页提交这一条记录。代价：远程设备不再被推送，要靠它那边的监听器或人提醒去拉取；已有的远程问题任务只读保留。
   - 选定：方案 1（你 2026-11-28 的选择）。
   - **方案 2**：提交栏里保留可选的「同时发给 <远程设备>」，每道题照旧建一个远程任务。这样要另外定三条规则：远程回复算不算已处理（建议算，并同时写进 `note`）；整页撤回时一并取消任务；任务已在运行、取消不了时，整页撤回失败。代价：两份状态要保持一致，测试和出错路径大约多一倍。

## 6. 用到的材料

- 父设计：`docs/specs/2026-11-28-review-protocol-design.md`（A.5、A.6）。
- 讨论文档：`document/restore-1114-commands`（Ryugi 托管，`.artideck/` 不提交）。
- 1.111.4 黑盒记录：`.git/artdekt-blackbox/2026-11-28/log.md`（本地，不提交）。
- 项目 A 台账：`.ryugi/sdd/2026-11-28-review-protocol-design/progress.md`（Task 6、Task 7 的裁定）。
