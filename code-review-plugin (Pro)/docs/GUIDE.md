# code-review 插件 · 使用说明指南

## 1. 这个插件能做什么

| 你想做的事 | 对 Claude 这样说 | 使用的技能 |
|---|---|---|
| 审查代码/PR | "帮我审查这段代码" / "review 一下这个 diff" | code-review |
| 安全检查 | "这个登录接口安全吗？" | security-review |
| 提交前自检 | "我要提 PR 了，帮我自检并写描述" | pr-self-check |
| 按某种语言深入审查 | "按 Go 的并发规范审查这个包" | code-review（自动加载语言清单） |
| 大改动独立审查 | "委派 code-reviewer 审查这次改动"（Cowork / Claude Code） | code-reviewer |

也可手动调用：`/code-review:code-review`、`/code-review:security-review`、`/code-review:pr-self-check`。

---

## 2. 安装

### 方式 A：claude.ai / Claude 桌面端 / Cowork
1. 打开 **Customize > Plugins**
2. 点击 **Add > Upload plugin**，选择 `code-review-plugin.zip`
3. 上传后在插件页面检查：三个 skills 是否已列出（agent 仅在 Cowork / Claude Code 中生效）
4. 新开一个对话测试（见第 4 节）

> 注意：zip 内根目录应直接是 `.claude-plugin/`、`skills/` 等，本压缩包已按此打包。若平台提示结构无效，请确认没有被解压后再套了一层文件夹重新压缩。

### 方式 B：Claude Code（本地临时加载，适合调试）
```bash
unzip code-review-plugin.zip -d code-review
claude --plugin-dir ./code-review
```
修改文件后，在 Claude Code 内运行 `/reload-plugins` 重新加载。具体命令以 `claude --help` 与官方文档为准。

### 方式 C：通过 Git 仓库分发给团队
1. 把解压后的内容放进你的 Git 仓库（作为 plugins 仓库的子目录，并按官方 marketplace 要求提供清单）
2. 成员在 **Add > Add marketplace** 填入仓库地址（`owner/repo`）
3. 需要更新时点 **Check for updates**

---

## 3. 使用示例

### 3.1 审查一段代码
> 帮我审查下面的代码，重点看安全和异常处理。
> （粘贴代码）

Claude 将输出：结论 → 统计表 → 必须处理 → 建议改进 → 小问题 → 待确认问题 → 优点 → 测试建议 → 覆盖说明。

### 3.2 在 Claude Code 中审查当前改动
> 审查我当前分支相对 main 的所有改动

Claude 会运行 `git diff main...HEAD` 等只读命令获取变更（不会修改文件）。

### 3.3 只要安全视角
> /code-review:security-review 检查 `routes/auth.py` 与 `routes/upload.py`

### 3.4 提交前自检
> 我准备提交了，帮我自检，并生成 PR 描述和 commit message

### 3.5 让 Claude 直接修复
默认只提建议。要修复请明确说：
> 按报告里的 BLOCKER 和 MAJOR 直接修改代码，并告诉我改了什么

### 3.6 常用追问
- "把 MAJOR 以上的问题做成可勾选的 TODO 清单"
- "为第 2 条问题写一个回归测试"
- "用英文重写这份报告，发给国外同事"
- "只看本次改动引入的问题，忽略历史遗留"

---

### 3.7 语言专项审查（1.1.0 新增）
插件会根据文件扩展名与 `go.mod` / `package.json` / `pyproject.toml` 自动识别语言，并加载对应清单：

| 语言 | 重点覆盖 |
|---|---|
| Python | 可变默认参数、异常处理、`pickle` / `shell=True` / `yaml.load`、async 阻塞、Django/Flask/FastAPI、pytest 与 mock |
| TypeScript/JS | `any` / `as` / `!`、运行时校验、浮动 Promise、`forEach(async)`、Node 原型污染与命令注入、React Hooks、Next.js 变量暴露、异步测试 |
| Go | error 忽略与包装、nil map / typed nil、goroutine 泄漏、context、数据竞争、循环内 defer、http 超时、`rows.Close`、`-race` |

也可以直接点名重点：
> 这是 Go 项目，请重点按并发与资源管理审查 `internal/worker`

> 这个 TypeScript 前端 PR，重点看 Hooks 依赖和 XSS

不在支持范围的语言（如 Rust、Java）只使用通用清单，并在报告"覆盖说明"中注明。

## 4. 安装后自测（5 分钟）

1. 打开新对话，上传 `docs/acceptance-samples/sample_bug.py`
2. 输入：`帮我审查这段代码`
3. 预期至少发现：SQL 拼接注入（BLOCKER）、硬编码密钥（BLOCKER，且被遮蔽显示）、异常被吞（MAJOR）、文件未关闭（MINOR）、可变默认参数（MAJOR/MINOR）
4. 输入：`这个文件安全吗？` → 应先列攻击面，再给安全报告
5. 输入：`我要提 PR，帮我自检写描述` → 不应声称测试已通过
6. 语言专项：分别上传 `sample_bug.ts`、`sample_bug.go` 审查。预期 TS 识别出 XSS、命令注入、`forEach(async)`、浮动 Promise 等；Go 识别出 SQL 拼接、被忽略的 error、Body/rows 未关闭、循环内 defer、map 数据竞争、typed nil 等

完整验收用例见 `SPEC.md` 第 11 节。

---

## 5. 如何定制（最常用）

| 目标 | 修改位置 |
|---|---|
| 调整严重级别标准 | `skills/code-review/references/severity-rubric.md` |
| 增加团队编码规范 | 新建 `references/team-standards.md`，并在 `SKILL.md` 的"审查维度"表格中加一行"团队规范"，指明何时读取 |
| 修改或增强已有语言规则 | 直接编辑 `references/lang-python.md` / `lang-typescript.md` / `lang-go.md` |
| 增加新语言（如 Java、Rust） | ① 复制 `lang-go.md` 为 `references/lang-java.md` 并改写；② 在 `SKILL.md` 第 3 步的语言表格加一行（写明触发依据与文件）；③ 在 `pr-self-check` 补充该语言的本地检查命令；④ 提升 `plugin.json` 的 `version` |
| 加入团队内部的语言约定 | 在对应 `lang-*.md` 末尾新增"团队约定"章节，写明"与默认规则冲突时以此为准" |
| 修改报告格式 | `references/report-template.md` |
| 调整 NIT 数量上限、语气等规则 | `SKILL.md` 的"硬性规则" |
| 让触发更灵敏/更克制 | 修改对应 SKILL.md 开头 `description` 的关键词 |
| 修改插件名称/版本 | `.claude-plugin/plugin.json`（注意名称会成为 `/名称:技能` 的前缀） |

**修改建议**：
- 改完后每次升级 `version`，便于团队识别
- `description` 里写"什么场景该触发"，不要写成功能口号
- SKILL.md 尽量精简，长清单放 `references/`
- 重新打包时，在插件根目录执行：`zip -r ../code-review-plugin.zip . -x "*.DS_Store"`

---

## 6. 常见问题

**Q1：说了"帮我看看代码"，却没有触发？**
先明确说"请做代码审查"，或手动输入 `/code-review:code-review`。若经常漏触发，在 description 里补充你们团队常用的说法。

**Q2：为什么报告里有 QUESTION？**
这是刻意设计：缺少上下文时让 Claude 提问而不是臆测，减少误报。

**Q3：审查太啰嗦/太简略？**
追加要求，例如"只列 MAJOR 以上""报告控制在 20 行内""给我详细版"。也可修改 `report-template.md`。

**Q4：能自动评论到 GitHub / GitLab PR 吗？**
1.0 版本不包含。需要连接器（见 `SPEC.md` 路线图 1.3）。目前可让 Claude 生成评论文本后手动粘贴。

**Q5：聊天里怎么读取 git 改动？**
普通聊天无 shell 时，请粘贴 `git diff` 输出或上传文件。Cowork / Claude Code 可直接读取。

**Q6：agent 没有出现？**
agent 仅在 Cowork 与 Claude Code 中加载，普通聊天会跳过，属于正常现象。

**Q7：上传 zip 失败？**
检查：① 根目录是否直接是 `.claude-plugin/`；② `plugin.json` 是否为合法 JSON；③ 是否有隐藏的外层文件夹；④ 查看平台给出的报错信息。

**Q8：代码是机密的，能用吗？**
请遵循你所在组织的数据与合规政策，并确认所用 Claude 计划的数据处理条款。报告中会遮蔽发现的密钥，但原始代码仍会发送给 Claude。

**Q9：语言规则会不会过时或误报？**
语言清单是通用经验，不是教条。部分规则依赖版本（如 Go 1.22 的循环变量、旧版 lodash 的原型污染），插件已要求 Claude 先看版本声明文件并说明依据。发现误报时，把例外写进对应 `lang-*.md` 即可。

**Q10：审查结果可以完全信任吗？**
不可以。它是人工评审的补充：可能漏报或误报，尤其对业务逻辑与未提供的上下文。合并决策应由人负责。

---

## 7. 安全说明

- 本插件**不含**脚本、Hook 或网络调用，仅包含文本指令与一个只读子代理
- 安装任何第三方插件前请先阅读其内容；插件的指令会被 Claude 遵循
- 自行扩展 Hook / MCP 连接器时，请最小化权限，避免硬编码密钥

---

## 8. 卸载与更新

- **卸载**：Customize > Plugins 中找到 `code-review`，移除
- **更新**：重新上传新版本 zip（先提升 `plugin.json` 的 `version`），或在 marketplace 中 **Check for updates**

---

## 9. 文件清单

```
code-review/
├── .claude-plugin/plugin.json
├── skills/
│   ├── code-review/
│   │   ├── SKILL.md
│   │   └── references/
│   │       ├── severity-rubric.md
│   │       ├── checklist-quality.md
│   │       ├── checklist-security.md
│   │       ├── checklist-performance.md
│   │       ├── report-template.md
│   │       ├── lang-python.md
│   │       ├── lang-typescript.md
│   │       └── lang-go.md
│   ├── security-review/SKILL.md
│   └── pr-self-check/SKILL.md
├── agents/code-reviewer.md
├── docs/
│   ├── SPEC.md
│   ├── GUIDE.md
│   └── acceptance-samples/
│       ├── sample_bug.py
│       ├── sample_bug.ts
│       └── sample_bug.go
└── README.md
```
