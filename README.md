# Habitica for Dopame OS

> **当前状态：搭框架。** 原项目已作为子模块固定在 v5.53.1，迁移工作还没开始，现在打出来的包只是一个占位页面。
> 下面「改了什么」「服务」各节写的是计划，标着「计划」的条目还没做；做完一条改一条，并对应到 `patches/` 里的补丁。

把游戏化习惯打卡应用 [Habitica](https://github.com/HabitRPG/habitica) 迁移成 Dopame OS 应用：账号、任务、打卡结算、
奖励、标签、队伍和队伍聊天都在本机运行，数据存在本机的 MongoDB 里。

## 原项目

| | |
|---|---|
| 地址 | https://github.com/HabitRPG/habitica |
| 版本 | `v5.53.1`（提交 `02edf1ae7c298f07d681d2e5817e0fb14852f170`，2026-11-18） |
| 许可证 | 代码 GPL-3.0；为 HabitRPG 设计的美术素材和内容 CC-BY-NC-SA 3.0；来自 Mozilla BrowserQuest 的素材 CC-BY-SA 3.0。原文见 [LICENSE](LICENSE) |

原项目在 `upstream/`（git 子模块，固定在上面的提交）。对它的改动都在 `patches/`，构建时由 `scripts/patches.sh apply` 打上去，不直接改原项目源码。

美术素材（`habitica-images` 子模块、角色和装备图片）是 CC-BY-NC-SA（禁止商用），**不打包进应用**，继续从官方 S3 存储桶加载：
页面向本应用后端请求 `/habitica-assets/…`，后端从 `https://habitica-assets.s3.amazonaws.com/…` 取来原样转给页面，不缓存、不落盘（见补丁 `0011`）；
没网时角色和装备图片显示不出来，核心功能不受影响。客户端自带的界面图（`website/client`）随包带上，授权见 [LICENSE-ASSETS.md](LICENSE-ASSETS.md)；
构建时去掉了没有页面用到的宣传图 `static/merch`（`static/presskit` 有「Press Kit」页在用，保留）。构建客户端时还固定了 `TRUSTED_DOMAINS` 和 `CONTENT_SWITCHOVER_TIME_OFFSET`（见 `scripts/build-upstream.sh`）。

## 改了什么

| 补丁 | 改了什么 | 为什么 | 状态 |
|---|---|---|---|
| — | 控制器加载：`website/server/libs/routes.js` 的 `walkControllers` 扫目录再 `require`，改成静态 `import` 列表 | `acdev build` 把后端打成一个 JS 文件，运行时扫目录找不到源文件 | 计划 |
| `0001-lockfile-git-deps-integrity` | 两个 lock 文件里 git 依赖 `moment-recur`、`vuejs-datepicker` 的 `integrity` 行去掉（`resolved` 里的提交号仍然锁定版本） | 那是 npm 自己打包算的哈希，Bun 从 GitHub 下载的包对不上，安装直接失败 | 完成 |
| `0002-bcryptjs-and-no-heapdump` | `bcrypt` 换成 `bcryptjs`（哈希格式相同，旧密码照样能验）；去掉 `heapdump` 和它的 `SIGUSR2` 处理；`package-lock.json` 同步更新 | `bcrypt` 本身是 N-API 扩展，但它的 `.node` 文件要靠安装脚本（node-pre-gyp 下载或编译）生成，构建用 `--ignore-scripts` 不跑安装脚本，所以装出来用不了；平台（acdev）和比赛项目卡片也都要求换成 `bcryptjs`。`heapdump` 是基于 nan 的 V8 C++ 接口扩展（不是 N-API），同样要安装脚本编译，而且它写的是 V8 堆快照，Bun 用的是 JavaScriptCore，用不上 | 完成 |
| `0003-content-cache-path-from-env` | `content` 缓存目录可由环境变量 `HABITICA_CONTENT_CACHE_PATH` 指定（默认不变），第一次写缓存时创建目录 | 安装目录运行时只读，而生产模式的代码把缓存写进 `upstream/content_cache/` | 完成 |
| `0004-skip-email-without-worker` | 没有配置 `WORKER_REDIS_URL` 时，`sendTxn` 直接返回 `null`，不调用 `worker.sendJob` | 生产模式下 `sendJob` 会因队列不存在而 reject，调用方不 await，每次注册都在后端日志里留一条未处理的 rejection | 完成 |
| `0005-confirm-dialogs` | 客户端 25 处 `window.confirm()` 改为 bootstrap-vue 的 `this.$bvModal.msgBoxConfirm()`（按钮用现有的 `ok` / `cancel` 文案），所在方法改为 `async` | Dopame OS 页面运行时里 `confirm()` 恒返回 `false`，清空已完成待办、用宝石购买、选职业、离开队伍等需要确认的操作会被静默取消 | 完成 |
| `0006-blocker-change-stream-errors` | `models/blocker.js` 的 `watchBlockers()`：变更流出错时记日志，连接恢复后重新打开（并重跑初始查询），不再把错误抛给没人监听的 `'error'` 事件 | MongoDB 停止、主从切换或服务端自己在 SIGTERM 时断开连接，都会让变更流报错；原代码把它转发给无人监听的事件，变成未捕获异常（Node 下进程直接退出），每次关窗口都在后端日志里留下未处理异常 | 完成 |
| `0007-no-google-fonts` | 客户端去掉 Google Fonts：`index.html` 里 Roboto / Roboto Condensed 的样式表链接，`home.vue`、`groupPlans.vue` 里 `@import` 的 Varela Round；字体声明不变，退回系统无衬线字体 | Dopame OS 页面运行时里这些外部字体加载一直不结束（Varela Round 样式表既不触发 load 也不触发 error），首页代码块的预加载等它的 load，首页永远停在加载画面；挂住的请求还会拖住之后对其他站点的请求 | 完成 |
| `0008-hide-unavailable-features` | 客户端隐藏做不了的功能入口：Google / Apple 登录和注册按钮、「忘记密码」（发邮件重置）、设置里的登录方式、用钱买宝石（顶栏宝石计数不再能点，购买宝石弹窗不再挂载，商店里的「购买宝石」按钮）、订阅（用户菜单、设置页签、礼物订阅、订阅提示）、群组计划入口、设置里的邮件和推送通知选项；用手上的宝石买东西和送宝石照旧 | 本应用没有支付、第三方登录、邮件和推送服务（后端的 Google 客户端 ID 只是占位，让原项目能启动），这些入口点了也不会成功 | 完成 |
| `0009-no-loggly-script` | 客户端 `index.html` 去掉 cloudfront.loggly.com 的跟踪脚本 | 不向第三方发数据；外部请求在 Dopame OS 页面运行时里可能一直不结束 | 完成 |
| `0010-external-links` | 「离开 Habitica」对话框点「继续」时，用 `acde:open`（`open({ kind: 'open-link', url })`）把链接交给系统默认浏览器；模块不存在时退回 `window.open()`。应用配置里加了 `openFiles` 能力 | Dopame OS 页面运行时里 `window.open()` 什么也不开、返回 `null`，原来的 `.focus()` 直接报错，外部链接打不开 | 完成 |
| `0011-art-through-backend` | 客户端构建（`vite.config.mjs` 里一个小插件）把产物 JS / CSS 里的 `https://habitica-assets.s3.amazonaws.com/` 换成同源的 `/habitica-assets/`（精灵图 CSS、`sprite.vue`、音效、付款成功和功能介绍页的图）；后端 `src/backend/art-proxy.ts` 把这些路径从 S3 流式转发给页面，不存储 | Dopame OS 页面运行时加载外站图片、CSS 图片和声音的加载器要等服务端关连接才结束响应：带长度或分块的 keep-alive 响应永远加载不完，S3 关连接时又常报「A payload reached EOF, but is not complete」（字节其实收全了）；挂住的加载还占着连接，拖住之后的外站加载。证据见 `docs/superpowers/notes/2026-12-04-runtime-compat.md` | 完成 |
| `0012-no-display-contents` | 设置页每行外层的 `.d-content`（`display: contents`）改成 `display: table-row-group`；管理员封禁表单不再用 `display: contents` 的 `div` 包 `td`，表单本身就是 `<tr>` | Dopame OS 页面运行时不支持 `display: contents`，「设置 › 常规」和「网站数据」的每一行高度都是 0，看不见也点不到；`table-row-group` 在浏览器和运行时里排出来一样 | 完成 |
| `0013-party-members-without-party` | 顶栏收到 `habitica:party-updated`（每次同步、施放群体技能都会发）时，只有用户在队伍里才重新加载队伍成员（和顶栏创建时已有的判断一样） | 不在队伍里的用户点「同步」后，客户端请求 `/api/v4/groups/party/members`，服务端回 404（找不到队伍），控制台出现未处理的 Promise 拒绝；服务端行为不变 | 完成 |
| — | 去掉 `firebase-admin`、`@google-cloud/trace-agent`、支付（Stripe、PayPal、Amazon、Apple/Google 内购）和第三方登录（Facebook、Google、Apple） | 原生扩展加载不了；其余依赖外部账号和密钥，在本机用不上 | 计划 |
| — | `confirm()` 换成页面内对话框（推荐清单统计有 25 处：清除已完成待办、用宝石买外观、选职业、退出队伍等） | Dopame OS 页面里 `confirm()` 恒为 `false`，这些操作会直接被取消 | 计划 |
| — | 注册和登录只走本地账号（用户名、邮箱、密码），不发邮件 | 本机没有邮件服务 | 计划 |
| — | MongoDB 连接地址可配置，连不上时在页面里提示 | MongoDB 由使用者现场安装，见「服务」 | 计划 |
| — | 语言包和 `content` 缓存目录用 `backend.files` 随应用带上；数据写应用数据目录 | 后端打成单文件后按目录读的文件要单独列出；安装目录只读 | 计划 |

## 服务

**随包带的：** 无。

**现场安装的：**

| 服务 | 版本 | 需要的配置 | 连接地址 |
|---|---|---|---|
| MongoDB | 7.0（原项目 `docker-compose.yml` 用的版本） | **单节点副本集**，副本集名 `rs`（建队伍、每日结算用到事务，必须是副本集） | 计划：优先 AF_UNIX `/tmp/mongodb-27017.sock`，否则 `mongodb://127.0.0.1:27017/habitica?replicaSet=rs&directConnection=true`；可在应用里改 |

MongoDB 的许可证（SSPL）不允许随包，所以由使用者自己装好、启动。具体安装和初始化副本集的命令在迁移完成后写进「安装与使用」。

## 核心功能怎么验

编号对应推荐清单里 Habitica 的核心功能。

1. **注册和登录**
   打开应用 → 注册页填用户名、邮箱、密码 → 注册。
   应看到：直接进入任务页，不需要收邮件。退出登录后，用同一用户名和密码登录，回到同一个账号。
2. **任务和结算**
   在任务页分别新建一个习惯、一个每日任务、一个待办 → 勾选这个待办。
   应看到：顶栏的经验和金币增加。完全退出应用再打开，经验、金币和三条任务都还在。
3. **自定义奖励**
   在「奖励」栏新建一个价格为 10 金币的自定义奖励 → 点它兑换。
   应看到：金币减少 10。把金币花到少于 10 后再兑换，兑换失败并有提示，金币不变。
4. **清单子项和标签**
   给一个待办加两条清单子项，并给它加一个新标签 → 在标签筛选里选这个标签。
   应看到：只显示带这个标签的任务。
5. **队伍聊天**
   新建一个队伍 → 在队伍聊天里发一条消息 → 再开一个应用窗口，打开队伍页面。
   应看到：第二个窗口里能看到这条消息。

## 新功能

暂无。

## 总管

**总管能操作：** 计划。按钮、输入框、任务列表项、对话框都给出可读的名字和角色，图标按钮补 `aria-label`。

**总管能调用：** 计划（接口随 acdev 下一个发布版提供）。打算声明的功能：新建任务、完成任务、兑换奖励。

## AI 工具

- Claude Code（模型 Claude Opus 5.5）：阅读原项目代码、搭仓库框架、写补丁和 README。

## 安装与使用

迁移完成后补全。

## 已知问题

- 角色和装备图片从官方外链加载，没网时显示不出来（素材许可证禁止商用，不能打包）。
- 支付、宝石购买、第三方登录、邮件通知已去掉。

## 仓库结构

```
upstream/            原项目（git 子模块，固定在 v5.53.1）
patches/             对原项目的改动，一个补丁一件事（写法见 patches/README.md）
scripts/patches.sh   把补丁打到 upstream/ 上（apply / check / reset）
scripts/build-upstream.sh  bun install 的 postinstall：取原项目、打补丁、装依赖、编译服务端（Babel）、生成语言包、构建前端
scripts/upstream-commit    原项目固定的提交号（没有子模块时按它取代码）
scripts/test-build.sh      从提交的 HEAD 全新克隆，跑两遍 bun install，检查构建结果
src/                 适配层
acde.config.jsonc    应用配置
LICENSE              原项目的许可证
LICENSE-ASSETS.md    随包的界面美术素材的授权（CC-BY-NC-SA 3.0）
```

取代码时带上子模块：

```sh
git clone https://github.com/0x00-Migration/app-habitica-0x7C45.git
cd app-habitica-0x7C45
git submodule update --init   # 不要加 --recursive：原项目里的 habitica-images 是美术素材，不需要
```
