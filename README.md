# Habitica for Dopame OS

把游戏化习惯打卡应用 [Habitica](https://github.com/HabitRPG/habitica) 迁移成 Dopame OS 应用：账号、任务、打卡结算、
奖励、标签、队伍和队伍聊天都在本机运行，数据存在本机的 MongoDB 里。原项目的服务端和前端基本原样运行，
改动都是 `patches/` 里的补丁，外加一层很薄的后端入口（`src/`）。

## 原项目

| | |
|---|---|
| 地址 | https://github.com/HabitRPG/habitica |
| 版本 | `v5.53.1`（提交 `02edf1ae7c298f07d681d2e5817e0fb14852f170`，2026-11-18） |
| 许可证 | 代码 GPL-3.0；为 HabitRPG 设计的美术素材和内容 CC-BY-NC-SA 3.0；来自 Mozilla BrowserQuest 的素材 CC-BY-SA 3.0。原文见 [LICENSE](LICENSE) |

原项目在 `upstream/`（git 子模块，固定在上面的提交）。对它的改动都在 `patches/`，构建时由 `scripts/patches.sh apply` 打上去，不直接改原项目源码。
本仓库的代码（补丁、`src/`、脚本）同样是 GPL-3.0。

美术素材的授权见 [LICENSE-ASSETS.md](LICENSE-ASSETS.md)：
- 客户端自带的界面图（`website/client` 构建产物）随包带上，CC-BY-NC-SA 3.0，禁止商用。
- 角色和装备图片（`habitica-images`）**不打包进应用**：页面向本应用后端请求 `/habitica-assets/…`，后端从
  `https://habitica-assets.s3.amazonaws.com/…` 取来原样转给页面，不缓存、不落盘（补丁 `0011` 和 `src/backend/art-proxy.ts`）。

## 改了什么

### 对原项目的补丁（`patches/`，每个补丁的提交说明里有详细原因）

「页面运行时」指 Dopame OS 的页面运行时（在 acdev 1.2.3 / `acde/1.1.1` 里复现，复现方法见
`docs/superpowers/notes/2026-12-04-runtime-compat.md`）。

**构建**

| 补丁 | 改了什么 | 为什么 |
|---|---|---|
| `0001-lockfile-git-deps-integrity` | 两个 lock 文件里 git 依赖 `moment-recur`、`vuejs-datepicker` 的 `integrity` 行去掉（`resolved` 里的提交号仍锁定版本） | 那是 npm 自己打包算的哈希，Bun 从 GitHub 下载的包对不上，安装失败 |
| `0002-bcryptjs-and-no-heapdump` | `bcrypt` 换成 `bcryptjs`（哈希格式相同，旧密码照样能验）；去掉 `heapdump` 和它的 `SIGUSR2` 处理 | 构建不跑依赖的安装脚本，`bcrypt` 的 `.node` 文件生成不了；`heapdump` 是 V8 接口扩展，Bun 加载不了 |

**服务端**

| 补丁 | 改了什么 | 为什么 |
|---|---|---|
| `0003-content-cache-path-from-env` | `content` 缓存目录可由环境变量 `HABITICA_CONTENT_CACHE_PATH` 指定，第一次写时创建 | 安装目录运行时只读，原代码把缓存写进 `upstream/content_cache/`；现在写到应用数据目录 |
| `0004-skip-email-without-worker` | 没配 `WORKER_REDIS_URL` 时 `sendTxn` 直接返回 `null`，不发邮件 | 否则每次注册都在后端日志留一条未处理的 Promise 拒绝 |
| `0006-blocker-change-stream-errors` | `watchBlockers()` 的变更流出错时记日志，连接恢复后重新打开 | 原代码把错误转给没人监听的 `'error'` 事件，MongoDB 一停或关窗口时就成了未捕获异常 |

**客户端：去掉做不了的功能和外部服务**

| 补丁 | 改了什么 | 为什么 |
|---|---|---|
| `0008-hide-unavailable-features` | 隐藏 Google / Apple 登录和注册、「忘记密码」、设置里的登录方式、用钱买宝石、订阅、礼物订阅、群组计划、邮件和推送通知设置；用已有的宝石买东西、送宝石照旧 | 本应用没有支付、第三方登录、邮件和推送服务，这些入口点了也不会成功 |
| `0009-no-loggly-script` | `index.html` 去掉 cloudfront.loggly.com 的跟踪脚本 | 不向第三方发数据；外部请求在页面运行时里可能一直挂着 |
| `0023-no-stripe-script` | 不再加载 Stripe 的支付脚本（`libs/payments.js` 的 `setup()` 什么也不做） | 没有可付款的入口（见 `0008`），这个脚本只会让每个页面都连第三方；在 Dopame OS 虚拟机里它隐藏的 iframe 还会在日志里留下「unhandled rejection」 |

**页面运行时的兼容处理**

| 补丁 | 改了什么 | 为什么 |
|---|---|---|
| `0005-confirm-dialogs` | 25 处 `window.confirm()` 换成 bootstrap-vue 的 `msgBoxConfirm()` 页面内确认框 | 页面运行时里 `confirm()` 恒为 `false`，清除已完成待办、选职业、离开队伍等操作被静默取消 |
| `0007-no-google-fonts` | 去掉 Google Fonts（Roboto、Varela Round），退回系统无衬线字体 | 这些外部样式表在页面运行时里一直加载不完，首页停在加载画面 |
| `0010-external-links` | 「离开 Habitica」对话框点「继续」时用 `acde:open`（`open-link`）交给系统默认浏览器，没有这个模块时退回 `window.open()`；配置里加 `openFiles` 能力 | 页面运行时里 `window.open()` 返回 `null`，原代码直接报错，外部链接打不开 |
| `0011-art-through-backend` | 构建时把产物里的 `https://habitica-assets.s3.amazonaws.com/` 换成同源的 `/habitica-assets/`，由后端转发 | 页面运行时加载外站图片 / CSS 图片 / 声音的加载器只在服务端关连接时才结束响应：keep-alive 时永远加载不完，S3 关连接时又常报「A payload reached EOF, but is not complete」；同源加载没有这个问题 |
| `0012-no-display-contents` | 设置页每行外层的 `display: contents` 改成 `display: table-row-group`；管理员封禁表单直接是 `<tr>` | 页面运行时不支持 `display: contents`，「设置 › 常规」等页每一行高度为 0 |
| `0015-modal-fixed-wrapper` | bootstrap-vue 对话框外层 0×0 的 `position: absolute` 包装改成 `position: fixed` | 页面运行时不画 0×0 定位盒子里的 fixed 元素：所有对话框打开了却看不见，页面像卡死 |
| `0016-intro-tooltip-visible` | 引导教程（intro.js）的提示层改为可见但不接收点击 | 页面运行时不画 hidden 元素里的 visible 子元素，第一次进任务页、队伍页只剩一层遮罩挡住页面 |
| `0017-enter-keypress` | 只在页面运行时里（UA 含 `acde/`）：回车的 `keydown` 之后补发 `keypress` | 页面运行时按回车不发 `keypress`，38 处 `@keypress.enter`（快速添加任务、清单、标签……）都没反应 |
| `0018-implicit-submission` | 只在页面运行时里：HTML 标准规定不提交的两种情况下，回车不再提交表单 | 页面运行时照样提交，编辑任务时在「New checklist item」里回车会直接保存并关掉对话框 |
| `0019-logout-without-redirect` | 退出登录先用请求访问 `/logout-server`，再自己跳到 `/` 或 `/login` | 页面运行时跟随重定向却保留原地址，每次退出都显示「页面找不到」 |

**原项目自己的问题（端到端测试里发现）**

| 补丁 | 改了什么 | 为什么 |
|---|---|---|
| `0013-party-members-without-party` | 只有用户在队伍里时才重新加载队伍成员 | 不在队伍里的用户点「同步」，服务端回 404，控制台出现未处理的 Promise 拒绝 |
| `0020-welcomed-after-sync` | 形象设置点「Finish」后，等「已欢迎」标记存好再重新加载一次用户数据 | 并发的用户数据同步把「未欢迎」写回本地，形象设置会重新弹出且没有 Finish 按钮 |
| `0021-completed-todos-after-sync` | 整份重新加载任务后，如果已完成的待办加载过，就再加载一次 | 否则点「同步」后「Complete」列表变空 |

**总管能调用的动作**

| 补丁 | 改了什么 | 为什么 |
|---|---|---|
| `0022-task-actions` | 新文件 `libs/acdeActions.js`：配置里声明的 8 个动作的处理函数，用窗口里已登录用户的身份调原项目接口，做完刷新窗口数据；`main.js` 用 `acde:actions` 注册（模块名放在变量里，浏览器里什么也不注册） | 让 Dopame 的总管能列 / 建 / 结算 / 删任务、兑换奖励、读写队伍聊天（见「总管」） |

**无障碍**

| 补丁 | 改了什么 | 为什么 |
|---|---|---|
| `0014-accessible-names` | 核心流程的控件补上角色和名字：待办 / 每日任务勾选框（带 `aria-checked`）、奖励兑换按钮（「<名字>, <价格> Gold」）、生命 / 经验 / 法力条（`progressbar`）、顶栏金币（`status`「Gold」）、「Delete Completed」、各栏筛选、形象设置的 Prev / Next / Finish、通知里的 Accept / Reject | 读屏和按角色、名字操作界面（总管、端到端测试）都要靠这些名字 |

### 适配层（`src/`，不是补丁）

- **薄后端入口 `src/server.ts`**：首次启动在应用数据目录生成 `secrets.json`（会话密钥，之后复用，所以重启后不掉登录）；
  按「服务」一节的顺序找 MongoDB；把原项目需要的配置用环境变量交给它（`src/backend/env.ts`：关掉邮件队列、支付、分析、
  第三方登录、限流、cluster；Google 登录只给占位 ID，原项目没有它启动不了）；然后在同一进程里加载原项目 Babel 构建出来的
  `website/transpiled-babel/server.js`（不经过 `index.js`，所以没有 heapdump、GCP trace、cluster）。
- **启动页**（`src/backend/starting-page.ts`）：后端一启动就先监听，给窗口一张「Habitica 正在启动…」的小页面（也回答总管的动作，
  见「总管」），然后才加载原项目
  的服务端（在 Dopame OS 虚拟机里这一步会把进程卡住约 7 秒）。原因：Dopame OS 上窗口要等后端第一次应答才出现，以前每次打开窗口
  都是约 10 秒什么也看不到；现在约 1 秒就出现启动页。启动页每 0.5 秒问一次后端，Habitica（或设置页）一应答就用
  `location.replace()` 重新载入（不用 `location.reload()`：在 Dopame OS 上刷新会重启这个窗口的后端）。
- **MongoDB 设置页**（`src/setup/index.html`、`src/backend/setup-page.ts`）：找不到能用的 MongoDB 时，所有页面请求都返回这页：
  说明缺什么（连不上 / 不是副本集 / 不是主节点 / 登录被拒）、怎么启动，可以填完整的连接地址并「重试」；成功后地址存进
  `settings.json`，Habitica 在同一进程同一端口启动，不用重启。页面每 3 秒自己重试一次，所以把 mongod 启动起来就够了。
  在 Dopame OS 的沙箱里（后端只看得到 `lo`）还会说明沙箱连不到系统的 MongoDB，并给出带本机数据目录路径的 mongod 启动命令
  （见「服务」）。
- **连接中断提示**（`src/backend/offline-page.ts`）：运行中 MongoDB 断了，新打开的窗口显示「Habitica 暂时连不上 MongoDB」，
  每 5 秒自动重试，恢复后自己回到 Habitica；接口请求照常交给原项目（它会报错，见「已知问题」）。原项目连 MongoDB 时
  `serverSelectionTimeoutMS` 设为 5 秒（驱动默认 30 秒），出错提示约 5 秒出现，而不是页面 30 秒没反应。
- **美术代理**（`src/backend/art-proxy.ts`）：`/habitica-assets/<路径>` 从 S3 流式转发（只允许 GET / HEAD 和普通对象路径，
  不跟随重定向，30 秒超时），不缓存、不落盘。原因是上面补丁 `0011` 说的页面运行时外站加载器的问题。
- **关机**（`src/backend/shutdown.ts`）：收到 SIGTERM / SIGINT（Dopame OS 上是这个窗口关闭或整页刷新时，开发机上是最后一个窗口关闭时）先让进行中的请求最多 2 秒内完成，再断开
  MongoDB，总共不超过 2.7 秒（运行时 3 秒后 SIGKILL）；原项目自己的 SIGTERM 处理换成这个。未处理的异常只记日志、不退出进程，
  避免触发运行时「一分钟崩溃 4 次就不再重启」。

### 构建步骤（`scripts/build-upstream.sh`，由 `bun install` 的 `postinstall` 运行）

- `upstream/` 为空时自己取原项目（`git submodule update --init --depth 1`，没有 `.git` 时按 `scripts/upstream-commit` 浅克隆），
  不拉 `habitica-images`；`git://` 地址只对本次命令改成 `https://`，不改全局 git 配置（原项目的 `postinstall` 会改，这里不跑它）。
- 打补丁，用 Bun 装依赖（`--ignore-scripts`），`gulp build:babel` 编译服务端，`gulp cache:i18n` 生成语言包，`vite build` 构建前端，
  最后只留生产依赖；检查 `node_modules` 里每个 `.node` 都在白名单里且是 N-API（Bun 能加载）。只用 Bun 和 git，不需要 Node。
- 构建前端时固定 `TRUSTED_DOMAINS=http://acde.local`（不设时变成字符串 `undefined`，登录后的页面报「Invalid URL」不渲染）和
  `CONTENT_SWITCHOVER_TIME_OFFSET=0`（不设时变成 `NaN`，商店是空的）。
- 去掉没有页面用到的宣传图 `static/merch`（构建产物一旦引用它就构建失败）；`static/presskit` 有页脚「Press Kit」页在用，保留。
- `content` 缓存不在构建时生成（164 MB），运行时生成在应用数据目录。
- 输入（补丁、脚本、提交号、Bun 版本）没变时整步跳过，再次 `bun install` 几乎不花时间。

## 服务

**随包带的：** 无。

**现场安装的：**

| 服务 | 版本 | 需要的配置 | 连接地址 |
|---|---|---|---|
| MongoDB | 7.0（原项目 `docker-compose.yml` 用的版本） | **单节点副本集**（建队伍、每日结算用事务）；副本集名随意，应用不写死；**在 Dopame OS 上 mongod 要加 `--unixSocketPrefix <应用数据目录>`**（见下） | 依次尝试：`settings.json` 里保存的地址 → `<应用数据目录>/mongodb-27017.sock` → `/tmp/mongodb-27017.sock` → `127.0.0.1:27017`；数据库 `habitica` |

MongoDB 的许可证（SSPL）不允许随包，所以由使用者自己装好、启动。

**在 Dopame OS 上（必读）：** 每个应用窗口的后端运行在自己的沙箱里：自己的网络命名空间（只有 `lo`）、自己的 `/tmp`。
所以即使系统里 mongod 正在运行，Habitica 也连不到 `127.0.0.1:27017` 和 `/tmp/mongodb-27017.sock`。沙箱里能看到的是本应用的
数据目录，路径和沙箱外一样：`~/.local/share/acde/apps/habitica`（运行时给的 `ACDE_APP_DATA`）。让 mongod 把它的 Unix 套接字
建在这个目录里，Habitica 就能连上（在 Dopame OS 虚拟机里实测）。也就是比平常多一个参数 `--unixSocketPrefix`，而且 mongod 要用
登录桌面的同一个用户运行（套接字默认只允许这个用户连，目录也只有这个用户能写）：

```sh
mkdir -p ~/mongo-data ~/.local/share/acde/apps/habitica
mongod --replSet rs --dbpath ~/mongo-data --bind_ip 127.0.0.1 --port 27017 \
  --unixSocketPrefix ~/.local/share/acde/apps/habitica
```

已经有 mongod 在运行（例如预装的系统服务）：先停掉它（`pkill -x mongod` 或 `sudo systemctl stop mongod`，否则 27017 端口被占），
再按上面的命令以桌面用户启动，用新的 `~/mongo-data`（不要拿系统服务的数据目录来用，它属于服务的用户）；原来那个 mongod 本来就是
桌面用户自己启动的，才可以把 `--dbpath` 换成它原来的目录、沿用原来的数据。没找到 MongoDB 时窗口里的设置页会显示算好的路径和
同一条命令，并且每 3 秒自己重试，mongod 一起来就自己进入 Habitica。
配置里也声明了 `backend.localPorts: [27017]`（Dopame OS 支持把沙箱里的 127.0.0.1:27017 转到系统的 27017），但比赛用的
acdev 1.2.3-ces.7 的 `acdev build` 不把这个字段写进包的清单，所以现在只能走数据目录里的套接字。

**连接规则**（`src/backend/mongo.ts`）：
- 默认地址是 `mongodb://<应用数据目录，百分号编码>%2Fmongodb-27017.sock/habitica?directConnection=true`、
  `mongodb://%2Ftmp%2Fmongodb-27017.sock/habitica?directConnection=true` 和
  `mongodb://127.0.0.1:27017/habitica?directConnection=true`。单主机地址没写 `directConnection` 或 `replicaSet` 时自动加
  `directConnection=true`（否则驱动会去连副本集配置里的主机名，比如 docker 容器名，本机解析不了）；没写数据库名时用 `habitica`。
- 连上后用 `hello` 确认它是副本集成员、是主节点、有权限访问这个数据库，才启动 Habitica。
- 以 `--replSet` 启动但还没初始化的 MongoDB，应用会自动初始化成单节点副本集（副本集名和端口从它的启动参数读，成员
  `127.0.0.1:<端口>`），不用手动 `rs.initiate()`。

**怎么改地址：** 找不到能用的 MongoDB 时窗口里是设置页，在那里填完整连接地址（可带用户名密码，例如
`mongodb://user:password@127.0.0.1:27017/habitica?authSource=admin`）点「重试」，能连上才保存。已经连上一个能用的
MongoDB 时不会出现设置页；这时要换地址，得关掉应用，编辑应用数据目录里的 `settings.json`（`{ "mongoUri": "…" }`）再打开。

## 核心功能怎么验

编号对应推荐清单里 Habitica 的核心功能。

1. **注册和登录**
   打开应用 → 首页的注册框填用户名、邮箱、密码 → 注册。
   应看到：直接进入（先是形象设置和引导，点完后到任务页），不需要收邮件。退出登录后，用同一用户名和密码登录，回到同一个账号。
2. **任务和结算**
   在任务页分别新建一个习惯、一个每日任务、一个待办 → 勾选这个待办。
   应看到：顶栏的经验和金币增加。完全退出应用再打开，经验、金币和三条任务都还在。
3. **自定义奖励**
   在「奖励」栏新建一个价格为 10 金币的自定义奖励 → 点它兑换。
   应看到：金币减少 10。金币少于 10 时再兑换，兑换失败并有提示，金币不变。
4. **清单子项和标签**
   给一个待办加两条清单子项，并给它加一个新标签 → 在标签筛选里选这个标签。
   应看到：只显示带这个标签的任务。
5. **队伍聊天**
   新建一个队伍 → 在队伍聊天里发一条消息 → 再开一个应用窗口，打开队伍页面。
   应看到：第二个窗口里能看到这条消息。

**自动验证：** `e2e/core.e2e.ts` 有 9 个测试，在真实的页面运行时里操作界面，控件只按角色和名字找：

| 测试 | 对应 |
|---|---|
| `registers a local account without email and logs back in` | 1 |
| `registering a taken username shows an error` | 1（用户名被占用时有提示） |
| `completing a todo raises exp and gold and survives restart` | 2 |
| `custom reward costs 10 gold and fails when short` | 3 |
| `checklist and tag filter` | 4 |
| `party chat visible from a second window` | 5 |
| `clear completed todos asks and clears` | 补丁 `0005` 的确认框、`0021` |
| `a party invitation is accepted from the notifications` | 按用户名邀请入队，从通知里接受 |
| `choosing a class at level 10` | 10 级选职业（确认框） |

运行：

```sh
bun install                  # 第一次会构建原项目，见「安装与使用」
scripts/dev-mongo.sh up      # 开发用的 MongoDB 7.0 单节点副本集（docker，副本集名 rs，监听 127.0.0.1:27017）
acdev test                   # 跑 e2e/ 下的测试（quality/ 下的稳定性测试平时跳过）
bun test                     # 适配层和补丁的单元测试（会重建开发用的 MongoDB 容器，别和 e2e 同时跑）
```

每个测试自己启动应用（带一个空桌面，存储放在测试的临时 HOME 下），所以能开第二个窗口，也能整个关掉再打开；原因写在
`e2e/helpers.ts` 开头。失败时设 `HABITICA_E2E_EVIDENCE=<目录>` 可以留下截图、语义树和后端日志。

同一个文件里另有 2 个测试，按总管的方式调动作并在窗口里核对（见「总管」）。都放在 `e2e/core.e2e.ts` 一个文件里：`acdev test`
会同时跑多个文件，同一个项目的两个文件同时重建 acdev dev 的副本会弄坏彼此的会话。

**稳定性检查：** `scripts/quality-check.sh`（约 15 分钟，需要 docker）把 `e2e/` 的 11 个测试连跑两遍（第二遍用第一遍留下的同一个
数据库），每遍之后在所有应用会话的后端日志里找 `unhandled` / `uncaught` / `Error:`、在页面日志里找页面报错，有就失败；再跑
`quality/stability.e2e.ts`：全新的数据目录直接进 Habitica（不出现设置页）；建一个待办、改显示名 → 完全退出 → 再打开，两样都在；
关掉最后一个窗口后端正常退出，再打开照常；运行中停掉 MongoDB 再启动：出错提示、新窗口的中断提示、恢复后同一个后端进程照常工作。
最近一次结果和截图在 `docs/superpowers/notes/quality-evidence.md`。

## 新功能

暂无。

## 总管

**总管能操作：** 部分。补丁 `0014` 给核心流程里原来没有名字的控件补了角色和名字，端到端测试只靠角色和名字操作就能走完上面
五项核心功能；核心流程以外的界面没有逐个检查过。

**总管能调用：** 8 个动作（`acde.config.jsonc` 的 `actions`）。由窗口里的页面回答（补丁 `0022`：
`website/client/src/libs/acdeActions.js`，在 `main.js` 里用 `acde:actions` 注册），用的是原项目自己的接口、以窗口里已登录的
用户身份（不另做认证）；做完会刷新这个窗口的用户和任务数据，界面上马上看得到变化。

| 动作 | 参数（`*` 必填） | 做什么 |
|---|---|---|
| `get_stats`（只读） | — | 登录的是谁：用户名、显示名、等级、职业、生命 / 经验 / 法力 / 金币、是否在队伍里 |
| `list_tasks`（只读） | `type`（habit/daily/todo/reward）、`includeCompleted` | 列任务：id、名字、难度、是否完成、清单项数，奖励带价格 |
| `create_task` | `type*`、`text*`、`notes`、`difficulty`（trivial/easy/medium/hard，默认 easy）、`cost`（奖励的价格，默认 10） | 新建习惯 / 每日任务 / 待办 / 自定义奖励，返回带 id 的任务 |
| `score_task` | `task*`（id 或完整名字，大小写不限）、`direction`（up/down，默认 up） | 勾掉待办、完成每日任务、给习惯加分（down：取消勾选 / 习惯减分）；返回结算后的金币、经验、生命、法力、等级；已经勾掉的再 up（或没勾的 down）答 `invalid`，不去调接口 |
| `buy_reward` | `reward*`（id 或完整名字） | 花金币兑换自定义奖励；先查金币，不够答 `not_enough_gold`，什么也不扣 |
| `read_party_chat`（只读） | `limit` | 读队伍聊天，最新在前 |
| `post_party_chat` | `message*` | 以登录用户在队伍聊天里发言 |
| `delete_task`（`destructive`） | `task*`（id 或完整名字） | 删除任务，不能撤销 |

出错时的 `code`：没人登录 `signed_out`；参数不对 `invalid`；找不到任务 `not_found`；名字对上多个任务 `ambiguous`（这时要传 id）；
金币不够 `not_enough_gold`；不在队伍里 `no_party`；窗口里是 MongoDB 设置页或连接中断提示页时 `habitica_not_running`；
后端没应答 `unavailable`；原项目接口的其他错误 `failed`（带原项目的提示文字；原项目有些不是登录问题的拒绝也用 401，
例如刷屏的聊天，只有「缺少登录信息」「凭据无效」才算 `signed_out`）。

动作由打开的窗口回答。没有窗口时运行时先打开一个：窗口里先是启动页，启动页也注册了同样的处理函数（后端把 `acdeActions.js`
的源码内联进启动页），等 Habitica 起来后直接调接口回答，回答完才进入 Habitica；所以冷启动的调用也能在运行时等处理函数的
10 秒内答上（Dopame OS 虚拟机里实测，见下）。

**大总管怎么批：** 每次调用都有审计记录。本应用是第三方包，声明的动作按规则 33 自动放行（`risk_kind: risky`，留档不问人，
答案带 `untrusted: true`；`readOnly` 注记对第三方包不降级）。标了 `destructive` 的 `delete_task` 按规则 34 转**本人确认**
（`waiting_human`）：系统确认页上出现「替 acdev 发起的请求 … habitica / delete_task / destructive」和「拒绝」「允许」，人点了
「允许」才执行。

**在哪验证的：** ①单元测试 `test/actions.test.ts`（参数校验、每个动作调的接口和答案、错误码、声明和实现一致）和
`test/starting-page.test.ts`（启动页上的处理函数等 Habitica 起来再答）；②端到端 `e2e/core.e2e.ts` 最后两个测试（按代理的方式调每个动作，
在窗口里核对效果，含未登录、坏参数、金币不够；随 `scripts/quality-check.sh` 连跑两遍）；③Dopame OS 虚拟机（`acdev action
habitica <动作> --session vm`）：8 个动作逐个调，结果在窗口里可见（新任务、打卡后的金币 / 经验提示）；已完成的再打卡和金币不够都只回答错误、窗口里
不弹红色报错；退出登录后 `signed_out`；没有窗口时的冷启动（约 9 秒答上）；MongoDB 停着时的冷启动答 `habitica_not_running`，
窗口进入设置页；`delete_task` 出现系统确认页（这一步要人点「允许」，测试时没有替人点）。

## AI 工具

- Claude Code（模型 Claude Opus 5.5）：阅读原项目代码、找页面运行时的问题并写复现、写补丁、适配层、构建脚本、测试和 README。

## 安装与使用

**需要：** Bun 1.4.5（`package.json` 的 `packageManager`）、git、acdev 1.2.3-ces.7（比赛用的版本；开发时用 1.2.3，两个版本都跑过完整质量检查）、能上网（构建时下载原项目和依赖）。不需要 Node。

**构建和安装：**

```sh
git clone https://github.com/0x00-Migration/app-habitica-0x7C45.git
cd app-habitica-0x7C45
bun install                  # postinstall 取原项目、打补丁、装依赖、构建前后端；本机全新克隆、空 Bun 缓存时约 7～8 分钟
acdev build                  # 打包到 .acde/（约 350 MB，其中后端 260 MB；acdev 对超过 100 MB 只给警告）
acdev install                # 安装（会先再 build 一次）
```

不需要先拉子模块：`upstream/` 为空时构建脚本自己取。要手动取的话用 `git submodule update --init`，不要加 `--recursive`
（原项目里的 `habitica-images` 是美术素材，不需要）。

**MongoDB：** 需要 MongoDB 7.0，以副本集方式运行。**在 Dopame OS 上**（即使已经预装）按「服务」一节启动 mongod：多加
`--unixSocketPrefix ~/.local/share/acde/apps/habitica`，以桌面用户运行；不加这个参数，应用的沙箱连不到它，窗口里会是设置页。
不在沙箱里运行时（开发机、`acdev dev`）任选一种：

```sh
# docker
docker run -d --name mongo -p 127.0.0.1:27017:27017 -v mongo-data:/data/db mongo:7.0 --replSet rs
# 或直接运行 mongod（数据目录自选）
mkdir -p ~/mongo-data && mongod --replSet rs --dbpath ~/mongo-data --bind_ip 127.0.0.1 --port 27017
```

不用手动初始化副本集：应用第一次连上时会自动初始化（想手动做：
`mongosh --eval 'rs.initiate({ _id: "rs", members: [{ _id: 0, host: "127.0.0.1:27017" }] })'`）。副本集名 `rs` 只是例子。

**第一次打开：** 在桌面上打开 Habitica。窗口先显示「Habitica 正在启动…」（Dopame OS 上约 8 秒，见「已知问题」）。找到能用的
MongoDB 时随后出现 Habitica 首页，在首页的注册框注册；找不到时出现「Habitica 还不能启动：需要 MongoDB」设置页，照页面上的说明
启动 MongoDB（页面每 3 秒自己重试）或填地址后点「重试」，成功后页面自己进入 Habitica。

**数据放在哪：** 账号、任务等都在 MongoDB 的 `habitica` 数据库里。应用数据目录（运行时给的 `ACDE_APP_DATA`）里有
`secrets.json`（会话密钥，删掉会让所有人重新登录）、`settings.json`（自定义 MongoDB 地址）和 `content_cache/`（运行时生成的
内容缓存）。

**多个窗口：** 可以同时开多个窗口（`multiple: true`）。在 Dopame OS 上每个窗口有自己的后端（`lifetime: "app"` 只在开发机的会话里
生效），也就是两个窗口是两个 Habitica 服务端，用同一个数据目录和同一个 MongoDB。这本来就是原项目线上的跑法（多个进程共用一个
数据库；每日结算在用户自己的请求里做，用用户文档上的标记防止重复），所以保留多窗口。Dopame OS 虚拟机里实测：两个窗口同时开着，
第二个窗口看得到第一个窗口发的队伍聊天，日志里没有报错。每个后端约占 270 MB 内存。

## 已知问题

- **没有付费功能：** 不能用钱买宝石，没有订阅、礼物订阅、群组计划（入口都已隐藏）。手上已有的宝石照常能用。
- **没有第三方登录：** Google / Apple 登录和注册按钮已隐藏，只能用用户名（或邮箱）和密码。
- **不发任何邮件：** 「忘记密码」入口已隐藏，**忘了密码没有办法找回**；按邮箱地址邀请别人入队、「报告问题」页面上显示成功，
  但实际什么也没发出（补丁 `0004`）。按用户名邀请站内用户照常（通知里能接受）。
- **没有推送通知**，设置里的邮件和推送通知选项已去掉。
- **角色和装备图片要联网：** 它们从 Habitica 官方的 S3 存储桶经本应用后端转发，后端不缓存，每张图约 1～5 秒（取决于网络）。
  没网时角色、装备、宠物、奖励卡片的图片是空白，功能本身不受影响。
- **运行中 MongoDB 停了：** 已打开的页面上每个操作约 5 秒后出现 Habitica 自己的红色提示「An unexpected error occurred.」，
  这期间的改动没有存下来（页面上可能先显示了，点「同步」后消失）；页面控制台每次记一条请求失败（`AxiosError … 500`），
  后端日志记原项目的请求错误。这时新开的窗口显示「暂时连不上 MongoDB」提示页（Dopame OS 上新窗口有自己的新后端，显示的是
  MongoDB 设置页）。MongoDB 恢复后不用重启应用：已打开的窗口照常工作，提示页 / 设置页几秒内自己进入 Habitica（Dopame OS 虚拟机里实测）。
- **外部链接没在真桌面上验证：** 「离开 Habitica」对话框通过 `acde:open` 交给系统浏览器（补丁 `0010`）。无头的 acdev 会话不支持
  打开链接（`apps.open is not supported in this session`），这时退回 `window.open()`，什么也不发生、也不报错；有没有真的打开浏览器只能在
  Dopame 桌面上确认。
- **宣传页保留：** 页脚的「Press Kit」页和它的图片（`static/presskit`，约 15 MB）照原项目保留。
- **Dopame OS 上打开窗口要等约 8 秒：** 每个窗口启动自己的后端，加载原项目服务端在虚拟机里约 7 秒。窗口约 1～2 秒后出现，先显示
  「Habitica 正在启动…」，约 8～9 秒后自己进入 Habitica（见「改了什么」的启动页）。
- **Dopame OS 上整页刷新会重启后端：** 运行时把每次 `location.reload()` 当作关窗再开窗，停掉这个窗口的后端再起一个新的，所以又是
  约 8 秒的启动页。Habitica 平时的跳转（登录、注册、退出、页面之间）不刷新；原项目只在离开队伍、改语言、改密码、重置账号、
  买重生宝珠（Orb of Rebirth）之后调 `location.reload()`。本应用自己的页面（启动页、设置页、中断提示页）都不用它。
- **屏幕矮时形象设置要往下滚：** 新用户注册后的形象设置对话框比 720 像素高的屏幕高（Dopame OS 虚拟机的屏幕是 1280×720），
  「Next」「Finish」在对话框下面，要在对话框里往下滚才看得到（原项目的布局）。
- **在哪验证过：** 端到端、稳定性检查、全新克隆构建后 `acdev install` 再打开，都在开发机的 acdev 无头会话里跑；另外在 Dopame OS
  虚拟机（`acdev vm`，acdev 1.2.3-ces.7，`acdev push` 安装）里手动走过：注册、三种任务新建和打卡、奖励兑换（金币不够时被拒）、
  标签、队伍和队伍聊天、刷新、关窗再开（登录和数据都在）、两个窗口、运行中停掉再启动 MongoDB、总管的动作。记录在
  `docs/superpowers/notes/quality-evidence.md` 的「Dopame OS guest」。
- **包较大：** 原项目的生产依赖原样带进包，`.acde/` 约 350 MB（其中后端 260 MB）。

## 仓库结构

```
upstream/            原项目（git 子模块，固定在 v5.53.1）
patches/             对原项目的改动，一个补丁一件事（写法见 patches/README.md）
scripts/patches.sh   把补丁打到 upstream/ 上（apply / check / reset）
scripts/build-upstream.sh  bun install 的 postinstall：取原项目、打补丁、装依赖、编译服务端（Babel）、生成语言包、构建前端
scripts/upstream-commit    原项目固定的提交号（没有子模块时按它取代码）
scripts/test-build.sh      从提交的 HEAD 全新克隆，跑两遍 bun install，检查构建结果
scripts/quality-check.sh   稳定性检查：端到端测试连跑两遍并查后端日志，数据保留、关窗口、MongoDB 中断恢复
scripts/dev-mongo.sh       开发和测试用的 MongoDB（docker，单节点副本集）
src/server.ts        薄后端入口
src/backend/         启动页、找 MongoDB、环境变量、设置页、中断提示、美术代理、关机、动作名单
src/setup/           MongoDB 设置页
test/                适配层和补丁的单元测试（bun test）
e2e/                 核心功能（9 项）和总管动作（2 项）的端到端测试（acdev test；一个文件，见「核心功能怎么验」）
quality/             稳定性检查（scripts/quality-check.sh 运行，平时跳过）
docs/superpowers/    设计、实验记录、页面运行时问题的复现、质量检查证据
acde.config.jsonc    应用配置
LICENSE              原项目的许可证
LICENSE-ASSETS.md    随包的界面美术素材的授权（CC-BY-NC-SA 3.0）
```
