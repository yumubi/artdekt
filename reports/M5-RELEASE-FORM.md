# M5 发布形态报告

这份报告确认 artdekt 能按 SPEC §7 M5 的要求打成可安装的包，并在"什么都没配置"的环境里跑通 M4。结论：独立安装包和 npm 包两种形态都打出来了；安装器自检通过；用两种包分别跑完整的 M4 检查，各 17 项全部通过。其中独立安装包是在没有 Node、没有 pnpm、没有代理、全新 `HOME` 的环境里跑的。

提纲：两种包 → 怎么验 → 结果 → 这一轮顺带修的 → 缺点与边界 → 需要你决定的 → 怎么复跑。

## 1. 两种包

| 形态                                                       | 怎么打                                   | 里面有什么                                                              | 目标机器要什么                    |
| ---------------------------------------------------------- | ---------------------------------------- | ----------------------------------------------------------------------- | --------------------------------- |
| 独立安装包 `artdekt-v0.18.23-darwin-arm64.tar.gz`（60 MB） | `scripts/release/package-standalone.mjs` | 打包好的 `dist/`、复制进来的官方 Node.js v24.16.0、`build.json`、许可证 | 只要 `dirname`，macOS 上还要 `ps` |
| npm 包 `artdekt-artifacts-0.18.23.tgz`（30 MB）            | `pnpm pack`                              | `dist/`、`bin/artdekt.cjs`、`LICENSE`、`README.md`，没有运行时依赖      | Node.js                           |

SPEC 里"可选 daemon 内置模式"不适用：artdekt 是单进程服务，没有单独的 daemon（M3 的第一条决定）。"无代理时预置二进制"也不需要另做：独立安装包打包时复制本机的 Node，打包和安装都不联网。

## 2. 怎么验

```mermaid
flowchart LR
  A[干净提交 28c9392<br/>pnpm build] --> B[独立安装包<br/>package-standalone]
  A --> C[npm 包<br/>pnpm pack]
  B --> D[安装器自检<br/>smoke-standalone-package]
  B --> E[解压 → M4 检查<br/>--clean-env]
  C --> F[npm install --offline<br/>无代理变量]
  F --> G[M4 检查]
```

基本步骤：

1. 最开始，在没有未提交改动的工作区构建，CLI 报告 `sha 28c9392`、`state: clean`。打包脚本会拒绝不干净的工作区。
2. 接着打独立安装包，并运行仓库自带的安装器自检。自检做的是：在只有 `dirname` 和 `ps` 的 `PATH`、全新 `HOME` 下解压，核对包内 Node 的架构和版本、许可证文件、CLI 的提交号，启动服务、请求状态接口和作品页面，最后停止服务。
3. 然后把独立安装包解压到另一个目录，用 M4 脚本的 `--launcher` 指向包里的 `artdekt`，加 `--clean-env` 跑完整的 M4 检查。`--clean-env` 也就是：`PATH` 里只有 `dirname` 和 `ps`、全新 `HOME`、不带任何代理变量。
4. 最后用 `pnpm pack` 打 npm 包，去掉代理变量后 `npm install -g --offline` 装到一个临时前缀，再用装好的 `artdekt` 跑 M4 检查。

## 3. 结果

| 检查                                     | 独立安装包                      | npm 包                           |
| ---------------------------------------- | ------------------------------- | -------------------------------- |
| 打包                                     | 通过，SHA-256 `f4e1c660…f8689a` | 通过，SHA-256 `618a15b5…89eaae1` |
| 安装器自检（`PATH` 里没有 Node 和 pnpm） | 通过                            | 不适用                           |
| 离线安装（无代理变量）                   | 解压即可                        | 通过，`added 1 package`          |
| `artdekt version`                        | `28c9392`，clean                | `28c9392`，clean                 |
| M4 的 17 项检查                          | 全部通过（`--clean-env`）       | 全部通过                         |

证据文件：`reports/m5/standalone/smoke.json`、`reports/m5/npm/smoke.json`。每个文件都记着构建提交号、是否干净环境，以及每一步的 HTTP 状态和退出码。

同一提交下，全量测试 267 文件 / 2193 用例、根目录 hooks 用例 49/49、发布脚本用例 18/18 全部通过。

## 4. 这一轮顺带修的

- **npm 包的 README 还是上游的**（`28c9392`）。是指包里的 `README.md` 仍写着 `ryugi-artifacts`、`npx ryugi-artifacts`、`.ryugi/artifacts/`，并把 AGPL 对应源码指向上游仓库。M1 改名时只查了 `anjian`，漏了它。现在改为 artdekt 的说明，源码出处写成"`artdekt version` 打印的提交"。
- **独立安装包的 `build.json` 源码地址是错的**（`0104b4b`）。是指它写的是"上游仓库 + artdekt 的提交号"，而上游仓库里根本没有这个提交。现在改为写明 artdekt 提交号，并注明还没有公开仓库、转交时要附上对应源码。磁盘镜像的签名标识从上游作者的 `ren.cosine.*` 改为 `local.artdekt.cli`。
- **`docs/install.md` 还让人去上游的 GitHub Releases 下载**（`0104b4b`）。现在改为说明怎么在本地打两种包、怎么自检。

## 5. 缺点与边界

- 只打了本机这一种平台（macOS Apple 芯片）。打包脚本要求在目标平台上运行，Intel Mac 和 Linux 的包需要在对应机器上打。
- "干净机器"是用受限环境模拟的，不是另一台真机：`PATH`、`HOME` 和代理变量都是干净的，但系统本身还是这台开发机。
- 没有打 macOS 磁盘镜像，也没有做苹果公证，因为那需要开发者证书。
- 独立安装包里的 Node 是本机通过 fnm 安装的官方发行版。打包脚本要求 Node 安装目录里有官方的 `LICENSE` 文件，找不到就拒绝打包；Homebrew 等方式装的 Node 是否带这个文件，这次没有验证（假设可能不带）。
- M5 这一轮没有重新截图。四类作品的渲染证据沿用 M4 的截图，那次用的是同一套代码的源码构建。

## 6. 需要你决定的

**家目录路径里有符号链接时，`check` 和评论命令会失败。** 是指 CLI 写客户端状态之前，会检查状态目录的每一级上级目录，只要有一级是符号链接就拒绝，报错 `Refusing symlink in client state path`。这次在 macOS 临时目录下复现过：`/var` 是指向 `/private/var` 的系统链接。普通的 `/Users/<名字>` 不受影响，但家目录或 `ARTDEKT_CLIENT_HOME` 的路径里只要有一段链接（比如 Linux 上把 `/home` 链到别的盘）就会触发。纯本地使用也会被挡，因为 `check` 也会读远端连接配置。

- **A：保持现状。** 零成本。代价是这类用户只能把 `ARTDEKT_CLIENT_HOME` 设到一个路径里没有链接的位置。
- **B：先把用户给定的根目录解析成真实路径，只拒绝它下面出现的链接。** 改动小。这是安全检查的范围变化，但防的还是同一件事：别人在状态目录里放链接，把写入引到别处。

推荐 B：系统自带的链接（比如 `/var`）不是攻击面，现在的检查误伤了正常环境。因为涉及安全检查，没有你的同意我不改。

## 7. 怎么复跑

```bash
cd artifacts && pnpm install --frozen-lockfile && pnpm build && cd ..
sha=$(git rev-parse HEAD)
arch=$(node -p process.arch)
node scripts/release/package-standalone.mjs /tmp/artdekt-packages "$sha" "$arch"
pkg=/tmp/artdekt-packages/artdekt-v0.18.23-$(node -p process.platform)-$arch.tar.gz
node scripts/release/smoke-standalone-package.mjs "$pkg" "$sha" "$arch"
mkdir -p /tmp/artdekt-install && tar -xzf "$pkg" -C /tmp/artdekt-install
node scripts/m4-smoke.mjs --launcher /tmp/artdekt-install/artdekt-v0.18.23-darwin-arm64/artdekt --clean-env --out reports/m5/standalone

(cd artifacts && pnpm pack --pack-destination /tmp/artdekt-npm)
npm install -g --offline --prefix /tmp/artdekt-prefix /tmp/artdekt-npm/artdekt-artifacts-0.18.23.tgz
node scripts/m4-smoke.mjs --launcher /tmp/artdekt-prefix/bin/artdekt --out reports/m5/npm
```
