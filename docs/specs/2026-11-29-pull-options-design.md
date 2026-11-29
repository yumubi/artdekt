# 项目 C：pull 整批拉取与 `--dry-run`、`--force`、`--as`、`--project`

## 全貌

这一轮把 `pull` 从「一次拉一个作品」改成「默认把绑定项目在 Hub 上的作品全部拉下来」，并补上 1.111.4 的四个选项：先看不写（`--dry-run`）、用远端覆盖本地（`--force`）、换个本地名字拉（`--as`）、从别的项目拉（`--project`）。每个作品给出一个结果状态，让 Agent 知道下一步该 push、该比较还是该换名字。

改动分三块：

1. Hub 新增一个列出项目作品的接口。
2. CLI 的 `pull` 改成逐个作品判断状态，然后按状态决定写不写。
3. 本地绑定记录支持「本地名字 ≠ 远端名字」和「这个作品属于另一个项目」，这样 `push` 能推回原处。

旧逻辑在 `artifacts/src/cli/remote-commands.ts` 的 `pull()`：只接受 `--artifact`，本地有改动就报错，加 `--backup-local` 才会先备份再覆盖。新逻辑仍在这个文件里，状态判断拆到新文件 `artifacts/src/cli/remote-pull.ts`。

## 对照依据

1.111.4 在临时 HOME 里跑过，记录在 `.git/artdekt-blackbox/2026-11-29/c-pull-help.txt` 和 `c-log.md`（不提交）。

- **能看到的**：完整的帮助文本（8 种结果状态、四个选项的说明）；`--as` 的两条参数报错：
  - `--as needs one target: --artifact <type>/<id> or a Cloud link.`
  - `--as must be lowercase letters, digits and hyphens`
- **看不到的**：其余行为都要先登录 Cloud 账号（`E_LOGIN_REQUIRED`，退出码 2）。我没有替你登录，所以每种状态的输出格式是按帮助文本推出来的，不是实测。

注意和 1.111.4 区分：它拉的是 Cloud，我们拉的是自建 Hub（`artdekt login` / `link` 绑定的那台）。下文的「远端」都指 Hub。

## 1. Hub：列出项目作品

### 是什么问题

是指 CLI 想整批拉取时，没有办法知道 Hub 上这个项目有哪些作品。现在的 Hub 接口只能按 `<type>/<id>` 读单个作品（`/api/remote/projects/<projectId>/artifacts/<type>/<id>`）。

### 怎么做

1. 新增 `GET /api/remote/projects/<projectId>/artifacts`，权限规则和读单个作品相同：设备必须被授权访问这个项目。
2. 返回这个项目里每个作品的类型、id、当前修订号和作品链接，不返回文件内容。
3. 放进回收站的作品不列出。

返回样例（示例）：

```json
{
  "artifacts": [
    {
      "artifact": "document/plan",
      "revision": "r-3f9a",
      "url": "http://hub.local:27419/document/UkA0mPPL8frU"
    },
    {
      "artifact": "whiteboard/flow",
      "revision": "r-77c1",
      "url": "http://hub.local:27419/whiteboard/Q2xvdWQx"
    }
  ]
}
```

### 缺点与边界

- 作品很多时，列表只读修订号、不读文件，开销小。但整批拉取时仍要逐个下载，这一轮没有并发下载。
- 旧版 Hub 没有这个接口，会返回 404。CLI 遇到 404 时提示「Hub 版本太旧，只能用 `--artifact` 拉单个作品」。

## 2. CLI：每个作品的结果状态

### 是什么问题

是指现在拉取时只有「成功」和「报错」两种结果。比如本地改过、远端也改过，用户只看到一句「有本地改动，拒绝覆盖」，看不出是该先 push，还是两边真的冲突了。

### 怎么做

对每个作品，按下面的顺序判断（「上次同步」指 `revisions` 里记下的远端修订号和本地文件指纹）：

1. 本地没有这个目录 → `created`：下载，并记下绑定。
2. 本地目录存在，但这个作品从没同步过：
   - 内容和远端完全一样 → `bound`：只写绑定，不动文件；
   - 内容不同 → `name_clash`：什么都不写，提示用 `--as` 换个名字拉，或用 `--force` 覆盖。
3. 同步过，远端修订号没变：
   - 本地没改 → `up_to_date`；
   - 本地改过 → `local_ahead`：提示用 push 推上去。
4. 同步过，远端修订号变了：
   - 本地没改 → `updated`：用远端版本替换；
   - 本地也改过 → `conflict`：什么都不写，提示先比较，再用 `pull --force` 取远端版本。
5. 下载或写入失败 → `failed`：本地保持原样。其余作品照常继续。

流程图：

```mermaid
flowchart TD
  A[一个远端作品] --> B{本地有目录?}
  B -- 没有 --> C[created 下载并绑定]
  B -- 有 --> D{同步过?}
  D -- 没有 --> E{内容一样?}
  E -- 一样 --> F[bound 只写绑定]
  E -- 不一样 --> G[name_clash 不写]
  D -- 同步过 --> H{远端变了?}
  H -- 没变 --> I{本地改了?}
  I -- 没改 --> J[up_to_date]
  I -- 改了 --> K[local_ahead 去 push]
  H -- 变了 --> L{本地改了?}
  L -- 没改 --> M[updated 替换]
  L -- 改了 --> N[conflict 不写]
```

文字输出样例（示例，格式是推出来的，不是 1.111.4 实测）：

```text
Pull: 4 artifacts from project 设计评审 · 1 created · 1 updated · 1 up_to_date · 1 conflict
  created     document/plan
  updated     whiteboard/flow
  up_to_date  html/landing
  conflict    artboard/home · edited here and changed on the Hub; compare with get, then pull --artifact artboard/home --force
```

退出码：全部成功（含 `up_to_date`、`local_ahead`、`bound`）为 0；有 `conflict` 或 `name_clash` 为 2（也就是「需要人处理」）；有 `failed` 为 5（也就是「部分成功」）。

### 缺点与边界

- 「本地改过」只看源文件的指纹。评论文件、`.state/` 和以点开头的文件不参与比较，拉取时也不会被覆盖（和现在一样）。
- 判断状态和写入之间，如果有人改了本地文件，沿用现有的保护：写入前再算一次指纹，变了就报 `failed`，不覆盖。

## 3. 四个选项

| 选项                     | 意思                                                                                       | 样例（示例）                                         |
| ------------------------ | ------------------------------------------------------------------------------------------ | ---------------------------------------------------- |
| 不带参数                 | 拉绑定项目的全部作品                                                                       | `artdekt pull`                                       |
| `--artifact <type>/<id>` | 只拉这一个（行为同上，只是范围是一个）                                                     | `artdekt pull --artifact document/plan`              |
| 作品链接（位置参数）     | 只拉链接指向的那一个；链接必须是当前 Hub 的                                                | `artdekt pull http://hub.local:27419/document/UkA0…` |
| `--dry-run`              | 只报告每个作品会得到什么状态，不写任何文件、不改绑定                                       | `artdekt pull --dry-run`                             |
| `--force`                | 遇到 `conflict` 或 `name_clash` 时用远端版本覆盖；覆盖前先把本地文件备份（见下方「拍板」） | `artdekt pull --artifact artboard/home --force`      |
| `--as <id>`              | 只拉一个作品时可用：放到本地的另一个 id 下；以后 push 推回原来的远端作品                   | `artdekt pull --artifact document/plan --as plan-v2` |
| `--project <id或名字>`   | 从同一台 Hub 上的另一个项目拉；拉下来的作品以后 push 时推回那个项目                        | `artdekt pull --project 设计评审`                    |

参数报错和 1.111.4 对齐：

- `--as` 不带单个目标：`--as needs one target: --artifact <type>/<id> or a Hub link`
- `--as` 的 id 不合法：`--as must be lowercase letters, digits and hyphens`

### 绑定记录怎么改

现在 `revisions` 的键是本地作品，值只有 `{remote, local}` 两个指纹，默认远端作品和本地同名、同项目。新增两个可选字段：

```json
{
  "revisions": {
    "document/plan-v2": {
      "remote": "r-3f9a",
      "local": "9c1e…",
      "source": "document/plan",
      "projectId": "8f0c2d…"
    }
  }
}
```

- `source`：远端作品的 `<type>/<id>`。不写表示和本地同名。
- `projectId`：远端作品所在的项目。不写表示当前目录绑定的项目。

`push`、`pull --artifact` 和 Hub 评论相关命令读到这两个字段时，改去对应的远端作品。旧记录没有这两个字段，行为不变。

### 缺点与边界

- `--as` 只能改 id，不能改类型。
- `--project` 只能是当前设备有权限的项目，跨 Hub 拉不支持。
- `--backup-local` 保留为 `--force` 的旧写法，帮助文本里不再列出。

## 4. 这轮不做

- 不像 1.111.4 那样「需要先启动本地服务」：我们的 pull 一直是 CLI 直接连 Hub，这一轮保持不变。
- 「文档在本地没有评论文件时带上远端评论」这一条：Hub 的评论由 Hub 自己保存，不随源文件下发，本地也不需要这份副本，所以不做。

## 现在需要拍板

1. **`--force` 覆盖前要不要备份本地文件**
   - A（推荐）：照旧备份到现在 `--backup-local` 用的目录，输出里给出备份路径。多一个文件，但误覆盖可以找回。
   - B：和 1.111.4 帮助文本一致，不备份，直接覆盖。更简单，但 Agent 误用 `--force` 时本地改动就没了。
2. **`--project` 接受什么**
   - A（推荐）：Hub 项目 id 或项目名都行；名字有重名时报错，并列出各自的 id。
   - B：只接受 id。和 `link --project` 一致，但人记不住 32 位 id。

## 验证计划

- 单元/集成测试：用测试里现有的临时 Hub，造出 8 种状态各一个作品，逐个断言状态、文件有没有被写、绑定有没有变；`--dry-run` 下断言什么都没写。
- `--as`、`--project`：拉下来再 push，断言改的是原来那个远端作品。
- e2e：在 e2e 服务（27419）上建两个项目，跑一遍整批拉取、`--dry-run`、`conflict` 后 `--force`。
