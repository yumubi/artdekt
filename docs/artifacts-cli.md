# Artdekt CLI

CLI 来自 `artifacts/` 的本地构建，未发布到 npm。以下命令从仓库根目录运行。

```bash
node skills/artifacts/app/artdekt.cjs --help
node skills/artifacts/app/artdekt.cjs start --project-dir /绝对路径/项目 --foreground --no-open --json
node skills/artifacts/app/artdekt.cjs check --project-dir /绝对路径/项目 --artifact document/design --json
node skills/artifacts/app/artdekt.cjs comment list --project-dir /绝对路径/项目 --artifact document/design --json
node skills/artifacts/app/artdekt.cjs stop --json
```

`start` 在本机服务中注册项目，`check` 检查作品，`comment` 读取和处理评论、选择与提交，`stop` 停止本机共享服务。具体参数以 `<command> --help` 为准。

作品目录：`<项目>/.artdekt/artifacts/`。服务状态：`~/.artdekt/server/`，可由 `ARTDEKT_SERVER_HOME` 修改。此目录与上游 Ryugi 的状态隔离。

在 Codex 或 Claude Code 的Artdekt启动器中用 `start --project-dir <目录> --artifact <作品>`，成功打开后将该作品的本地反馈订阅到当前会话。订阅与 Hub 状态目录分开，启动器和监听器须使用相同的 `ARTDEKT_RUNTIME_DIR`（如果配置了该变量），订阅索引按用户主目录解析相对路径。当嵌套宿主同时提供两种会话 ID 时，在启动器调用中设置 `ARTDEKT_COMMENT_HOST=codex` 或 `ARTDEKT_COMMENT_HOST=claude`，以选择实际接收会话。

## 手机样机

用 `artdekt start --mockup --json --project-dir <项目> --artifact artboard/<作品>`
启动本地评审。返回的 `mockupGuide` 包含设备尺寸、安全区和同组方案对比的引导。
使用 `artdekt skills get artifacts --reference phone-mockups.md` 可单独读取指南。

## 批注已读状态

Codex 和 Claude Code 的 `comment list` 使用当前会话的已读状态。其他客户端可传 `--session <id>`。相同作品的不同会话独立确认，远程调用同时按已授权设备隔离。无会话的调用沿用旧游标。

读取分三步：`comment list` 只给摘要，什么都不标已读；`comment list --sections all --detail` 交付全部未读线程，并给一个回执；处理完交付的每条消息后，运行 `comment ack --receipt <回执>`，这些消息才算已读。没确认就中断的话，下次还会读到；回执之后新到或修改的消息仍待阅读。`--all` 包含已读线程。

旧客户端的做法仍可用：`--peek --session <id> --json` 保存完整线程列表（不标已读），随后 `comment read --snapshot <文件>` 确认。
文档和画板中的「Agent 已读」表明有会话确认过消息的当前版本。修改消息后会清除该提示，直到新版本被确认。

## 从本地 HTML 预览发送选区

从 Codex 或 Claude Code 会话运行 `start --project-dir <项目> --artifact html/<作品>`，在打开的 HTML 页面选中文字，再点击「发送选区」。多个会话同时打开同一作品时，选择器用宿主名称和会话 ID 的后六位标识目标。需要新的上下文时重新选中文字。

Agent 收到作品名和快照路径，可以读取点击时的选区、元素位置及预览版本。预览刷新、失焦切换到别的标签页或内容版本更新后，需要重新选择。发送提示表示快照已交给宿主队列或监听器。

```bash
node skills/artifacts/app/artdekt.cjs comment list --artifact document/design --session review-1 --sections all --detail --json
node skills/artifacts/app/artdekt.cjs comment ack --artifact document/design --session review-1 --receipt < 回执 > --json
```

本项目不提供官方云登录、`publish`、云链接 `get`、自动发布配置或上游 `update` 命令。更新由用户从本项目源码构建并自行部署。

非回环地址启动时必须保留输出链接中的访问密钥。不要把这个链接贴到公开渠道。HTTPS 部署使用独立主界面和 HTML 预览 origin，见 [self-hosting.md](self-hosting.md)。

## 复用设计规范

把已经选定的排版、色彩、布局和组件规则写进 JSON。为每条规则保留固定 ID，并记录决策来源，例如验收组、代码提交或团队决定。

```json
{
  "rules": [
    {
      "id": "wrap-reference-title",
      "category": "layout",
      "title": "长标题换行",
      "requirement": "390px 视口内长标题可换行，页面无横向滚动。",
      "source": "引用卡片评审，Artdekt ArtifactReferenceCard.tsx"
    }
  ],
  "schema": 1,
  "title": "作品引用卡片"
}
```

```bash
artdekt design-spec --input design.json
artdekt design-spec --input design.json --json
artdekt verify-report --input report.json --output .artdekt/artifacts/document/review/doc.xml
```

将第一条命令生成的 XML 保存到规范文档。第二条命令给出精确的 `revision`，可用于验收报告。保留规范 JSON 和原始证据文件，避免修改过去的报告输入。更改规则时另存一份规范文件，保留规则 ID，并在新版的 `previous` 字段记录上一版摘要。

验收清单可用 `routineChecks` 汇总类型检查、测试等常规检查，每条机器结果可用 `observation` 写一句实际观察。查看报告时可展开命令、采集时间、摘要和原始输出。证据缺失或摘要变更后，报告隐藏旧结论并提示复核。跨环境报告可给每条机器结果增加 `context: { build, environment }`，相同环境和构建只列一次。未提供 `context` 时使用报告顶层的环境和构建。

报告可用 `decisions` 数组列出待确认的决定。每项填写 `title`、`ask`、`reason` 和 `impact`。报告中打开 `compactReviews: true` 可用每张画板的一条状态汇总替换逐组引用。读者可从汇总跳到原画板。公开文档快照按原有分享权限显示引用。

在验收报告输入中增加 `designSpec`，字段包括相对于报告 JSON 的 `file`、规范的 `revision`，以及规范文档的稳定地址 `target`。在每条检查或人工验收项增加 `rules` 数组，填写相应规则 ID。报告会标明未覆盖的规则。人工验收项通过画板链接展示当前状态。

### 核验报告的裁决

只有人明确要求时才记裁决。人工验收条目的 id 由「画板 + 核验组」算出，未验证条目的 id 取输入里 `gaps[].id`，没写就按标题生成。

```bash
artdekt comment list --artifact document/review --kind verify
artdekt comment pass --artifact document/review --claim review-3fa9c1d2
artdekt comment reject --artifact document/review --claim review-3fa9c1d2 --text "收据邮件没有总价"
artdekt comment waive --artifact document/review --gap gap-1a2b3c4d --text "本周没有 Windows 设备"
```

`pass`、`reject` 把结论写在条目指向的画板核验组上；`waive` 在未验证条目上留一条带「已豁免」标记的评论，删掉这条评论就是取消豁免。旧报告打开时，编辑器会给每个未验证条目补上 id，用 `--kind verify` 查到后同样可以豁免。

## 文档里的问题

人在页面上逐题保存草稿，点「提交全部回答」整页提交；在有任一题被处理之前可以撤回。每个正在看这份文档的会话都会收到通知。

```bash
artdekt comment list --artifact document/plan --section asks --detail
artdekt comment note --artifact document/plan --ask cadence --text "已改为每月发布"
artdekt comment answer --artifact document/plan --ask cadence --choice monthly
artdekt comment answer --artifact document/plan --ask notes --text "先在测试环境跑一周"
artdekt comment submit --artifact document/plan [--withdraw]
```

`answer`、`submit` 是在人于终端说出答案、并要求提交时代为记录。批准题（`approve`）只能在页面上决定。同一道题第二次 `note` 报 `E_ASK_SETTLED`，并给出已有的说明。

## 确认设计批准

在文档中用 `<ask approve="ship">` 标记批准题，`approve` 的值对应允许实施的选项 ID。其他选项会记录为需要修改。请明确选择并提交，Artdekt会记录该决定对应的文档修订和批准人。

```xml
<ask key="implementation" prompt="是否批准实施这版设计？"
     options='[{"id":"ship","label":"批准实施"},{"id":"revise","label":"需要修改"}]'
     approve="ship" />
```

```bash
artdekt approval --artifact "document/$DOCUMENT_ID" --json
artdekt approval --artifact "document/$DOCUMENT_ID" --require implementation --json
```

将浏览器文档地址的最后一段设为 `DOCUMENT_ID`。第一条命令显示当前修订和决定历史。实施前用第二条命令核对指定题目，只有当前修订获批才会返回退出码 0。自托管项目可将返回的修订同 `remote pull` 返回的修订核对。文档或随附资源变更后，需要对新修订重新作出决定。附件发生变化时，先在浏览器重新打开文档，确认加载的是新版附件。

## 查看人工改动与评审

```bash
node skills/artifacts/app/artdekt.cjs changes --project-dir /绝对路径/项目 --artifact document/design --versions --json
node skills/artifacts/app/artdekt.cjs changes --project-dir /绝对路径/项目 --artifact document/design --from "$START_VERSION" --to "$END_VERSION" --json
node skills/artifacts/app/artdekt.cjs review --project-dir /绝对路径/项目 --artifact artboard/design --json
```

从 `--versions` 的结果复制同一文档的版本标识。省略 `--to` 会查询到服务端记录的最新版本。结果包含 Loro 编辑者标识、已记录的时间、文档块和操作 ID。来源未知的记录另行计数，只有保留了历史的区间可查询。

`review` 适用于文档和画板。它返回已保存的评论及其位置，还可查看画板的选择和验收状态。两条命令均保留作品和评论的未读状态，可通过本地服务或已绑定的自托管项目运行。

验收报告保存规范文件及检查输出的摘要。`approval --require` 核对当前文档与附件的修订。作品引用打开链接目标，目标作品的最新验收通过 `review --artifact artboard/<id>` 检查。部署前可分别核对设计批准与画板验收。

## 开发服务器预览

给本机正在跑的开发服务器开一个可评论的预览：人在页面上点元素留评论，Agent 在终端读、回复、处理。预览只在本机打开，存放在 `.artdekt/preview/<id>/`，不算作品，不进作品库。

```bash
artdekt preview open --url http://localhost:5173
artdekt preview list
artdekt preview comments
artdekt preview reply --thread 5OuAj33hvk --text "已改成主色按钮"
artdekt preview resolve --thread 5OuAj33hvk
artdekt preview ack --receipt 27b3fab9-900c-438d-8a1f-a1fd4f0f757d
```

`--id` 区分多个预览（默认 `dev`）。`preview comments` 交付未读评论并给出回执，用完后 `preview ack`。同一批评论也可以用 `comment list/read/ack/reply/resolve --artifact preview/<id>` 读写。开发服务器停掉时，页面显示「等待本机服务启动」，每 2 秒自动重连，也可以当场改绑地址。

## 小命令：icons、modules、scene、check --page

```bash
artdekt icons delete trash
artdekt modules
artdekt modules --artifact document/plan --set billing,sharing
artdekt scene --artifact whiteboard/flow --page main
artdekt check --artifact whiteboard/flow --page detail
```

- `icons`：离线按英文描述找 `<artdekt-icon>` 能画的 Lucide 图标名，每个词都命中的排在前面；`also` 后面的旧名字同样画得出来。
- `modules`：项目的业务模块词表放在 `.artdekt/modules.json`，`--help` 里有写法；作品最多打 3 个标签，写进本机的 `.artdekt/config.json`。项目有词表而作品没打标签时，`check` 输出一行 `hint:`，不影响退出码。
- `scene`：读白板的页、框、元素和箭头，每行写明是谁画的（`agent`、`human`、`unknown`），人改过 Agent 画的元素时写 `edited by human`。作者记录在 `.state/whiteboard/<id>/authors.json`，服务启动前就有的元素记为 `unknown`。`Render` 这一行暂时固定为 `none`。
- `check --page`：只检查白板的某一页；不带 `--page` 时检查页清单和每一页能否读取。
