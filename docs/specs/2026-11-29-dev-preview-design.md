# 开发服务器预览：设计（项目 E，2026-11-29 已批准）

这份设计还原 1.111.4 的 `preview` 命令：给正在开发的本地页面（例如 `localhost:5173`）开一个可评论的预览，人在页面上点元素留评论，Agent 在终端读评论、回复、处理。做完以后，你在 Claude Code 里让 Agent 改页面时，不用截图描述，直接在预览上点出要改的地方。

整体分四块：A. 代理与注入；B. 预览页面；C. 评论的存储和终端命令；D. 通知与监听。对照依据是 2026-11-29 在 Mac 上用临时 HOME 跑 1.111.4 的实测（命令输出、存储文件和截图存在 `.git/artdekt-blackbox/2026-11-29/`，本地保留，不提交），文中标「对照所见」。

## 1. 问题

是指：Agent 改完一个正在开发的页面，人要指出「这个按钮样式不对」「设置页的保存按钮换成图标」时，现在只能截图、描述位置，Agent 再去源码里找。artdekt 的画板能点元素评论（html 作品只能把选中的元素发给 Agent），但它们展示的是 Agent 写的静态文件，不是你本地正在跑的开发服务器。

1.111.4 的做法（对照所见）：

- `preview open --url http://localhost:5199` 另开一个代理端口（实测是 50355），把开发服务器的页面转发过来，并在每个 HTML 页面的 `<head>` 里注入一个桥接脚本。预览页面用 iframe 装这个代理地址，所以开发页面和预览外壳不同源。
- 人切到「评论」模式，点页面里的元素写评论。评论存成一种独立的作品类型 `preview/<id>`（默认 id 是 `dev`）。
- Agent 用 `preview comments` 读，带回执；`reply`、`resolve`、`ack` 处理。

### 目标、非目标、反目标

- 目标：`preview open/list/comments/reply/resolve/ack` 六个子命令，参数和输出照 1.111.4，品牌换成 artdekt，输出用 `artdekt.cli/v1` 信封。
- 目标：预览页面包括工具栏、浏览和评论两种模式、评论列表面板、开发服务器离线页，样式沿用 artdekt 现有的查看器。
- 目标：开发服务器的热更新（Vite、webpack 的 WebSocket）透过代理照常工作，改代码后预览自动刷新。
- 非目标：不代理非本机地址；不做云端分享和公开链接。
- 反目标：不改开发服务器的代码和配置，也不要求装插件。

## 2. 怎么做

### 2.1 代理与注入（A）

```mermaid
sequenceDiagram
  participant 人 as 人（浏览器）
  participant 外壳 as 预览外壳 :27419/preview/dev
  participant 代理 as 预览代理 :随机端口
  participant 开发 as 开发服务器 :5199
  人->>外壳: 打开预览链接
  外壳->>代理: iframe 加载 /
  代理->>开发: 转发请求
  开发-->>代理: HTML
  代理-->>外壳: HTML（<head> 里插入桥接脚本）
  人->>外壳: 评论模式下点「立即支付」
  外壳->>代理: postMessage 询问坐标下的元素
  代理-->>外壳: 选择器、标签、文字、位置
  人->>外壳: 写评论并提交
  外壳->>外壳: 存进 preview/dev 的 comments.json
```

步骤：

1. 最开始，`preview open --url <地址> [--id dev]` 只接受本机回环地址（`localhost`、`127.0.0.1`、`[::1]`）的 http 链接，其他地址报错「--url must be a local loopback http URL」（对照所见）。命令写下 `preview/<id>/preview.json`，向服务登记这个预览，并打印 `READY`、目标地址、`Upstream: online|offline` 和打开链接。
2. 接着，服务给每个预览开一个只监听 `127.0.0.1` 的代理端口，端口号记在 `.state/preview/<id>/proxy-port`（对照所见）。代理原样转发请求和 WebSocket，只在 `Content-Type: text/html` 的响应里，在 `<head>` 开头插入桥接脚本（对照所见）。HTML 被压缩的，先解压再插入。
3. 桥接脚本以画板已有的检查器（`artifacts/src/inspector/runtime.ts`）为蓝本选中元素，去掉其中改样式、删元素这类编辑能力，通过 `postMessage` 和外壳通信，告诉外壳当前路由和被点元素的信息。
4. 如果开发服务器连不上，代理返回一页离线提示，外壳显示离线面板（见 2.2）。

### 2.2 预览页面（B）

照 1.111.4 的布局（对照所见，截图 `p8-list.png`、`p7-upstream-down.png`）：

- **顶部工具栏**：返回作品库、后退、前进、刷新、连接状态圆点（绿色在线、灰色离线）、地址栏（显示并可编辑当前路由，例如 `localhost:5199/settings`）、视口尺寸（铺满、手机、平板，所选写进 `preview.json` 的 `viewport`）、「浏览 / 评论」切换（快捷键 ⌘⇧E，评论模式下 Esc 退出）、评论列表按钮（带未处理数）。
- **评论模式**：鼠标悬停时高亮元素，点击后弹出评论框；提交后在元素位置显示编号标记。
- **评论列表面板**：右侧抽屉，分「当前路由（N）」「全部（N）」两栏；每条显示路由、选择器、消息、回复，带「定位元素」（切到该路由并滚到元素上）。人可以编辑、删除自己的消息，可以重新打开已处理的评论。
- **离线面板**：「等待本机服务启动」，写明连不上的地址和原因（例如 `ECONNREFUSED`），说明已有的 N 条评论会保留；提供改绑地址的输入框和「改绑并重连」，每 2 秒自动重连，另有「立即重试」（对照所见）。
- 页面文案走现有 i18n，中英文各一份。

### 2.3 评论存储和终端命令（C）

预览不是一种完整的作品类型（我的处理）。目录是 `.artdekt/preview/<id>/`，放在作品目录 `.artdekt/artifacts/` 之外，和 1.111.4 的 `.ryugi/preview/dev/` 位置一致（对照所见）。

- 不加进 `ARTIFACT_TYPES`，所以不参与远端同步、分享、回收站、作品引用、缩略图和 `get` 列表。1.111.4 开了两个预览后 `get` 仍输出 `No records.`（对照所见）。
- 作品库这一轮不列预览，入口是 `preview open` 打印的链接和 `preview list`。
- 代价：以后要在作品库里显示预览、或分享预览，需要另做。

「示例」`preview.json`：

```json
{ "url": "http://localhost:5199", "version": 1, "viewport": "full" }
```

「示例」`comments.json` 里的一条评论（字段照对照所见）：

```json
{
  "anchor": {
    "route": "/",
    "viewport": { "w": 388, "h": 532 },
    "kind": "element",
    "rect": { "x": 8, "y": 88, "w": 69, "h": 25 },
    "selector": "#pay",
    "tag": "button",
    "text": "立即支付"
  },
  "id": "5OuAj33hvk",
  "messages": [
    {
      "id": "hSXAOkilqj",
      "author": "human",
      "text": "默认样式太丑了",
      "at": "2026-11-29T08:07:55.263Z"
    }
  ],
  "status": "open",
  "statusAt": "2026-11-29T08:07:55.263Z",
  "statusBy": "human"
}
```

- `anchor` 是指评论落在哪：`route` 是页面路径（含查询串），`selector` 是能找回元素的 CSS 选择器（优先 id，其次稳定的 class 和层级），`tag`、`text` 帮人和 Agent 认出是哪个元素，`rect`、`viewport` 记下点击时元素的位置和视口大小，元素找不到时按位置在页面上标出来。
- 评论读写和回执沿用项目 A 做好的评论引擎（预览、交付、凭回执确认）。现在的回执存储只认 document、artboard、whiteboard 三种，这次给它加上 `preview`（我的处理）。1.111.4 评论里的 `statusName` 字段不还原。

终端命令（照 1.111.4）：

| 命令                                        | 作用                               | 对照所见的输出                                                                                                            |
| ------------------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `preview open --url <地址> [--id dev]`      | 开预览或改绑地址                   | `Preview open: READY · preview/dev`、`Upstream: online`、`Open: <链接>`；离线时多一行「start your dev server and reload」 |
| `preview list`                              | 列出预览                           | `dev · http://localhost:5199/`                                                                                            |
| `preview comments [--id dev] [--all]`       | 交付未读评论和回执；`--all` 列全部 | `5OuAj33hvk [open] · / · #pay "立即支付" · 388x532`，下面一行一条消息，附 `Receipt:`                                      |
| `preview reply --thread <id> --text <文字>` | 回复                               | `Replied to preview/dev thread 5OuAj33hvk`                                                                                |
| `preview resolve --thread <id>`             | 标成已处理                         | `Resolved preview/dev thread 5OuAj33hvk`                                                                                  |
| `preview ack --receipt <id>`                | 确认这批评论用过了                 | 无效回执报「Review token expired; restart the read.」                                                                     |

- `--agent <名称>` 指定回复者名称，只加给 `preview` 的子命令；不给时按当前会话识别（Claude Code、Codex 等），和 `comment` 命令一样（我的处理）。
- 1.111.4 的 `comment` 命令不接受 `preview/<id>`（对照所见）。artdekt 这里也让 `comment list/read/ack/reply/resolve --artifact preview/<id>` 能用（我的处理），因为同一套评论引擎，Agent 少记一套命令。`preview comments` 等仍然保留，输出照 1.111.4。
- `preview comments --detail` 在 1.111.4 报 `E_OPTION_UNSUPPORTED`（对照所见）。artdekt 的 `preview comments` 本身就交付完整评论，同样不接受 `--detail`。

### 2.3.1 网址和访问范围

- 预览页面的网址照 1.111.4 用 `/preview/<id>`（对照所见）。artdekt 里 `/preview/<类型>/<id>` 已经是「只读预览」的网址；两者按路径段数区分：一段是开发预览，两段是只读预览（我的处理）。代价：要改查看器的路由解析和浏览器鉴权白名单，有回归风险，两种网址都补用例。
- 预览只在本机打开：代理端口只监听 `127.0.0.1`。从别的设备、以成员身份或经远端地址访问 `/preview/<id>` 时返回 404，作品库里不显示；评论面板底部像 1.111.4 那样标 `local only`（我的处理）。代价：不能在手机上看开发预览。

### 2.4 通知与监听（D）

- 人在预览上留评论后，Claude Code 和 Codex 的评论监听器发通知。监听器现在按固定的作品类型列表扫描 `.artdekt/artifacts/` 下的目录，这次另外扫描 `.artdekt/preview/`；通知里的读取命令是 `preview comments --id <id>`，确认命令是 `preview ack --receipt <回执>`（我的处理）。
- `preview open` 和读评论的命令会让当前会话订阅这个预览，沿用项目 A 的订阅机制。

## 3. 缺点与边界

- **选择器会失效**：开发中的页面结构经常变，`#pay` 这样的 id 稳定，`.list > li:nth-child(3)` 这样的层级选择器改一次结构就对不上了。找不到元素时，评论按记下的位置和视口标在页面上，并在卡片上写「元素已找不到」。
- **只认本机**：代理只转发到本机地址，开发服务器跑在别的机器或容器里、只暴露非回环地址时用不了。
- **注入可能被页面拒绝**：页面设置了严格的内容安全策略（CSP）时，注入的脚本可能被拦。代理会去掉响应里限制脚本来源的 CSP 头，这只影响预览，不影响你直接访问开发服务器。
- **单页应用的路由**：路由变化靠桥接脚本监听 `history` 的变化上报；用 hash 路由的页面，`route` 里带上 hash。
- 注意和 artdekt 已有的 `html` 作品区分：`html` 展示的是 Agent 写在项目里的 HTML 文件；`preview` 展示的是你本地正在跑的开发服务器，内容不在 artdekt 里。

## 4. 留给实现者的

- 代理端口的分配方式（随机空闲端口即可）、开发服务器重启后代理是否保留。
- 选择器生成规则的细节。
- 视口预设的具体尺寸，沿用画板现有的手机、平板尺寸。

## 5. 已拍板的决定

1. **增强截图要不要做**：1.111.4 在第一次进入评论模式时提示「开启增强截图：标评论时单帧裁剪当前标签页，不录屏不录音」，开启后要你选一次浏览器标签页（屏幕共享授权），之后每条评论附一张元素截图。
   - 选定：A，这一轮不做（你 2026-11-29 的选择）。
   - **A（推荐）：这一轮不做**。评论里已有选择器、文字和位置，Agent 通常够用；截图要处理浏览器授权弹窗、存储和清理，工作量大约多一半。以后要再单独加。
   - **B：做**。代价如上，评论附截图后 Agent 能直接看到视觉问题。
2. **`comment` 命令也接受 `preview/<id>`（2.3 的我的处理）**：这是在 1.111.4 之外多做的。你同意的话照做；不同意就只保留 `preview` 子命令。
   - 选定：做（你 2026-11-29 的选择）。查过 anjian（分叉后只多了成员申请和发布说明两个提交）和 Ryugi 的公开仓库（只有 skill 文档，没有预览），都没有先例；1.111.4 实测 `comment` 不接受 `preview/<id>`。

## 6. 用到的材料

- 1.111.4 实测：`.git/artdekt-blackbox/2026-11-29/`（`preview-log.md` 命令输出，`preview-comments.json`、`preview.json` 存储样例，`p7-upstream-down.png`、`p8-list.png` 等截图，`preview-help.txt` 帮助输出）。
- 父设计：`docs/specs/2026-11-28-review-protocol-design.md`（项目拆分和顺序）。
- 项目 A 的评论引擎和订阅机制：`artifacts/src/cli/comment.ts`、`artifacts/src/cli/comment-deliveries.ts`。
