# Habitica for Dopame OS：迁移设计

日期：2026-12-04 · 仓库：`0x00-Migration/app-habitica-0x7C45` · 原项目：HabitRPG/habitica `v5.53.1`（`02edf1ae`）

## 1. 目的和为什么

参加 Star Hunter 迁移赛。Habitica 是推荐清单上的 B 档项目（20 分）。**只有验收评为「优秀」的项目才计分**，「合格」等于 0 分，所以本次的唯一目标是「优秀」。
三个已认领项目（Habitica、Misskey、PeerTube）都要先保底「优秀」；今天只做 Habitica。达到「优秀」后再尝试「总管能操作」（+10）和新功能（每个 +5，最多 +20），那两项不在本文档范围内，但本次设计不能给它们挖坑。

截止：2026-12-10 23:59:59（北京时间），以截止时 main 分支为准；验收时主办方按这一版**重新打包**，不认仓库 CI 打的包。

## 2. 目标

验收在一台干净的 Dopame OS 上进行：只装我们的应用，另外预装卡片「现场安装」列出的 MongoDB（单节点副本集）；能上网。

**G1 核心功能（卡片原文，逐条全过）：**
1. 用用户名、邮箱和密码注册本地账号（不发邮件），退出后能重新登录
2. 新建习惯、每日任务、待办；勾选待办后顶栏的经验和金币增加，关掉应用再打开数值不丢
3. 新建一个 10 金币的自定义奖励并兑换，金币减少 10；金币不够时兑换失败
4. 给待办加清单子项和标签，按标签筛选只显示带这个标签的任务
5. 新建队伍并在队伍聊天里发一条消息；在另一个窗口打开队伍页面能看到这条消息

**G2 「优秀」四条（每条只判过或不过）：**
- **一次装好**：评测 Agent 只照 README 的安装步骤做；需要额外补依赖、改配置文件、手动敲命令，或装完打不开，即不过。
- **数据不丢**：建数据、改设置，完全退出再开，逐项比对；登录状态、任务、数值、设置都要在。
- **跑得稳**：按清单走两遍（第二遍用第一遍的数据），不得出现进程崩溃、白屏、约 10 秒无反应、报错弹窗、未处理的页面报错、后端日志未处理异常。
- **README 说实话**：写清怎么装、怎么用、和原项目的不同、已知问题；写能用的必须真能用。

## 3. 非目标

- 支付、宝石购买（真钱）、订阅、第三方登录（Facebook/Google/Apple）、邮件发送、推送通知、Slack/Loggly/Amplitude 等外部服务。
- 多实例部署、cluster、Redis 限流、GCP trace、heapdump。
- 美术素材离线化（许可证禁止，见约束）。
- 「总管能调用」（acdev 接口尚未发布）。

## 4. 反目标（技术上能跑也算失败）

- 把 CC-BY-NC-SA 美术素材（`habitica-images` 子模块、S3 图片）打进包里。
- 直接改 `upstream/` 源码而不是用补丁；或把补丁打出来的改动提交进子模块。
- 仓库里出现任何密钥（`SESSION_SECRET` 等必须在首次启动时生成，存在应用数据目录）。
- 构建过程修改构建机的全局状态（原项目 `postinstall` 会执行 `git config --global url."https://".insteadOf git://`，必须避免）。
- README 写了没做到的东西。
- MongoDB 没装或没启动时应用崩溃或白屏（必须在页面里说明要装什么、怎么启动）。

## 5. 约束

**平台（acdev 1.2.3，官方推荐版本）：**
- 后端在 Dopame OS 上由 Bun 运行；`listen(port)` 被预加载脚本改成 `$ACDE_APP_SOCKETS/<port>.sock`，页面同源访问。
- 后端环境从零构建：只有 `ACDE_APP_ID`、`ACDE_APP_DATA`、`ACDE_APP_SOCKETS`、`PORT`、`NODE_ENV=production` 和会话的 `HOME`/`PATH`/`LANG`/代理变量。工作目录 = `ACDE_APP_DATA`。
- 安装目录只读：运行时写的东西一律进 `ACDE_APP_DATA`。
- 后端第一个窗口打开时启动，最后一个窗口关闭时 SIGTERM（3 秒后 SIGKILL）；一分钟内崩溃 4 次后不再自动重启。
- 页面没有 Service Worker、`crypto.subtle`（只有 digest）；`confirm()` 恒为 `false`，`prompt()` 恒为 `null`；页面来源 `http://acde.local`；没有地址栏，外部链接要交给系统浏览器。
- Bun 加载不了 V8 接口原生扩展（`bcrypt`、`heapdump` 等）；N-API 扩展可以。
- `acdev build` 打包超过 100 MB 只警告。

**原项目（已查证）：**
- 服务端：Express + Mongoose 8，ES 模块写法，原本开发时靠 `@babel/register`；入口 `website/server/index.js` 顶层 `require('heapdump')`、GCP trace，再按 `ENABLE_CLUSTER` 决定是否 cluster，最后 `require('./server')`。
- 配置：`setupNconf` 依次读 argv、环境变量、`<根>/config.json`；所有键都能用环境变量给。`NODE_ENV=production` 时 `IS_PROD=true`，直接用 `NODE_DB_URI`。
- 控制器由 `website/server/libs/routes.js` 的 `walkControllers` 扫目录再 `require`。
- 按 `__dirname` 定位的目录：`content_cache/`（`libs/content.js`）、`website/client/dist/`（`libs/client.js`、`middlewares/static.js`）、`config.json`、语言包（46 种）。
- **运行时写文件**：生产模式下 `libs/content.js` 把内容缓存 `writeFileSync` 到 `content_cache/`（安装目录）——必须改。
- 前端：Vue 2 + Vite（`website/client`），由 Express 托管，调用同源 `/api/v3`、`/api/v4`；`vite.config.mjs` 构建时读 `config.json`（`BASE_URL` 等）。
- 队伍聊天没有实时推送（无 WebSocket），打开队伍页时拉取——核心功能 5 不需要实时通道。
- Redis 只用于限流（`RATE_LIMITER_ENABLED` 默认 `false`）。
- 原生扩展：`bcrypt`、`heapdump`。
- 构建：`npm install` 的 `postinstall` 跑 `gulp build`（内容缓存、i18n 缓存）并在 `website/client` 里 `npm install`；前端 `npm run build`（`vite build`）。

**MongoDB：** 验收环境预装、单节点副本集（建队伍、每日结算用事务）。卡片要求按可配置地址连接，优先 AF_UNIX（`/tmp/mongodb-27017.sock`），否则 `mongodb://127.0.0.1:27017`。副本集名称未知，不能写死。

**许可证：** 代码 GPL-3.0；美术素材 CC-BY-NC-SA 3.0，继续从官方 S3 外链加载。

## 6. 方案（已选定）

| 方案 | 做法 | 取舍 |
|---|---|---|
| **A. 不打包原服务端（选定）** | `src/server.ts` 是薄入口，按运行时路径动态加载 `upstream/website/server`；原服务端源码、生产依赖 `node_modules`、前端产物、内容缓存、语言包用 `backend.files` 原样带进包，由 Bun 直接运行 | 目录结构不变，`walkControllers` 和 `__dirname` 照常可用，补丁最少；包较大（估计数百 MB，只警告）；acdev 不会替我们检查原项目依赖里的 V8 扩展，要自己把关 |
| B. 整个打成单文件 | acdev 把服务端和全部依赖打成一个 JS | 包小，是平台标准做法；但控制器改静态 import、所有 `__dirname` 路径打补丁，Mongoose/nconf 的动态 require 打包后的行为难以预估 |
| C. 薄入口拉起 Node 子进程 | `spawn('node', ['website/server/index.js'])` | Dopame OS 上不保证有 Node，只能确定有 Bun |

用户选 A。理由：只剩 6 天、三个项目，补丁少 = 出错少，最利于「跑得稳」；包大小不影响验收。

## 7. 设计

### 7.1 仓库结构

```
upstream/              原项目子模块（v5.53.1），不提交任何改动
patches/NNNN-*.patch   对原项目的改动，一个补丁一件事
scripts/patches.sh     apply / check / reset（已有）
scripts/build-upstream.sh  拉取并构建原项目，由 bun install 的 postinstall 触发（见 7.2）
src/server.ts          薄后端入口（见 7.3）
src/setup/             MongoDB 未就绪时的说明页（静态 HTML，由薄入口直接返回）
acde.config.jsonc      entry "/"，backend.entry "src/server.ts"，backend.files 列出原项目产物
README.md, LICENSE
```

### 7.2 构建

`scripts/build-upstream.sh` 按顺序：
1. `scripts/patches.sh apply`（幂等）。
2. 在 `upstream/` 里安装依赖并**跳过原项目的 postinstall**（避免改全局 git 配置），然后显式执行原 postinstall 里有用的步骤：`gulp build`（内容缓存、i18n 缓存）、`website/client` 里安装依赖 + 它自己 postinstall 里需要的部分 + `vite build`。构建前端时用环境变量给 `BASE_URL=http://acde.local`，不生成 `config.json`。
3. 构建完成后去掉开发依赖，让随包的 `node_modules` 只含生产依赖。
4. 确认生产依赖里没有 V8 接口原生扩展（扫描 `node_modules/**/*.node`，对照 N-API 判断），有则构建失败。

**重新打包的方式（用户确认）：** 主办方拿 main 分支直接跑 CI 打包，命令是先 `bun install` 再 `acdev build`，**不会拉 `upstream` 子模块**。所以构建脚本必须在这两条命令里自动触发，并自己取得原项目：

- **触发点**：根 `package.json` 的 `postinstall` 指向 `scripts/build-upstream.sh`，由 `bun install` 运行；`acdev build` 只负责打包后端入口、拷贝 `backend.files`。（备选：`"framework": "script"` 让 `acdev build` 跑 `build` 脚本——仅在 postinstall 行不通时用。）**第一件事用小实验验证**：`bun install --frozen-lockfile` 会运行根项目的 `postinstall`，且 `backend.files` 能原样拷贝 `upstream/node_modules`。
- **取得原项目**：`upstream/` 为空时，脚本先 `git submodule update --init --depth 1 upstream`；若没有 `.git`（比如源码压缩包），按脚本里写死的提交号 `02edf1ae…` 浅克隆。不递归拉 `habitica-images`。
- **只依赖 Bun 和 git**：不假设构建机有 Node/npm。原项目依赖用 Bun 安装（Bun 能读取 `package-lock.json`）；`gulp`、`vite build` 用 `bun --bun` 或 `bunx` 运行。若某一步在 Bun 下确实跑不通，再退回 npm，并在 CI 里加 `actions/setup-node`（主办方跑的就是这份 CI）。
- **幂等、可重入**：已拉取、已打补丁、已构建的步骤再次运行时跳过，本地反复 `bun install` 不会很慢。
- 构建需要联网（npm 仓库、GitHub），CI 环境满足。

### 7.3 运行时：薄入口 `src/server.ts`

启动顺序：
1. **准备数据目录**：`$ACDE_APP_DATA/settings.json`（MongoDB 地址）、`$ACDE_APP_DATA/secrets.json`（首次启动用安全随机数生成 `SESSION_SECRET`、`SESSION_SECRET_KEY`、`SESSION_SECRET_IV` 等原项目必需的密钥，之后复用——否则重启后所有人被登出）、`$ACDE_APP_DATA/content_cache/`。
2. **设置环境变量**交给 nconf：`NODE_ENV=production`、`BASE_URL=http://acde.local`、`PORT`（沿用运行时给的）、`NODE_DB_URI`、`ENABLE_CLUSTER=false`、`RATE_LIMITER_ENABLED=false`、密钥、关掉邮件/支付/分析/第三方登录的开关，以及内容缓存目录（见补丁）。`config.json` 不生成，原项目找不到它时 nconf 只用环境变量（需验证不报错）。
3. **连接 MongoDB**：地址按 `settings.json` → AF_UNIX `/tmp/mongodb-27017.sock` → `mongodb://127.0.0.1:27017` 依次尝试，URI 带 `directConnection=true`，**不写副本集名**。连上后用 `hello` 命令确认它是副本集成员且是主节点。
4. **未就绪时**：不加载原服务端，在同一端口上提供说明页（所有路由都返回它）：缺什么（没装 / 没启动 / 不是副本集）、要装的版本、启动和 `rs.initiate()` 的命令、可填写自定义地址并保存到 `settings.json`、「重试」按钮。重试成功后加载原服务端（同进程内切换，或退出让运行时重启——由实现者选，但不能触发「一分钟 4 次崩溃」的停用）。
5. **就绪后**：用运行时计算的路径 `import()` 原服务端的 `server.js`（不经过 `index.js`，从而跳过 heapdump、GCP trace、cluster），路径要写成打包器不会去跟踪的形式，确保 `acdev build` 不把原服务端打进 bundle。

### 7.4 对原项目的补丁（每条一个补丁，README「改了什么」逐条对应）

| # | 改动 | 原因 |
|---|---|---|
| 1 | 依赖：`bcrypt` → `bcryptjs`（同步更新 `package-lock.json`）；删 `heapdump`。**支付、第三方登录、firebase 等库保留安装、不调用**（实现者的判断，见 7.7）：只有在 Bun 下加载失败的才删，其余靠补丁 4 隐藏入口、让对应路由返回清楚的错误 | V8 扩展 Bun 加载不了；整删要改约 11 个服务端文件和多个支付控制器，补丁量和风险都大 |
| 2 | 内容缓存目录可配置（环境变量），生产模式写到 `ACDE_APP_DATA` | 安装目录只读 |
| 3 | `confirm()` 全部换成页面内确认对话框（推荐清单统计 25 处；实现时以 `grep` 全量为准，同时查 `prompt()`） | `confirm()` 恒为 `false`，操作会被直接取消 |
| 4 | 前端隐藏或移除依赖已删功能的入口（第三方登录按钮、购买宝石/订阅、邮件相关设置） | 点了会报错，违反「跑得稳」「README 说实话」 |
| 5 | 外部链接（帮助、社区、Wiki 等）交给系统浏览器打开 | 应用窗口没有地址栏 |
| 6 | 注册/登录只走本地账号，确认不触发邮件发送（若原代码在注册时发欢迎邮件，未配置时必须静默跳过而不是报错） | 本机没有邮件服务 |

实现中发现的其他必要改动同样一条一个补丁，并补进 README。

### 7.5 验证

- 本地开发需要一个 MongoDB 7 单节点副本集（Kali 上的装法由实现者选，如容器），并用 `acdev dev` 运行。
- 为 5 条核心功能写 `acdev test` 端到端测试（`*.e2e.ts`），按角色和名字选元素；这同时为后续「总管能操作」打基础。
- 手动（或脚本）按「优秀」四条各跑一遍并留证据：干净数据目录首次启动、完全退出再开比对数据、清单走两遍检查日志无未处理异常、MongoDB 未启动时显示说明页。
- 每次推送前 `acdev check` + `acdev build`，CI 必须绿。

### 7.7 审阅后补充（标注「实现者的判断」的是我定的，可改）

- **MongoDB 未就绪路径**（实现者的判断）：验收环境按卡片是预装好的单节点副本集，README 里 MongoDB 的安装步骤明确标为「验收环境已预装，可跳过」，避免评测者重复 `rs.initiate()`。另外：若连上的 mongod 是以 `--replSet` 启动但尚未初始化，应用**自动执行** `replSetInitiate`（不让用户敲命令）；设置里允许填写**完整连接 URI**，以覆盖需要用户名密码的情况。
- **第三方库**（实现者的判断）：见补丁 1，只删 Bun 加载不了的。实现时逐个验证原生扩展：`bcrypt`、`heapdump`，以及传递依赖里的 `farmhash`、`msgpackr-extract` 等（扫 `*.node`，判断是否 N-API）。
- **启动文件**：生产环境原本跑 `website/transpiled-babel`（gulp 构建产物，仓库里没有）。本方案由 Bun 直接运行 ES 源码，不经 babel；跳过 `index.js` 后，薄入口必须**先调用 `setupNconf()`** 再加载 `server.js`。
- **`moment-recur`** 依赖写的是 `git://` 地址，这正是原 `postinstall` 改全局 git 配置的原因；构建脚本改用只作用于本次命令的配置（如 `git -c url."https://".insteadOf=git://` 或环境变量 `GIT_CONFIG_*`），不碰全局。
- **第二个窗口**：`acde.config.jsonc` 设 `"multiple": true`，核心功能 5 需要两个窗口。
- **外部链接**：平台文档说外部链接本来就交给浏览器打开；补丁 5 先验证，确实需要才做。
- **`backend.files` 带 `upstream/node_modules`**：是否原样拷贝（符号链接、`.bin`）要在 7.2 的小实验里一起验证。
- **README** 目前仍写着副本集名 `rs` 和静态 import 方案，实现时按本设计更新。

### 7.6 README

按指南模板更新：原项目、改了什么（逐补丁）、服务（MongoDB 现场安装：版本 7.0、单节点副本集、连接地址规则和如何修改）、核心功能怎么验、新功能（暂无）、总管、AI 工具；外加「安装与使用」（含 MongoDB 安装与 `rs.initiate()` 步骤）和「已知问题」（离线时没有角色图片；已去掉的功能）。

## 8. 留给实现者决定

- 确认对话框的具体实现（全局组件 + Promise 接口等）。
- 薄入口在 MongoDB 就绪后是同进程切换还是退出重启。
- 本地 MongoDB 的安装方式。
- 密钥的具体清单（以原项目实际读取的键为准）。
- 补丁的拆分粒度（遵守「一个补丁一件事」）。
