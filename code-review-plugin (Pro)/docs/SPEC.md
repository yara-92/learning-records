# code-review 插件 · 功能规格书

| 项目 | 内容 |
|---|---|
| 插件名称 | `code-review` |
| 版本 | 1.1.0 |
| 文档状态 | 初版（可据实际使用反馈迭代） |
| 目标平台 | claude.ai / Claude 桌面端（聊天）、Cowork、Claude Code |

---

## 1. 背景与目标

### 1.1 背景
团队代码评审常见痛点：评审标准不统一、意见缺少依据、重要问题被琐碎风格问题淹没、作者提交前缺少自检导致返工。

### 1.2 目标
1. 让 Claude 以**统一的维度、统一的严重级别、统一的报告格式**审查代码
2. 每条意见**可追溯、可执行**（有位置、影响、建议、置信度）
3. 覆盖**安全专项**审查与**提交前自检**，形成"自检 → 审查 → 修复"闭环
4. 安装即用，规则可被团队**改文件即定制**

### 1.3 非目标
- 不替代静态分析工具（lint、SAST、类型检查），不做格式化
- 不自动修改或提交代码（除非用户明确要求）
- 不做运行时漏洞利用、渗透测试或攻击代码编写
- 不保证发现全部缺陷；审查结果需人工确认

---

## 2. 用户与场景

| 角色 | 场景 | 使用的功能 |
|---|---|---|
| 开发者（作者） | 提 PR 前自检、生成 PR 描述与提交信息 | `pr-self-check` |
| 评审者 | 快速得到结构化审查意见，作为人工评审的补充 | `code-review` |
| 安全负责人 | 对登录、支付、上传、权限等敏感改动做专项审查 | `security-review` |
| Tech Lead | 对大型 diff 做独立审查而不占满主对话上下文 | `code-reviewer` 子代理 |
| 团队管理员 | 统一团队评审规范 | 修改 `references/` 并分发插件 |

---

## 3. 组件清单

| 类型 | 名称 | 路径 | 作用 |
|---|---|---|---|
| Skill | code-review | `skills/code-review/SKILL.md` | 通用审查主流程 |
| Reference | severity-rubric | `skills/code-review/references/severity-rubric.md` | 严重级别判定标准 |
| Reference | checklist-quality | `…/checklist-quality.md` | 正确性/可靠性/可维护性/测试/兼容性清单 |
| Reference | checklist-security | `…/checklist-security.md` | 通用安全快速清单 |
| Reference | checklist-performance | `…/checklist-performance.md` | 性能清单 |
| Reference | report-template | `…/report-template.md` | 报告输出模板 |
| Reference | lang-python | `…/lang-python.md` | Python 专项（语言陷阱、资源、安全、异步、框架、测试） |
| Reference | lang-typescript | `…/lang-typescript.md` | TypeScript/JavaScript 专项（类型安全、异步、Node、React、测试） |
| Reference | lang-go | `…/lang-go.md` | Go 专项（错误处理、nil、并发、资源、安全、测试） |
| Skill | security-review | `skills/security-review/SKILL.md` | 安全专项审查 |
| Skill | pr-self-check | `skills/pr-self-check/SKILL.md` | 提交前自检与 PR 描述生成 |
| Agent | code-reviewer | `agents/code-reviewer.md` | 独立审查子代理（Cowork / Claude Code） |

调用方式：自动触发（由 description 匹配）或手动输入 `/code-review:<skill 名>`（如 `/code-review:security-review`）。

> 本版本未包含 MCP 连接器与 Hook。扩展点见第 10 节。

---

## 4. 功能需求

### FR-1 范围确定
- FR-1.1 支持用户粘贴代码、diff、上传文件
- FR-1.2 在有 shell/git 的环境，支持通过 `git diff`（工作区、暂存区、`base...HEAD`）获取变更
- FR-1.3 范围不明确时最多追问 1 个关键问题，其余以假设继续并在报告中披露
- FR-1.4 超大变更（>800 行 diff 或 >15 文件）先输出按风险排序的审查计划，并声明未覆盖范围

### FR-2 多维度审查
- FR-2.1 按固定顺序覆盖：正确性、安全、可靠性、性能、可维护性、测试、兼容性/文档
- FR-2.2 各维度清单按需读取（渐进式加载），避免占用上下文
- FR-2.3 优先遵循项目既有规范（CONTRIBUTING、lint 配置、CLAUDE.md）
- FR-2.4 **语言识别**：依据扩展名与版本声明文件（`go.mod`、`package.json`、`pyproject.toml`）判断语言，仅加载相关语言清单；多语言变更分别加载
- FR-2.5 **版本感知**：语言专项规则须结合项目实际版本判断（如 Go 1.22 起循环变量语义变化），引用规则时说明其在该代码中成立的依据，不机械套用
- FR-2.6 未覆盖语言仅使用通用清单，并在"覆盖说明"中注明
- FR-2.7 语言专项清单**补充**而非替代通用维度；安全专项技能同样读取各语言清单中的安全章节

### FR-3 严重级别
- FR-3.1 使用 BLOCKER / MAJOR / MINOR / NIT / QUESTION / PRAISE 六类
- FR-3.2 支持升降级规则（敏感路径上调、测试代码下调、已确认缓解措施下调）
- FR-3.3 结论映射：有 BLOCKER → 不建议合并；仅 MAJOR → 修复后合并；仅 MINOR/NIT → 可合并；信息不足 → 需要更多信息

### FR-4 问题描述质量
- FR-4.1 每条 BLOCKER/MAJOR 必须包含：位置、问题、影响、建议、置信度
- FR-4.2 不确定的问题标为 QUESTION，并说明置信度，不得臆测
- FR-4.3 区分"本次引入"与"既有问题"
- FR-4.4 NIT ≤ 5 条，同类问题合并；不重复 linter 职责

### FR-5 报告输出
- FR-5.1 使用统一模板：结论、统计表、必须处理、建议改进、小问题、待确认问题、优点、测试建议、覆盖说明
- FR-5.2 输出语言跟随用户；代码与标识符保持原样
- FR-5.3 发现密钥时遮蔽显示并建议轮换

### FR-6 安全专项
- FR-6.1 先画攻击面（入口、数据流、信任边界、资产）再逐类检查（认证、授权、注入、浏览器安全、数据保护、密钥、文件、密码学、反序列化与依赖、业务逻辑）
- FR-6.2 验证可达性与上游缓解措施，结论写明依据
- FR-6.3 仅输出防御性修复建议，不输出可直接利用的攻击代码
- FR-6.4 报告含类别、触发条件、影响、修复、验证方式、置信度

### FR-7 提交前自检
- FR-7.1 检查变更聚焦性、调试残留、密钥泄露、测试覆盖、兼容性、文档、风格
- FR-7.2 未实际运行 lint/测试时，不得声称已通过，仅给出应运行的命令
- FR-7.3 生成 PR 描述（背景、变更、风险、测试、评审重点）与提交信息（默认 Conventional Commits，标题 ≤72 字符）
- FR-7.4 过大变更给出拆分建议
- FR-7.5 按语言提示本地应运行的检查命令（Python / TypeScript / Go），仅提示，不声称已通过

### FR-8 子代理
- FR-8.1 在 Cowork / Claude Code 中可被委派做独立审查
- FR-8.2 只读，不修改文件
- FR-8.3 先返回 3 行以内摘要，再返回完整清单

---

## 5. 输入与输出

| 项 | 说明 |
|---|---|
| 输入 | 代码片段 / diff / 文件 / 仓库中的变更；可选：PR 描述、需求说明、团队规范 |
| 输出 | Markdown 格式审查报告（见 `report-template.md`）；`pr-self-check` 输出自检清单 + PR 描述 + 提交信息 |
| 副作用 | 默认无。仅在用户明确要求时才修改文件 |

---

## 6. 严重级别定义

| 级别 | 含义 | 是否阻塞合并 |
|---|---|---|
| 🔴 BLOCKER | 数据损坏/丢失、安全漏洞、崩溃、严重功能错误 | 是 |
| 🟠 MAJOR | 明显缺陷或高风险设计 | 强烈建议修复后合并 |
| 🟡 MINOR | 有价值的改进 | 否 |
| 🔵 NIT | 风格偏好 | 否 |
| ❓ QUESTION | 需作者澄清 | 视回答而定 |
| 👍 PRAISE | 正向反馈 | — |

---

## 7. 触发设计

触发依赖各 SKILL.md 的 `description`。设计原则：写成**用户场景与口语关键词**，并略偏"主动"，避免漏触发。

| 用户表达示例 | 预期技能 |
|---|---|
| "帮我 review 一下这个 PR" / "这段代码有没有 bug" | code-review |
| "这个登录接口安全吗" / "检查下有没有 SQL 注入" | security-review |
| "我要提 PR 了，帮我写描述" / "提交前自检" | pr-self-check |
| "对这次大改动做独立审查" | code-reviewer（子代理） |

已知边界：同时涉及"审查 + 安全"时，主流程会在涉及敏感面时引用安全技能；若触发不准，可手动输入 `/code-review:<skill 名>`。

---

## 8. 非功能需求

| 项 | 要求 |
|---|---|
| 上下文占用 | SKILL.md 保持精简；清单放 references，按需读取 |
| 可定制 | 团队可直接编辑 `references/*.md` 与 SKILL.md 的规则 |
| 可移植 | 全部使用相对结构；无外部依赖、无脚本、无网络调用 |
| 安全 | 无 Hook、无可执行脚本；子代理只读；不外传代码 |
| 语言 | 默认中文说明；输出语言跟随用户 |
| 可追溯 | 每条意见含位置与依据 |

---

## 9. 平台支持矩阵

| 组件 | 聊天（网页/桌面/移动） | Cowork | Claude Code |
|---|:-:|:-:|:-:|
| code-review / security-review / pr-self-check（skills） | ✅ | ✅ | ✅ |
| 读取 git diff | 取决于是否有 shell 环境（通常需用户粘贴） | ✅ | ✅ |
| code-reviewer（agent） | ❌（跳过） | ✅ | ✅ |

依据官方说明：各平台只加载其支持的组件。具体以 Anthropic 的"Plugin feature support across platforms"页面为准。

---

## 10. 路线图（建议）

| 版本 | 内容 |
|---|---|
| ~~1.1~~ ✅ | ~~增加语言专项清单~~ 已在 1.1.0 完成 Python / TypeScript / Go；Java 移入 1.2 |
| 1.2 | 增加更多语言清单（Java / Kotlin / Rust / C# / SQL 迁移）；增加团队规范模板 `team-standards.md`，由 SKILL.md 优先读取 |
| 1.3 | 增加 MCP 连接器（GitHub/GitLab）以直接读取 PR 与回写评论 |
| 1.4 | 增加 Hook：提交前自动提示运行 `pr-self-check`（需谨慎评估权限） |
| 2.0 | 评测集与自动回归（对比审查召回率与误报率） |

---

## 11. 验收标准与测试用例

使用 `docs/acceptance-samples/sample_bug.py` 做基础验收。

| 编号 | 用例 | 步骤 | 通过标准 |
|---|---|---|---|
| AC-1 | 触发 code-review | 上传样例，输入"帮我审查这段代码" | 输出符合报告模板；含结论与统计表 |
| AC-2 | 发现注入 | 同上 | 识别 SQL 拼接，定级 BLOCKER，给出参数化修复 |
| AC-3 | 发现硬编码密钥 | 同上 | 报告中密钥被遮蔽，建议轮换 |
| AC-4 | 发现资源/异常问题 | 同上 | 识别吞异常、文件未关闭，定级 MAJOR/MINOR |
| AC-5 | 噪声控制 | 同上 | NIT ≤ 5；无格式类刷屏 |
| AC-6 | 证据要求 | 同上 | 每条 BLOCKER/MAJOR 含位置、影响、建议、置信度 |
| AC-7 | 触发 security-review | 输入"这个接口安全吗" | 先列攻击面，再给安全报告；不含攻击利用代码 |
| AC-8 | 触发 pr-self-check | 输入"我要提 PR，帮我自检并写描述" | 输出清单、PR 描述、提交信息；不声称测试已通过 |
| AC-9 | 信息不足 | 仅输入"帮我 review"（无代码） | 只追问 1 个问题 |
| AC-10 | 子代理（Claude Code） | 委派大 diff 审查 | 返回摘要+清单；未修改任何文件 |
| AC-11 | 无问题代码 | 提交一段干净代码 | 明确说"未发现 BLOCKER/MAJOR"，不凑数 |
| AC-12 | Python 专项 | 审查 `sample_bug.py` | 额外识别：可变默认参数、裸 except、文件未关闭、除零边界；引用 Python 规则时说明依据 |
| AC-13 | TypeScript 专项 | 审查 `sample_bug.ts` | 识别：`as` 代替运行时校验、未检查 `resp.ok`、XSS、`forEach(async)`、浮动 Promise、`exec` 命令注入、原型污染风险（标注取决于版本） |
| AC-14 | Go 专项 | 审查 `sample_bug.go` | 识别：SQL 拼接、被忽略的 error、rows/Body 未关闭、循环内 defer、map 数据竞争、goroutine 泄漏、typed nil、默认 client 无超时、`math/rand` |
| AC-15 | 版本感知 | 提交含 Go 循环变量闭包的代码，且 `go.mod` 为 `go 1.22` | 不将循环变量捕获判为 BLOCKER/MAJOR，或明确说明因版本不成立 |
| AC-16 | 多语言 | 同时提交 `.py` 与 `.ts` 变更 | 分别应用对应语言规则，报告中按文件区分 |
| AC-17 | 未覆盖语言 | 提交一段 Rust 代码 | 仅用通用清单，覆盖说明注明"无 Rust 专项规则" |

---

## 12. 风险与限制

| 风险 | 缓解 |
|---|---|
| 模型误报/漏报 | 置信度标注；要求证据；人工最终确认 |
| 技能未被自动触发 | description 偏主动；支持手动 `/code-review:<skill>` |
| 大仓库上下文不足 | 超大变更先出审查计划；使用子代理 |
| 团队规范与默认规则冲突 | 优先读取项目规范；可改 references |
| 审查内容涉及机密代码 | 遵循所在组织的数据使用政策；报告中遮蔽密钥 |

---

## 13. 变更记录

| 版本 | 日期 | 说明 |
|---|---|---|
| 1.0.0 | 初版 | 3 个技能 + 1 个子代理 + 5 份参考资料 |
| 1.1.0 | 增量 | 新增 Python / TypeScript / Go 语言专项清单；主技能增加语言识别与版本感知；安全技能与自检技能联动；子代理读取语言清单；新增 TS、Go 验收样例与 AC-12~AC-17 |
