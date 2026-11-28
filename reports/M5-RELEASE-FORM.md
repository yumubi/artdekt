# M5 发布形态报告

这份报告确认 artdekt 能按 SPEC §7 M5 的要求打成可安装的包，并在"什么都没配置"的环境里跑通 M4。结论：独立安装包和 npm 包两种形态都打出来了；安装器自检通过；用两种包分别跑完整的 M4 检查，各 17 项全部通过。其中独立安装包是在没有 Node、没有 pnpm、没有代理、全新 `HOME` 的环境里跑的。

提纲：两种包 → 怎么验 → 结果 → 这一轮顺带修的 → 缺点与边界 → 家目录链接问题（已按你的选择 B 修复） → 怎么复跑。

## 1. 两种包

| 形态                                                       | 怎么打                                   | 里面有什么                                                                                                                                                                                                      | 目标机器要什么                    |
| ---------------------------------------------------------- | ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| 独立安装包 `artdekt-v0.18.23-darwin-arm64.tar.gz`（60 MB） | `scripts/release/package-standalone.mjs` | 打包好的 `dist/`、复制进来的官方 Node.js v24.16.0、`build.json`、`licenses/`（`AGPL-3.0-application.txt`、`MIT-skills-and-integrations.txt`、`UPSTREAM-anjian.md`、`Node.js.txt`，以及说明来源的 `README.txt`） | 只要 `dirname`，macOS 上还要 `ps` |
| npm 包 `artdekt-artifacts-0.18.23.tgz`（30 MB）            | `pnpm pack`                              | `dist/`、`bin/artdekt.cjs`、`LICENSE`（AGPL）、`dist/LICENSE-MIT`（CLI 内嵌的 skill 文档的 MIT 许可证）、`README.md`，没有运行时依赖                                                                            | Node.js                           |

SPEC 里"可选 daemon 内置模式"不适用：artdekt 是单进程服务，没有单独的 daemon（M3 的第一条决定）。"无代理时预置二进制"也不需要另做：独立安装包打包时复制本机的 Node，打包和安装都不联网。

## 2. 怎么验

```mermaid
flowchart LR
  A[干净提交 740f982<br/>pnpm build] --> B[独立安装包<br/>package-standalone]
  A --> C[npm 包<br/>pnpm pack]
  B --> D[安装器自检<br/>smoke-standalone-package]
  B --> E[解压 → M4 检查<br/>--clean-env]
  C --> F[npm install --offline<br/>手工执行，无代理变量]
  F --> G[M4 检查]
```

基本步骤：

1. 最开始，在没有未提交改动的工作区构建，CLI 报告 `sha 740f982`、`state: clean`。打包脚本会拒绝不干净的工作区。
2. 接着打独立安装包，并运行仓库自带的安装器自检。自检做的是：在只有 `dirname` 和 `ps` 的 `PATH`、全新 `HOME` 下解压，核对包内 Node 的架构和版本、许可证文件、CLI 的提交号，启动服务、请求状态接口和作品页面，最后停止服务。
3. 然后把独立安装包解压到另一个目录，用 M4 脚本的 `--launcher` 指向包里的 `artdekt`，加 `--clean-env` 跑完整的 M4 检查。`--clean-env` 也就是：`PATH` 里只有 `dirname` 和 `ps`、全新 `HOME`、不带任何代理变量。
4. 最后用 `pnpm pack` 打 npm 包，去掉代理变量后手工执行 `npm install -g --offline` 装到一个临时前缀（这一步不在脚本里，输出是 `added 1 package`），再用装好的 `artdekt` 跑 M4 检查。这次同样加 `--clean-env`，另加 `--with-node`：干净环境的 `PATH` 里只多放一个 `node`，因为 npm 装的启动脚本要用系统的 Node。

## 3. 结果

| 检查                                     | 独立安装包                        | npm 包                                |
| ---------------------------------------- | --------------------------------- | ------------------------------------- |
| 打包                                     | 通过，SHA-256 `6adc5371…ea513cce` | 通过，SHA-256 `a7140bac…cd60d167`     |
| 安装器自检（`PATH` 里没有 Node 和 pnpm） | 通过                              | 不适用                                |
| 离线安装（无代理变量）                   | 解压即可                          | 通过，`added 1 package`               |
| `artdekt version`                        | `740f982`，clean                  | `740f982`，clean                      |
| M4 的 17 项检查                          | 全部通过（`--clean-env`）         | 全部通过（`--clean-env --with-node`） |

证据文件：`reports/m5/standalone/smoke.json`、`reports/m5/npm/smoke.json`。每个文件都记着构建提交号、是否干净环境，以及每一步的 HTTP 状态和退出码。

同一提交下，全量测试 268 文件 / 2205 用例、根目录 hooks 用例 50/50、发布脚本用例 19/19、文档站用例 18/18 全部通过。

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

## 6. 家目录链接问题（已修复，`18da85a`）

是什么问题：CLI 写客户端状态之前，会检查状态目录的每一级上级目录，只要有一级是符号链接就拒绝（`Refusing symlink in client state path`）。家目录或 `ARTDEKT_CLIENT_HOME` 的路径里只要有一段链接（macOS 的 `/var`、Linux 上链到别的盘的 `/home`），`check` 和评论命令就会失败，纯本地使用也一样。

怎么修的（你选的 B）：

1. 先把客户端状态根目录（`ARTDEKT_CLIENT_HOME`，默认 `~/.artdekt/client`）解析成真实路径。通往它的链接是用户自己的环境，予以信任。
2. 再逐级检查根目录下面的每一段，遇到链接就拒绝。
3. 检查改用 `lstat`，原来用的 `existsSync` 会跟随链接，指向不存在目标的悬空链接因此能混过去，写入时就会在别处新建文件。现在悬空链接也会被拒。
4. 不在根目录下面的路径直接拒绝。

用例：`artifacts/test/client-state-paths.test.ts` 的 3 条，分别是：根目录经过链接时可用；根目录里的链接仍被拒；悬空链接被拒且没有在目标处写出文件。第一条和第三条修复前失败、修复后通过。实测：用新包把 `HOME` 放在 `/var/folders/...` 下，`check` 返回 0；M4 脚本也去掉了原先绕开 `/var` 的处理。全分支评审指出，当时 npm 包那次没开干净环境，用的是真实 `HOME`，所以只有独立安装包真正测到了这个修复；在 `740f982` 上两种包都改为在 `/var` 下的全新 `HOME` 里跑，各 17 项通过。

缺点与边界：根目录本身如果被别人换成了链接，现在会被跟随。这和"用户给定路径即信任"是同一个取舍；防的仍是根目录里面被放链接。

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
node scripts/m4-smoke.mjs --launcher /tmp/artdekt-prefix/bin/artdekt --clean-env --with-node --out reports/m5/npm
```
