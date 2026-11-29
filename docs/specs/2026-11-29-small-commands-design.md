# 小命令：icons、modules、scene、check --page 与选案轮次核实（项目 B，2026-11-29 已批准）

这份设计还原 1.111.4 的四个小命令，并顺带做两件收尾的事：

- `icons`：按描述找图标名，离线可用。
- `modules`：项目的业务模块词表，以及作品打标签。
- `scene`：在终端读白板的结构。
- `check --page`：只检查白板的某一页。
- 收尾一：核实并用测试固定「选案轮次先写入、再推送」。
- 收尾二：修掉 Pi 扩展用例在本机开着 artdekt 服务时失败的隔离问题。

对照依据是 2026-11-29 在 Mac 上用临时 HOME 加 `--foreground --port` 跑的 1.111.4，记录在 `.git/artdekt-blackbox/2026-11-29/`（`b-help.txt` 帮助输出，`b-log.md` 命令输出，`b-modules.json`、`b-config.json`、`b-whiteboard-flow/` 样例），本地保留，不提交。下文标「对照所见」的都出自这里。

整体分四块，彼此独立，每块单独交付。

## 1. icons：按描述找图标名

### 是什么问题

是指：Agent 在画板、HTML 作品里用 `<artdekt-icon name="…">` 画图标时，只能凭记忆猜 Lucide 的图标名，猜错了要等页面运行时报错才知道。1.111.4 有 `icons <描述词>`，按描述列出能用的名字（对照所见）。

### 怎么做

1. `artdekt icons <words> [--limit 1-50]`，不需要服务，离线运行。
2. 在 Lucide 图标的名字、旧名（别名）和标签里找描述词。
   - 排序：每个词都命中的排在前面，名字命中优先于只命中标签。
   - 默认列 10 个。
3. 文字输出照 1.111.4（对照所见），「示例」：

   ```
   Icons: delete trash · 10 Lucide icons · use the first column as <artdekt-icon name>
     trash · minus, remove, delete, cancel, erase, subtract, reduce, clear · also trash-2
     eraser · minus, remove, delete, cancel, erase, subtract, reduce, clear
   ```

   每行是图标名、前 8 个标签，以及 `also <别名>`。`--json` 输出 `{query, icons:[{name, aliases, tags}]}`。

4. 出错和边界（对照所见）：
   - 一个都没找到：`Icons: NONE · <词> · no Lucide icon fits; try other English words`，退出码 0。
   - 没给词：`E_ARGUMENT_INVALID`，提示 `artdekt icons <words>`。
   - `--limit` 不在 1–50：报 `--limit must be a whole number from 1 to 50`。
5. 名字和标签的数据在构建时生成，随 CLI 一起发布。
   - 名字和别名取自现有的 `lucide-react`，`<artdekt-icon>` 画的就是它。
   - 标签取自 Lucide 官方的标签表，来源见第 6 节第 3 项。
6. `icons` 列出的每个名字，包括 `also` 后面的别名，`<artdekt-icon>` 都必须画得出来（我的处理）。为此要顺带改图标打包脚本：
   - 现在的打包脚本只注册每个图标的主名字，257 个别名（如 `trash-2`、`x-circle`）都画不出来。改法是打包时附一张「别名 → 主名字」的小表，运行时按表查到图形。
   - 现在还有个 bug：`trash` 被覆盖丢失，画不出来。一并修掉。

### 缺点与边界

- 只认英文描述词。中文描述找不到，会提示换英文词。
- 标签是 Lucide 自己的，有的词意思很宽。例如 `delete` 会带出 `heart-x`（对照所见）。

## 2. modules：业务模块词表和作品标签

### 是什么问题

是指：项目里作品多了以后，人想按「计费」「分享」这样的业务范围找作品，Agent 也需要知道一个作品属于哪块业务。1.111.4 用一个项目级词表 `modules.json`，再给每个作品打最多 3 个模块标签（对照所见）。

### 怎么做

1. 词表放在 `.artdekt/modules.json`，由 Agent 按 `modules --help` 里的写作说明来写。
   - 格式照 1.111.4。「示例」：

     ```json
     {
       "modules": [
         {
           "id": "billing",
           "name": "Billing",
           "description": "Plans, quotas and invoices.",
           "paths": ["src/billing/**"],
           "aliases": ["payments"]
         }
       ],
       "version": 1
     }
     ```

   - `id` 只能用 1–40 个小写字母、数字或横杠，不能重复。
   - `aliases` 是合并、拆分模块后留下的旧 id。
2. `artdekt modules` 列出每个模块、带这个标签的作品数和维护提示。
   - 文字输出「示例」（对照所见）：`billing · 1 · Billing · Plans, quotas and invoices. · src/billing/**`。
   - 词表不存在：显示 `MISSING`，并附上写作说明。
   - 词表不合法：显示 `INVALID`，写明哪个 id 不对。
3. `artdekt modules --artifact <type>/<id> --set billing,sharing` 替换这个作品的标签。
   - 最多 3 个，重复的去掉。
   - 写旧 id（别名）时，自动换成现在的 id（对照所见：`--set payments` 记成 `billing`）。
   - 不认识的 id 报 `Unknown module: x. Choose from: …`。
   - 作品目录不存在时报错。
   - `--set ""` 清空。
   - 词表不合法时拒绝打标签。
4. `modules --artifact <type>/<id>` 显示这个作品现在的标签（`Current: billing`；从没打过：`never tagged`），后面跟完整词表。
5. 标签写进 `.artdekt/config.json` 的 `artifacts["<type>/<id>"].modules`，保留这个文件里的其他设置。
   - 这个文件本来就被 `.gitignore` 忽略，所以作品数只统计本机这份代码（`counts from this checkout only`，对照所见）。
6. `check` 增加模块提醒，两种情况会出现：
   - 项目有 `modules.json`，而这个作品还没打标签：`no module: run artdekt modules --artifact <type>/<id> --set <id>`（对照所见）。
   - 作品的标签里有词表已经删掉的 id。

   项目没有 `modules.json` 时不提醒。这条提醒不算 warning，不让 `check` 退出码变成 3，输出里单列为 `hint:` 行、JSON 里放在新字段 `hints`（我的处理）。理由：skill 文档要求 Agent 遇到 warning 必须修掉，而挑模块是人的业务判断，不能逼 Agent 当场乱打标签。

### 缺点与边界

- 标签只存在本机，换一台机器、或者别人克隆代码后，标签都不在。这是 1.111.4 的设计（对照所见），这里照做。
- 这一轮不在作品库页面上按模块筛选或显示标签，只做命令。

## 3. scene：在终端读白板

### 是什么问题

是指：Agent 改白板之前、或人在白板上画了东西之后，Agent 要知道白板上有哪些框、元素和箭头。现在 Agent 只能读原始的 Excalidraw JSON，又大又难读。

### 怎么做

1. `artdekt scene --artifact whiteboard/<id> [--page <pageId>] [--frame <frameId>]`，需要服务在运行（照 1.111.4，没开服务时报 `E_SERVER_NOT_RUNNING` 并给出启动命令）；作品不是白板时报 `--artifact must be whiteboard/<id>`（对照所见）。服务新加一条只给 Agent 用的读场景接口，`scene` 通过它读，这样作者信息（第 6 节第 1 项）和页清单都由服务统一给出（我的处理）。
   - `Version` 是这一页所有元素 `version` 之和，和 Excalidraw 的场景版本一致；不带 `--page` 时是各页之和（对照所见的数字就是这样算的）。
   - 页名取 artdekt 的 `pages.json`：附加页用它的 `title`，主页 `main` 没有可改的标题，显示白板的名字。
2. 有多页、又没带 `--page` 时，列出每页的元素数和框，并给出读每一页的命令。「示例」（对照所见）：

   ```
   Scene: whiteboard/flow
   Version: 10
     page main "总览" · 8 elements · frames f1
     page detail "细节" · 2 elements · frames none
   Read main: artdekt scene --artifact whiteboard/flow --page main --project-dir …
   ```

3. 读某一页时，按「框 → 框里的元素」「不在框里的元素」「箭头」三组列出。
   - 元素写 id、类型和文字（框内文字取绑定在元素上的文本）。
   - 箭头写 `起点 → 终点`，有标签时带上标签。
   - 「示例」（对照所见）：

     ```
     frame f1 "登录流程" (2)
       a rectangle "客户端"
       b rectangle "Hub"
     not in a frame (1)
       loose rectangle "外部服务"
     arrows (1)
       a → b
     ```

4. `--frame <id>` 只列这个框和碰到它的箭头，不管它在哪一页。框不存在时报错，并列出有哪些框（我的处理；1.111.4 这时输出一个空列表）。
5. `--json` 输出 `{artifact, page, sceneVersion, lines, summary:{frames, loose, arrows}}`。
6. 「谁画的」和「渲染图」两项见第 6 节第 1、2 项。

### 缺点与边界

- 自由画笔、图片这类元素没有文字，只列 id 和类型。
- 服务读的是磁盘上的场景文件。页面上的改动要等页面自动保存到磁盘后，才会出现在 `scene` 里。

## 4. check --page

1. `check --artifact whiteboard/<id> --page <pageId>` 只检查这一页，外加整块白板共有的提醒（对照所见）。
   - 现在白板的 `check` 只读主页。这次改成：不带 `--page` 时，检查 `pages.json` 和每一页都能读能解析；带 `--page` 时只检查这一页能读能解析（我的处理）。这一轮不加更细的逐页检查，例如箭头连到不存在的元素。
   - 输出和退出码保持 artdekt 现有的写法（`warning: …`，有 warning 时退出 3），不改成 1.111.4 的 `INCOMPLETE`、退出 4。
2. 页不存在：报 `page <id> is not on whiteboard/<id>; pages: main, detail`。
3. 作品不是白板：报 `--page applies to whiteboards only`（对照所见）。

## 5. 收尾两项

### 选案轮次先写入、再推送

- 已核实：画板上人提交一轮选案时，评论文件和轮次文件 `rounds.json` 在同一次原子写入里落盘，写完才广播给页面和监听器。Agent 走的路径也是一样（`artifacts/src/server/board-comments.ts` 里先 `store.apply` 落盘，再 `push`）。
- 这次补一条测试把这个顺序固定下来：在广播回调里读磁盘，断言轮次已经是「已提交」。

### Pi 扩展用例的隔离

- 是指：本机开着 artdekt 服务（例如 e2e 服务在 27419）时，Pi 扩展的 3 条用例会失败；把服务停掉就全过。原因是用例连到了本机真实的 Hub。
- 做法：照 hooks 用例的写法，给每条 Pi 用例设一个临时的 `ARTDEKT_SERVER_HOME`，让它们看不到本机真实的 Hub。验收条件是 e2e 服务开着时 Pi 用例全部通过。

## 6. 已拍板的决定

你 2026-11-29 的选择：1 选 A（记录作者），2 选 A（这一轮不做渲染图），3 选 A（构建时用 `lucide-static` 生成标签索引）。

1. **`scene` 要不要写「谁画的」**：1.111.4 每个元素后面带 `agent` 或 `human`，人改过的再带 `editedBy`（对照所见）。artdekt 现在不记录这个信息。
   - **A（推荐）：做**。服务在每次保存白板时，比较哪些元素是新加的或改过的，记下这次是人在页面上存的，还是 Agent 写文件改的，存在 `.state/whiteboard/<id>/authors.json`。这样 Agent 能看出哪些是人刚画的、该先看。代价：要改白板的保存路径，大约多一个任务。这个功能上线之前就已经存在的元素，标成 `unknown`。
   - **B：不做**，`scene` 里不写作者。
2. **`scene` 里的「渲染图」一行**：1.111.4 会告诉 Agent 最近一次浏览器渲染出的 PNG 在哪、是不是最新（对照所见里没有打开过浏览器，所以是 `Render: none`）。artdekt 的白板现在不生成渲染图。
   - **A（推荐）：这一轮不做**，这一行固定输出 `Render: none`，留着字段，以后做渲染图时再填。代价：Agent 看不到白板长什么样，只能看结构。
   - **B：做**。页面打开白板时，在浏览器里导出一张 PNG 存进 `.state`。代价：要改白板页面，还有页面没打开时图会过期的问题，大约多两个任务。
3. **图标标签的数据来源**：`lucide-react` 只有图标，没有标签。
   - **A（推荐）**：加一个只在构建时用的开发依赖 `lucide-static`，版本锁成和 `lucide-react` 一致，从它的 `tags.json` 生成一份精简的索引（只有名字、别名、标签），打进 CLI。代价：多一个开发依赖，安装包大约 59 MB，但只在构建时用，不随产品发布；CLI 会大约多一百多 KB（估算）。
   - **B**：只按名字和别名找，不用标签。代价：「delete」这类描述找不到 `trash`，和 1.111.4 的效果差很多。

## 7. 用到的材料

- 1.111.4 实测：`.git/artdekt-blackbox/2026-11-29/b-help.txt`、`b-log.md`、`b-modules.json`、`b-config.json`、`b-whiteboard-flow/`。
- 父设计：`docs/specs/2026-11-28-review-protocol-design.md`（项目拆分，B 的范围）。
- 现有代码：图标打包 `artifacts/scripts/build-icons.mjs`，图标元素 `artifacts/src/runtime/icons.ts`，项目配置 `artifacts/src/server/config.ts`，白板 `artifacts/src/server/whiteboard.ts`，画板轮次 `artifacts/src/server/board-comments.ts`。
