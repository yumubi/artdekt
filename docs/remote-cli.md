# 用本地 CLI 连接自己的Artdekt

本地 Agent 通过 HTTPS 操作服务器上的作品与批注，不需要 SSH。凭证仅授权所选项目，不允许执行服务器命令。

## 安装与首次连接

先按 [源码安装](install.md) 构建 CLI。下文的 `artdekt` 对应本仓库 `artifacts/bin/artdekt.cjs`；未安装到 PATH 时，可用 `node /你的路径/artifacts/dist/cli.cjs` 替代。

```bash
artdekt login https://artdekt.example.com --name "我的电脑"
```

CLI 打开浏览器并显示配对码。没有登录时，先使用实例已配置的 GitHub 所有者登录或访问密钥登录；登录后会回到原配对页面。核对设备名称与配对码，勾选允许访问的项目，再点击「批准连接」。不要把完整访问链接或密钥发给他人。

配对码 10 分钟有效，设备凭证 90 天有效。终端不能打开浏览器时加 `--no-open`，手动打开输出的地址。在工作台侧栏的「设备与 CLI」中可以查看和撤销设备。撤销立即阻止后续请求；正在进行的操作可能已经完成。

「已授权设备」列出设备名称、允许访问的项目与凭证到期时间，不表示设备当前在线。撤销前会显示受影响的设备和项目；已有作品与批注会保留，需要时可以重新配对。「连接指南」提供首次连接步骤；只有连接本地 CLI 需要终端，日常在浏览器查看作品无需重复配对。

在本地项目目录绑定远程项目：

```bash
artdekt link
artdekt remote status
```

只有一个可访问项目时自动选择；多个项目时先列出选择，再执行 `artdekt link --project <项目ID>`。多实例使用 `--server https://你的实例`。项目 ID 不是服务器路径。

## 上传、拉取与冲突

作品仍在本地 `.artdekt/artifacts/<类型>/<名称>/` 中编写：

```bash
artdekt push --artifact document/plan
artdekt push --artifact artboard/design
artdekt push --artifact html/demo
artdekt check --artifact document/plan
```

上传后返回网页地址。服务器可能给文档补齐块 ID，CLI 会在本地文件没有同时改变的情况下写回规范化内容。

只上传所选作品源码与资源；评论、历史、CRDT 状态、点目录和密钥不参与传输。不支持符号链接。单次最多 1,000 个文件、32 MiB 解码后的内容。

服务器已有同名作品时，必须先拉取建立版本基线：

```bash
artdekt pull --artifact document/plan
```

远端在上次同步之后变化，`push` 返回冲突。此时不要覆盖：先拉取并比较。若本地也有改动，`pull` 给出 `conflict` 状态、什么都不写；可以显式使用 `--force`（旧写法 `--backup-local` 仍可用）将本地源码保存为受限权限的备份清单，再拉取远端。CLI 输出备份位置；合并自己需要保留的修改后重新上传。

### 整批拉取与选项

```bash
artdekt pull --dry-run
artdekt pull
artdekt pull --artifact document/plan --as plan-v2
artdekt pull --project 设计评审
artdekt pull "$LINK"
```

- 不带 `--artifact` 时拉绑定项目的全部作品（Hub 需要有列表接口；旧 Hub 只能用 `--artifact`）。
- 每个作品给一个状态：`created`、`updated`、`bound`、`up_to_date`、`local_ahead`、`conflict`、`name_clash`、`failed`。有 `conflict` 或 `name_clash` 时退出码 2，有 `failed` 时退出码 5。
- `--dry-run`：只报告状态，不写文件、不改同步记录。
- `--as <id>`：只拉一个作品时可用，放到本地另一个 id 下；以后 push 推回原来的远端作品。
- `--project <id 或名字>`：从同一台 Hub 的另一个项目拉，名字重复时要求给 id；拉下来的作品以后 push 推回那个项目。
- 位置参数可以是 Hub 上的作品链接（`push` 输出的链接），带不带 `key` 都行。
- 本地的同步记录里，换过名或来自别的项目的作品多两个字段 `source`、`projectId`，评论、检查等远端命令也跟着去对应作品。

同步以显式命令为准，不自动合并两个不同版本，也不后台镜像整个目录。避免在同一作品上传/拉取时让另一个编辑器执行保存；CLI 会检查已观察到的并发修改，但无法锁住不遵守锁协议的外部程序。

## 批注和 Agent

```bash
artdekt comment list --artifact document/plan --all --json
artdekt comment reply --artifact document/plan --thread <线程ID> --text "已修改"
artdekt comment resolve --artifact document/plan --thread <线程ID>
artdekt watch --json
```

`watch` 输出事件通知，Agent 再调用 `comment list` 获取内容，或 `pull` 获取作品。事件包含稳定 ID，可用于去重。事件输出后 CLI 才保存游标；进程在中间退出时可能重复输出，消费方应按 ID 去重。输出事件不等于宿主 Agent 已自动处理：Lody/其他宿主的任务调度需要单独接入。

断网和服务暂时不可用时监听自动退避重连。服务器保留每项目最近 1,000 条事件，并限制日志大小为 16 MiB；超过保留窗口返回明确错误。此时读取当前批注后执行 `artdekt watch --reset --json`，不能假设旧事件已经消费。服务器重启会输出 `resync` 提醒，需读取当前完整状态。

单次消费可使用 `watch --once --json`。第一次没有游标时建立当前位置，不自动重放所有历史批注；需要历史时用 `comment list --all`。

## 凭证与解绑

```bash
artdekt logout https://artdekt.example.com
artdekt unlink
```

`logout` 撤销服务器凭证；`unlink` 仅移除当前目录的绑定。凭证及绑定保存在用户目录 `~/.artdekt/client/`，不写入项目仓库；目录权限 0700、文件权限 0600。测试或多套独立配置可通过 `ARTDEKT_CLIENT_HOME` 指定目录。

公网实例要求 HTTPS；本机调试允许 loopback HTTP。登录地址需与服务公布的地址一致，例如本机默认使用 `http://localhost:端口`，不要替换成 `127.0.0.1`。CLI 不跟随凭证请求的重定向。配对申请有速率和数量上限；反向代理后的请求可能共享限流窗口，遇到 429 请等待后重试。不要通过关闭认证解决连接问题。

## 当前验证边界

自动化测试、实际浏览器授权、本地端到端和生产部署分别验收；服务器还是旧版本时，不支持上述新增命令。
