# code-review 插件

结构化代码审查：分级输出问题、覆盖正确性/安全/性能/可维护性/测试，附安全专项审查与提交前自检。

- 功能规格书：`docs/SPEC.md`
- 使用说明指南：`docs/GUIDE.md`
- 验收样例：`docs/acceptance-samples/`（`sample_bug.py` / `.ts` / `.go`）

## 快速开始
1. claude.ai / 桌面端：Customize > Plugins > Add > Upload plugin，选择本 zip
2. Claude Code：`claude --plugin-dir ./code-review`
3. 对 Claude 说："帮我审查这段代码"

## 包含
| 组件 | 说明 |
|---|---|
| skill `code-review` | 通用审查（主流程） |
| skill `security-review` | 安全专项 |
| skill `pr-self-check` | 提交前自检 + PR 描述 |
| agent `code-reviewer` | 独立审查子代理（Cowork / Claude Code） |
| references `lang-python` / `lang-typescript` / `lang-go` | 语言专项清单（1.1.0 新增），按语言自动加载 |

License: MIT
