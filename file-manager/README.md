# 浏览器文件管理器 v2.2（Vue 3 + Node + SQLite）

前后端分离、存储可替换的文件管理器。在原有“上传 / 下载 / 文件夹 / 重命名 / 拖拽与批量上传 / 预览 / 进度 / **分片断点续传** / 搜索 / 分类 / 空间统计”的基础上，v2 新增了前三项，v2.1 新增了文件夹上传，v2.2 新增了最后两项：

| 新增 | 要点 |
|---|---|
| **认证与多用户隔离** | 注册 / 登录 / 登出 / 改密；HttpOnly + SameSite=Strict 会话 Cookie；CSRF 令牌 + Origin 校验；登录限流；每个用户独立的存储命名空间、独立配额 |
| **回收站** | 删除 = 软删除，保留 30 天后自动清除；一键撤销；还原（原位置不存在自动重建、同名自动改名）；永久删除 / 清空；回收站占用配额 |
| **元数据索引 + 分页** | SQLite 索引取代“每次遍历磁盘”：列表 / 搜索 / 分类 / 空间统计均为索引查询；服务端排序 + 分页；前端无限滚动；可一键“重建索引” |
| **整个文件夹上传**（v2.1） | 拖拽文件夹（可与文件混合拖入）或点“上传文件夹”；保留完整目录结构（含空文件夹）；批量建目录 + 逐文件分片续传；队列支持“全部暂停 / 继续 / 重试失败项 / 全部取消” |
| **移动 / 复制**（v2.2） | 右键菜单、选择栏或**直接拖进文件夹 / 面包屑**（按住 Ctrl/⌥ = 复制）；目标文件夹选择器；多选批量；同名自动改名；整棵子树的索引同步更新；移动后可“撤销” |
| **多选打包下载**（v2.2） | 多选文件/文件夹 → 服务端**流式**生成 zip（不落盘、不占内存），保留目录结构与空文件夹，UTF-8 中文文件名，支持 >4GB 的 Zip64；已压缩格式自动“存储”不重复压缩 |

## 快速开始

需要 **Node.js ≥ 22.13**（使用内置 `node:sqlite`，无原生编译依赖）。

```bash
npm install

# 开发模式：前端 http://localhost:5173，后端 http://127.0.0.1:3001（自动代理 /api）
npm run dev

# 生产模式：构建后由后端托管前端，单端口 http://127.0.0.1:3001
npm run build && npm start

# 46 组用例：后端 34（认证 / CSRF / 隔离 / 回收站 / 分页 / 索引修复 / 配额 / 批量建目录 / 移动 / 复制 / 打包 / 安全 / 续传 / 升级迁移）+ 前端工具函数 12（文件夹读取、拖拽判定）
npm test
```

打开页面 → **注册第一个账号**即可使用。数据位置：`data/app.db`（用户、会话、索引、回收站元数据）、`data/storage/users/<id>/`（文件）、`data/tmp/`（上传分片暂存）。

### 环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` / `HOST` | `3001` / `127.0.0.1` | 监听地址 |
| `ALLOW_REGISTRATION` | `true` | 是否开放注册。**建好账号后建议设为 `false`**（首个用户始终允许注册） |
| `TRUST_PROXY` | 关 | 部署在反向代理后设为 `1`（或代理地址），以便正确识别 HTTPS 与客户端 IP |
| `COOKIE_SECURE` | `false` | 强制会话 Cookie 带 `Secure`；经 HTTPS 访问或设置了 `TRUST_PROXY` 时会自动带上 |
| `ALLOWED_ORIGINS` | 空 | 额外允许的跨域 Origin（逗号分隔；默认只允许与 Host 同源） |
| `QUOTA_BYTES` | 20 GB | **每个用户**的默认配额（单个用户可改 `users.quota_bytes`） |
| `MAX_FILE_SIZE` | 5 GB | 单文件上限 |
| `CHUNK_SIZE` | 2 MB | 分片大小（256 KB ~ 32 MB） |
| `TRASH_RETENTION_DAYS` | 30 | 回收站保留天数 |
| `PAGE_SIZE` | 100 | 列表默认每页条数（10 ~ 500） |
| `SESSION_IDLE_DAYS` / `SESSION_MAX_DAYS` | 7 / 30 | 会话滑动过期 / 绝对过期 |
| `LOGIN_MAX_FAILURES` / `LOGIN_LOCK_MINUTES` | 5 / 5 | 登录失败锁定策略 |
| `STORAGE_PROVIDER` `STORAGE_ROOT` `UPLOAD_TMP_DIR` `DB_PATH` | local / `data/…` | 存储与数据库位置 |
| `ADOPT_LEGACY` | `true` | 首个用户自动接管 v1 遗留文件（见“从 v1 升级”） |
| `COPY_MAX_ENTRIES` | 50000 | 一次复制的文件数上限（复制是同步完成的，限制单次耗时） |
| `ZIP_MAX_FILES` / `ZIP_MAX_BYTES` | 20000 / 0 | 一次打包的文件数 / 总字节上限（0 = 不限；打包是流式的，不占用磁盘） |
| `ZIP_TICKET_TTL_SECONDS` | 120 | 下载票据有效期 |

## 架构

```
┌──────────── 浏览器 (Vue 3) ────────────┐       ┌─────────────── Node 后端 (Express) ───────────────┐
│ App.vue  登录门禁                        │       │ app.js        路由 · 会话/CSRF · Range 下载 · 错误处理 │
│  ├ LoginView                            │       │ auth.js       用户/会话/改密/登录限流                │
│  └ FileManager.vue                      │ HTTP  │ fileService   单用户服务：Provider + 索引 两者协同    │
│     composables: useFileManager         │ ◄───► │ metaIndex     SQLite 索引（列表/搜索/统计/回收站）    │
│                  useUploadQueue         │       │ uploads.js    分片会话（按用户隔离、预占配额）        │
│ storage/StorageProvider  前端抽象       │       │ storage/StorageProvider  后端抽象                    │
│   HttpStorageProvider（分片+重试+CSRF） │       │   LocalFsProvider（每用户一个目录）| S3 示例        │
└────────────────────────────────────────┘       └───────────────────────────────────────────────────┘
```

**职责划分**：Provider 只管“字节与目录结构”；列表、搜索、分页、统计由 SQLite 索引负责。因此换成 S3 / Supabase 时不用再实现昂贵的“遍历求和”，只需实现 `stat / mkdir / mkdirp / rename / move / copy / openRead / put / moveToTrash / restoreFromTrash / purgeTrash / walk / forUser`。

## 认证与隔离

- **密码**：scrypt（N=16384）+ 随机盐；校验用常量时间比较；用户不存在时也做等价哈希，防通过耗时枚举用户名。
- **会话**：32 字节随机令牌放在 `HttpOnly; SameSite=Strict` Cookie；数据库只存令牌的 SHA-256，即使库泄露也不能直接冒用；7 天滑动 / 30 天绝对过期；改密后其它设备全部下线。
- **CSRF 三层防护**：SameSite=Strict → 所有写请求必须带 `X-CSRF-Token`（登录后下发，常量时间比较）→ 写请求的 `Origin` 必须与 `Host` 同源。
- **登录限流**：按“IP+用户名”与“IP”两个维度计数，5 次失败锁定 5 分钟（锁的是这个来源，攻击者无法借此锁死别人的账号）。限流表在进程内存中，多实例部署请换 Redis。
- **隔离是“按构造”成立的**：`provider.forUser(id)` 返回只看得到 `users/<id>/` 的作用域 Provider，路径校验、符号链接逃逸检查都以该目录为根；索引的每一条查询都带 `user_id`；上传会话 ID 含用户 ID 并校验归属，别人的会话一律 `404`；回收站 ID 同样校验归属。测试里覆盖了跨用户读、下载、搜索、上传会话、回收站的越权尝试。

## 元数据索引与分页

- 表 `entries(user_id, path, parent, name_lower, type, size, mtime, ext, category…)`；列表 = `WHERE parent=?`，统计 = `GROUP BY category`，搜索 = `LIKE`（`%` `_` 已转义），全部带 `LIMIT/OFFSET`。
- **排序在服务端**（名称 / 大小 / 时间，文件夹始终在前）；前端按页追加，**无限滚动**（IntersectionObserver）+“加载更多”按钮兜底；静默刷新会保持已加载的条数，不会把滚动位置重置。
- **重命名文件夹**：整棵子树的 `path/parent` 前缀用一条 `UPDATE` 改完（路径子树用区间比较走主键索引，不用 `LIKE`）。
- **索引是缓存，磁盘是事实**：写入顺序为“先改存储、成功后再改索引”；若有人绕过 API 直接改了存储目录，点侧栏的 **重建索引**（`POST /api/reindex`）即可以磁盘为准修复。首次访问的用户会自动建立索引。

## 回收站

- 删除 → 物理移动到 `users/<id>/.trash/<随机ID>`（点开头目录对用户不可见、无法通过路径访问），索引里把整棵子树快照到 `trash_entries`（相对路径）。**还原时无需重新扫描磁盘**。
- 选中父文件夹的同时又选中其子项，只处理父文件夹。
- 还原：原位置的上级文件夹已被删除则自动重建；同名则自动改名为 `name (1).ext`，绝不覆盖。
- 回收站占用配额，“清空回收站”后释放；超过保留期由每小时的维护任务自动清除（连同过期会话、过期上传分片）。
- 界面：删除后提示条带 **撤销**；侧栏“回收站”显示数量；存储条里回收站用斜纹单独着色。

## 移动 / 复制

**入口**（三种，效果一致）：
- 选中项目 → 右键菜单或选择栏的 **移动到… / 复制到…** → 在“目标文件夹选择器”里逐级浏览（可当场新建文件夹）→ 确认；
- **直接拖拽**：把行拖到某个文件夹行上，或拖到顶部面包屑的上级路径上 = **移动**；拖动时按住 **Ctrl / ⌥** = **复制**；拖动已选中的行会带上整个选择；
- 多选、文件与文件夹混选都支持；选了父文件夹又选了它的子项，只处理父文件夹。

| 规则 | 说明 |
|---|---|
| 同名冲突 | 自动改名为 `name (1).ext`，**绝不覆盖**（用硬链接 / mkdir 做“独占式放置”，并发写入同名项也不会被覆盖）；提示里会告诉你有几项被自动改名 |
| 非法目标 | 不能把文件夹移动/复制到它自己或子孙里（选择器里直接禁用，拖拽时光标显示禁止，服务端也会拒绝）；目标必须是已存在的文件夹 |
| 已在目标位置 | 移动时跳过并提示；复制到同一文件夹会生成 `name (1)` 副本 |
| 撤销 | 移动成功后提示条带 **撤销**（按原来的上级文件夹移回去）；复制没有撤销（删掉副本即可） |
| 索引一致 | 移动文件夹时整棵子树的 `path/parent` 用一条 `UPDATE` 改完；复制用一条 `INSERT … SELECT` 复制子树；测试里每次操作后都做“重建索引后与原索引逐项比对” |
| 复制的保护 | 复制前检查**配额**（已用 + 回收站 + 进行中上传 + 本次已复制 + 这一项）与条目数上限；先复制到用户根目录下的隐藏暂存目录 `.tmp/`，**全部成功后才放到最终名称**，失败会清理暂存目录，不留半成品（进程崩溃留下的残留由每小时的维护任务清理，超过 24 小时未更新才会清）；保留修改时间；文件系统支持时用 reflink（瞬间完成、不占额外空间）；**符号链接、隐藏项、名称非法的外部文件一律不复制** |
| 越权 | 作用域 Provider 只看得到本用户的目录，别人的路径一律 `NOT_FOUND`（有测试） |

接口：`POST /api/move`、`POST /api/copy`，请求体 `{ paths: [...], dest: "/目标" }`，逐项返回 `moved / copied`（含 `from`、`to`、`renamed`）、`skipped`、`failed`，单项失败不影响其它项。`GET /api/list?type=folder` 只列文件夹（选择器使用）。

## 多选打包下载

选中多个项目（或对文件夹点“下载”）→ **打包下载**。单个文件仍然直接下载。

**两步式**：`POST /api/zip`（带 CSRF）提交路径 → 得到一次性**票据**、文件数与总大小 → 浏览器用普通 `GET /api/zip/<票据>` 原生下载（会出现在浏览器下载列表里）。票据 128 位随机、绑定用户、2 分钟有效、存在进程内存中（多实例部署请换共享存储）；没有登录或不是票据所有者一律 404。

**流式生成**：用 [yazl](https://github.com/thejoshwolfe/yazl) 边读边压缩边发送，**不落临时文件、不占内存**；文件句柄按需延迟打开（上万个文件也不会同时打开）；响应没有 `Content-Length`，所以浏览器看不到总进度条。

| 项目 | 行为 |
|---|---|
| 目录结构 | 保留相对路径；**空文件夹也会写入**；多选时重名项在压缩包内自动去重（`note.txt` / `note (1).txt`） |
| 文件名 | UTF-8 文件名标志，中文/空格都正常 |
| 压缩 | 图片、视频、音频、压缩包、Office 文档等已压缩格式用“存储”，其余 deflate |
| 大文件 | 超过 4GB 的单个文件自动使用 **Zip64** |
| 限制 | 默认一次最多 20000 个文件（`ZIP_MAX_FILES`）；可选总大小上限（`ZIP_MAX_BYTES`）。超限时整个请求被拒绝，而不是悄悄少打几项 |
| 打包期间文件变化 | 请求之后被删除的文件会被**跳过**；下载开始时重新读取每个文件的最新大小；**流式传输中文件被改动/截断 → 连接被中断，浏览器显示下载失败**，而不是得到看似完整的残缺压缩包 |
| 取消下载 | 客户端中途取消，服务端立刻停止读取并释放文件句柄（有测试：8 次取消后句柄数不增长） |

**怎么验证的**：测试里有一个最小 ZIP 读取器，校验中央目录、本地头、UTF-8 标志、CRC32 与大小；另外用 **4.3GB 的稀疏文件**实测了 Zip64，并分别用系统 `unzip -t` 与 Python `zipfile.testzip()` 交叉验证通过。**没有**在 Windows 资源管理器、macOS 归档实用工具上验证过 >4GB 的压缩包：yazl 的本地文件头不带 Zip64 扩展（超大文件靠数据描述符 + 中央目录标注），按中央目录读取的主流解压器都能处理，只依赖本地头做流式解析的工具可能不行；普通大小的压缩包不受影响。

## 上传整个文件夹

**入口**：把文件夹（或文件与文件夹混合）拖进页面；或点顶栏 **上传文件夹** 选择一个文件夹。内容会上传到“当前正在浏览的目录”。

**流程**：读取目录树 → 提示被跳过的项 → **配额预检** → 批量创建目录结构 → 每个文件按相对路径入队（仍然是分片 + 断点续传）。

| 规则 | 说明 |
|---|---|
| 目录结构 | 保留完整的相对路径（含最外层文件夹名）；**空文件夹也会被创建**（仅拖拽能拿到空文件夹，浏览器的“选择文件夹”不会提供） |
| 同名处理 | 目标位置已有同名文件夹 → **合并**（不会覆盖也不会改名）；同名文件 → 自动改名为 `name (1).ext` |
| 隐藏项 | 名称以 `.` 开头的文件/文件夹（`.git`、`.DS_Store` …）**整棵跳过**并提示数量（服务端本来就不接受此类名称） |
| 非法内容 | 非法文件名、危险扩展名、超过单文件上限的文件在客户端先行提示，不会入队；服务端仍是最终裁决（扩展名 + 内容嗅探） |
| 数量上限 | 单次最多 **10,000** 个文件（超出会提示并只处理前 10,000 个）；目录最深 32 层 |
| 配额预检 | 所选内容总大小超过剩余空间，直接整体拒绝，不会传到一半才失败，也不会留下空目录 |
| 建目录失败 | 某个目录建不出来（例如同名的是文件）→ 该目录下的文件被跳过并提示，其余照常上传 |

**队列与面板**：2 个文件并行（每个文件内部 3 路分片并发）。成千上万个文件时，面板只渲染前 100 行（按“上传中 → 出错 → 暂停 → 排队 → 完成”排序），其余在底部汇总；顶部提供 **全部暂停 / 全部继续 / 重试失败项 / 全部取消**。暂停与继续沿用分片断点续传，不会重传已收到的分片。

**实现要点**（`src/utils/dropEntries.js`）：
- `DataTransferItem` 只在 `drop` 事件的**同步阶段**有效，所以先同步取出所有 `webkitGetAsEntry()`，再异步遍历；
- `FileSystemDirectoryReader.readEntries()` 一次只返回一批（Chrome 约 100 条），必须循环读到空数组为止，否则大目录会丢文件；
- 读取失败的文件/目录只计数跳过，不影响其它内容；
- 接口 `POST /api/folders/ensure`：批量 `mkdir -p`，幂等，一次最多 1000 个路径，**逐项返回成败**（非法路径在创建任何目录之前就被拒绝，不会留下半成品）。

## 从 v1 升级

直接用新代码启动即可：**第一个注册的用户**会自动接管 v1 遗留在 `data/storage/` 根目录下的全部文件（`ADOPT_LEGACY=false` 可关闭），并自动建立索引；后注册的用户互相不可见。（有对应测试。）

## 断点续传 / 安全设计（沿用 v1，并补强）

- **分片协议**：会话 ID = `sha256(用户ID + 文件指纹 + 目录 + 文件名 + 大小)`，同一文件再次上传一定命中同一会话，只补传缺失分片；分片先写临时文件再原子 `rename`；`complete` 幂等。暂停/继续、断网重试（指数退避，离线时挂起等待 `online`）、刷新后重新选择同一文件，走的是同一条路径。
- **配额预占**：每个进行中的上传会话在数据库里预占其大小，并发上传不会再合起来突破配额；检查口径 = 文件 + 回收站 + 其它进行中上传 + 本文件。
- **路径穿越**：含 `..` / `\` / NUL 的路径直接拒绝；每段名称校验；`realpath` 防符号链接逃逸；符号链接与隐藏项不进入索引。
- **非法文件**：扩展名黑名单（含多重扩展名 `a.php.jpg`）+ 内容嗅探（拒绝 ELF/PE/Mach-O，常见格式魔数须与扩展名一致）+ 大小上限 + 配额；重命名同样受限；文件名拦截双向文本控制符伪装。
- **存储型 XSS**：下载一律 `attachment`；文本类预览一律 `text/plain`；SVG 等预览带 `Content-Security-Policy: sandbox`；`nosniff`。预览与下载同样需要登录。

## 替换存储后端

- **后端**：继承 `server/storage/StorageProvider.js`，实现其中的方法（`S3Provider.example.js` 逐项写了对应的 S3 调用与隔离方式——key 前缀），在 `server/storage/index.js` 里 `registerProvider(...)`，`STORAGE_PROVIDER=xxx npm start`。
- **前端**：实现 `src/storage/StorageProvider.js`（`SupabaseStorageProvider.example.js` 有映射说明），改 `src/storage/index.js` 的导出即可。

## 目录结构

```
server/
  index.js context.js config.js     入口 / 服务装配 / 配置
  app.js                            路由、认证中间件、Range 下载
  auth.js                           用户、会话、密码、登录限流
  db.js metaIndex.js                SQLite 与迁移、索引与回收站元数据
  fileService.js                    用户级文件服务（Provider + 索引）
  uploads.js                        分片会话
  security.js fileTypes.js blocked.js
  storage/                          StorageProvider 抽象、LocalFsProvider、S3 示例、注册表
  tickets.js                        一次性下载票据
  test/api.test.js upgrade.test.js zipReader.js
src/
  App.vue FileManager.vue
  api/http.js                       统一请求：Cookie + CSRF + 401 处理
  auth/useAuth.js
  storage/                          前端 Provider 抽象、HttpStorageProvider、重试、Supabase 示例
  composables/                      useFileManager · useUploadQueue · useDialog · usePicker · useToast
  utils/dropEntries.js(.test.js)    读取拖入/选择的文件夹（递归、分批 readEntries、隐藏项、空目录）
  utils/dragPaths.js(.test.js)      应用内拖拽：能否放置的判定（不能放进自己/子孙）
  components/                       LoginView · Sidebar · Breadcrumb · FileTable · TrashTable · UploadPanel
                                    PreviewModal · PasswordDialog · AppDialog · ToastHost
                                    FolderPicker（目标文件夹选择器）· ContextMenu（右键菜单）
```

## 已知限制与取舍

- **`node:sqlite` 在 Node 22 中仍标记为实验性**（启动脚本已用 `--disable-warning=ExperimentalWarning` 屏蔽提示）。数据库访问集中在 `db.js` / `metaIndex.js` / `auth.js`，若需要更保守的选择，换成 `better-sqlite3`（API 几乎一致）工作量很小。
- 名称排序按字符码点而非拼音（SQLite 无 ICU 排序）；搜索是 `LIKE` 扫描，十万级条目没问题，更大规模可改用 FTS5。
- 前端是“分页追加”而非虚拟滚动：已加载的行都会留在 DOM 中；“全选”只作用于已加载的条目。
- 没有管理员界面：调整某用户配额请直接改 `users.quota_bytes`；没有找回密码（需要邮件服务）。
- 暂不支持分享链接、跨用户共享、剪切/粘贴快捷键；移动/复制/打包没有后台任务与进度条（复制是同步完成的，大目录会占用一次较长的请求，`COPY_MAX_ENTRIES` 限制了单次规模）。
- 文件夹上传依赖浏览器的 `webkitGetAsEntry` / `webkitdirectory`（桌面版 Chrome、Edge、Firefox、Safari 支持）；上传时目录树由浏览器读取，不会跟随符号链接。
- 对外部署前请：HTTPS（配合 `TRUST_PROXY`）、关闭开放注册、对 `data/` 做备份；杀毒扫描（如 ClamAV）与多实例下的集中限流/会话存储仍需自行补充。
