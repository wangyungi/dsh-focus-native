# 专注守卫原生版（Focus guard native）

这是给 **DSH 0.3.0-rc.4** 写的原生 Host 插件，不是之前的 MCP 包装。它把三件事做成了 DSH 内部机制：

1. **任务契约自动注入**：每个模型步骤的系统提示动态带入当前 Agent 的契约、阶段、验收证据进度；不依赖模型每轮记得调用工具，也不怕普通上下文压缩把契约摘要挤掉。
2. **工具真正受限**：`agent.ctx.tools.restrict()` 从请求中移除白名单外的继承工具；`agent.ctx.tools.guard()` 对每一次实际调用再检查，即使某个工具仍出现在旧步骤声明或 Agent 自己的作用域里，也会被执行前拒绝。
3. **阶段由你掌控**：启用契约、切换阶段都要你批准；模型只有 `focus_request_step` 可以发起申请，不能自己切换或解除。`answer` 阶段只有在每个 `A#` 都通过 `focus_check` 提交过证据后才能进入。

> 第三方社区插件，非 DeepSeek 官方项目。许可证为 MIT。

## 安装

- **GitHub（当前可用）**：<https://github.com/wangyungi/dsh-focus-native>。克隆或下载仓库后，在 DSH 的 **Plugins → Add plugin** 选择仓库目录；也可使用你的 DSH 版本支持的 Git 仓库安装入口。
- **npm（尚未发布）**：包名预留为 `dsh-focus-native`，目前还没有发布到 npm registry；请不要按 npm 安装说明操作，等维护者完成首次发布后再更新此处。
- 需要 **DSH 0.3.0-rc.4**；`engines.dsh` 已声明。插件只有原生 JavaScript 运行时，不依赖第三方 npm 包，不需要构建步骤。安装后若工具列表没出现 `focus_propose`，刷新页面或开启新会话。

## 推荐用法：选模板并勾选

在输入框直接发送（这是 DSH 用户命令，不发给模型）：

```text
/focus new 给项目写贡献指南
```

`/focus new` 后可以带任务说明，也可以只输入 `/focus new`，随后在卡片里填写任务。卡片流程：

1. **选择任务类型**：写文档、写代码、修 Bug、调研评估。第一项“写文档”带推荐标记。
2. 若命令后没写任务，会多一页“用一句话说明具体任务”。
3. **三张多选卡**：约束、验收标准、明确不做的事项。每一条建议都带 DSH 识别为推荐的标记，所以**默认全部勾选**；把不适合当前任务的项点掉，并在每张卡的自定义输入里补充自己的项（每行一项）。验收至少保留或填写一项。
4. 提交后立即按你的勾选结果启用 `plan` 阶段，没有额外确认步骤；随后 `/focus status` 可以看生效的完整契约。模型不能修改你勾选的契约。

想要全部推荐项、不逐项调整，可以直接用快速命令：

```text
/focus docs 给 README 补充安装说明
/focus code 实现 CSV 导出
/focus bugfix 修复登录接口超时
/focus research 比较 SQLite 与 DuckDB
```

`doc` 是 `docs` 的别名，`bug` 是 `bugfix` 的别名。快速命令使用该类型的全部推荐项；以后想取消某些推荐项，用 `/focus off` 后重新 `/focus new`。模板的推荐原文都在可编辑的 [templates.js](templates.js)，改完文件重载插件即可生效。

### 四个内置模板

| 模板 | 建议的目标写法（`{task}` 会替换成你的任务说明） |
|---|---|
| 写文档 `docs` | 完成「{task}」的文档写作并自检，交付事实准确、可直接使用的成稿。 |
| 写代码 `code` | 完成「{task}」的代码实现与验证，交付可运行、可复核的改动。 |
| 修 Bug `bugfix` | 定位并修复「{task}」，交付根因说明、最小修复和回归验证。 |
| 调研评估 `research` | 围绕「{task}」完成有依据的调研，交付清晰结论和建议。 |

**写文档**的建议：约束为“只改与任务相关的文档，不重构无关内容；以现有代码、文件或资料为准，不编造事实；沿用项目原有术语、结构和写作风格”；验收为“覆盖任务要求的全部主题，结构清晰；关键事实、命令、路径和示例均已核对；成稿保存在约定位置，格式可正常打开或渲染”；不做为“不修改与文档无关的代码、配置或依赖；不擅自发布、推送或部署”。

**写代码**的建议：约束为“只做任务必需的最小改动，不重构无关模块；不新增第三方依赖，除非用户明确同意；保持现有接口和兼容行为，不扩大范围；不改用户配置，不做无关的安装或部署”；验收为“任务要求的功能或接口已实现并可运行；相关测试通过，记录实际命令与结果；关键行为有回归验证，改动范围清楚”；不做为“不做未被要求的大规模重构或格式化；不推送、发布、部署或改写无关文件”。

修 Bug 和调研评估的完整建议（包括根因/回归验证、来源/不确定性等项）见 [templates.js](templates.js)。

### 让模型带模板发起

也可以只对模型说一句：

```text
请用写代码模板建立专注契约，任务：实现 CSV 导出。
```

模型会调用 `focus_propose`，参数只需 `{"preset":"code","task":"实现 CSV 导出"}`。DSH 随后弹出 **「Focus 原生强制模式 · 写代码」**：

- **使用这些建议并开始**（推荐项）——全部推荐项直接采用；
- **逐项勾选**——打开同样三张多选卡，取消/补充后再启用；
- **取消**——不启用。

选择“逐项勾选”仍需用户亲自点选；模型不能替你勾选。模板模式不要同时填 `goal`，如有必要覆盖某类推荐项，可显式传 `constraints`、`acceptance` 或 `out_of_scope` 数组。不使用模板时，`focus_propose` 仍接受 `goal`、`constraints`、`acceptance`、`out_of_scope` 手动契约。

### 手动契约

如果四个模板都不适合，仍可完全手写，或让模型调用 `focus_propose` 提交：

```text
请调用 focus_propose，为下面这个任务建立专注契约，等我批准后再开始：
目标：修复登录接口超时
约束：只改后端，不增加依赖
验收：超时用例通过；全部回归测试通过
不做：不改前端，不部署
```

也可以绕过模型直接运行：

```text
/focus start {"goal":"修复登录接口超时","constraints":["只改后端","不增加依赖"],"acceptance":["超时用例通过","全部回归测试通过"],"out_of_scope":["不改前端","不部署"]}
```

`/focus` 命令由 DSH 的 commands 服务执行，不发给模型，因此模型不能调用或伪造它。没有交互式确认或勾选通道时，用 `/focus start`、`/focus step` 直接控制。

## 阶段与工具

| 阶段 | 用途 | 默认允许的工作工具类别 | 模型可用的 Focus 工具 |
|---|---|---|---|
| `plan` | 只读调研、形成方案 | 读文件、列目录、搜索、网页/搜索服务器只读查询、skill、DSH 只读检查、计划工具、提问 | `focus_request_step` |
| `execute` | 唯一允许真正动手的阶段 | 以上只读工具，再加 `write`、`edit`、`apply_patch`、`pwsh`、终端、后台任务、桌面操作、`present` 等 | `focus_check`、`focus_request_step` |
| `verify` | 只读核对并提交证据 | 读文件、搜索、只读 DSH 检查、读取已有后台任务输出、只读查询、提问 | `focus_check`、`focus_validate_output`、`focus_request_step` |
| `answer` | 最终交付 | 无普通工作工具 | `focus_validate_output`、`focus_request_step` |

默认白名单**刻意排除**：`plugin_manager`、`dsh_mcp_pro`、`dsh_market_pro`、`dsh_skills_pro`、`schedule_*`、`subagent`、`subagent_fork`、`workflow`、`send_message`、`list_agents`、`wait_agent`。这样模型不能靠开子代理、装插件、定时唤醒绕过当前阶段的限制。要加自定义只读工具，请改 [phases.js](phases.js) 的 `allow`；支持精确名和 `*` 通配。

`verify` 阶段没有 shell，所以不能在那里重跑测试或改文件。需要返工或重跑时，由你运行 `/focus step execute`，或模型调用 `focus_request_step`、你点批准。不要在 `execute` 里跳过验证：进入 `answer` 前必须经过 `focus_check`。

## 命令速查

| 命令 | 作用 |
|---|---|
| `/focus` 或 `/focus status` | 查看契约、阶段、当前实际可用工作工具、Focus 工具、证据进度 |
| `/focus new [任务说明]` | 选择模板，再勾选约束、验收标准、不做事项；可补充自定义项 |
| `/focus docs <任务说明>` | 用“写文档”模板的全部推荐项直接启用（别名 `/focus doc`） |
| `/focus code <任务说明>` | 用“写代码”模板的全部推荐项直接启用 |
| `/focus bugfix <任务说明>` | 用“修 Bug”模板的全部推荐项直接启用（别名 `/focus bug`） |
| `/focus research <任务说明>` | 用“调研评估”模板的全部推荐项直接启用 |
| `/focus step execute` | 你直接切到执行阶段；其它阶段名同理 |
| `/focus step answer` | 直接交付；若仍有 `A#` 缺证据则返回错误，不切换 |
| `/focus off` | 立即解除当前 Agent 的全部 Focus 过滤和 guard，清空契约与证据 |
| `/focus refresh` | 工具目录发生变化（例如新加载 MCP 工具）后，重读继承目录并重新应用当前阶段的过滤 |
| `/focus start <JSON>` | 由你直接启用一个契约；可省略 `out_of_scope` |
| `/focus help` | 命令帮助 |

模型切换到 `execute` / `verify` 等阶段的方式是调用 `focus_request_step`，它不会直接切换，而是弹出确认框。你拒绝或关闭窗口时，阶段和工具不变。`plan` 或 `execute` 阶段如果是从别的阶段返回，会清空旧的验收证据，防止返工后复用已经过期的证据。

## 模型侧工具

- `focus_propose`：提案契约，必须经你批准；可用 `preset` + `task` 套用四个模板（用户可再逐项勾选），或直接给 `goal`、`constraints`、`acceptance`。已启用、或调用者是不可交互的子代理时会失败；模板模式与 `goal` 混用会被拒绝。
- `focus_check`：在 `execute` / `verify` 提交证据，支持对象 `{"A1":"测试日志…","A2":"文件位置…"}` 或数组 `[{id,proof}]`。只检查清单齐全与字段合法性，**证据真实性需要你或独立工具核验**；`pass` 不代表验收已客观通过。
- `focus_request_step`：请求切换阶段，需用户批准。
- `focus_validate_output`：`verify` / `answer` 可用，校验最终 JSON 的结构和长度：只能有 `answer`（1–1200 字符）、`citations`（最多 20 条字符串）、`confidence`（0–1）；拒绝额外字段、空字符串、`NaN` 和 Markdown 围栏。它不自动拦截最终发言、不重写内容，也不核验引用真实性。

最终交付的那一步请直接输出严格 JSON，避免先用工具校验、再把同一段文字重发一遍。原生校验工具与原 Python 版有一点差异：JavaScript `JSON.parse` 不检测重复对象键；这个限制没有被隐藏。

## 怎么验证它真的生效

批准契约后，在 `plan` 阶段可以看 `/focus status`：本阶段允许的工作工具不再包含 `write`、`pwsh`、`plugin_manager`、`subagent` 等。即使模型尝试调用，执行 guard 返回明确拒绝原因；`tools/change` 后下一模型步骤的 schema 也不再包含这些继承工具。

DSH 的 `tools.restrict()` **只屏蔽该 Agent 继承的工具**；通过按需加载直接注册在 Agent 自己作用域的 MCP 工具仍可能出现在目录里。它们不会获得权限：`agent.ctx.tools.guard()` 对每次调用检查同一份阶段白名单，名称不在其中就在执行前拒绝。DSH 的这个限制是使用同步 guard 而不只是 schema 过滤的原因。

## 真实边界

- **仅限当前进程、当前 Agent**。契约、阶段、证据和 guard/过滤都保存在内存中；DSH 重启、插件重载、Agent resume/clear 或 `/focus off` 后会回到未启用。子代理不会继承父代理的 Focus 状态，因此默认不开放创建/指挥子代理的工具；如需开放，必须自行修改策略并处理继承问题。
- **工具级限制，不是命令级沙箱**。`execute` 阶段故意允许 `pwsh` 和桌面工具；它可以在本机做广泛操作。真正“不能改文件、不能跑命令”的是 `plan` 阶段和 `verify` 阶段（两者都没有 shell/写工具）；`execute` 不是只读阶段。
- **本轮没有把 Token 预算和状态卡做成硬性原生拦截**。DSH 自带的上下文压缩继续工作，动态契约系统提示会随步骤重新生成；之前 [../focus-mcp](../focus-mcp) 里的预算/压缩工具仍是建议型 MCP 助手，不会冒充原生强制措施。
- **用户批准与证据不是独立审计**。你可以拒绝切换，但 `focus_check` 的证据是模型自报的；需要独立核实时请检查测试日志、文件或运行验证工具。`/focus off` 始终是用户的最终退出开关。
- **DSH 版本**：本包只在 DSH `0.3.0-rc.4` 上实测；`engines.dsh` 已声明。不要把它当成 DSH 的安全沙箱或跨版本权限系统。

## 修改与测试

模板和默认建议在 [templates.js](templates.js)（四类的目标模板、约束、验收、不做及别名），阶段限制在 [phases.js](phases.js)。契约长度/清理规则在 [contract.js](contract.js)，输出 schema 在 [output_guard.js](output_guard.js)，注册、审批、多选交互、guard 和命令在 [index.js](index.js)。

插件自身**不导入任何 DSH 内部包**，所以本地链接安装不依赖额外的模块解析。测试也不写用户配置、不实际调用 DSH 用户确认；它们用 Node 内置测试器和受控的 DSH Host mock 验证工具注册、继承工具过滤、同步 guard、审批门禁、证据和清理：

```bash
npm test
# 或
node --test tests/core.test.mjs tests/plugin.test.mjs
```

当前 **22 项通过**，覆盖四类模板、别名、推荐标记、默认选择/取消/自定义项、`/focus new`、四个快速命令以及 `focus_propose` 的模板模式。开发时在 DSH `0.3.0-rc.4` 的本地 bundle 加载中确认了插件激活与 `focus_propose` 的 `preset`/`task` 工具 schema；测试为受控 Host mock，没有代替真实界面点击复选框、批准按钮或实际模型请求的端到端验证。欢迎在 GitHub Issues 反馈使用问题。

建议第一次使用：在新会话发送 `/focus new 给 README 补充安装说明`，确认三张多选卡里推荐项默认勾选、可以取消勾选并补充自定义项；提交后运行 `/focus status` 查看契约和 `plan` 阶段的工作工具。确认后再 `/focus step execute`，测试结束用 `/focus off`。
