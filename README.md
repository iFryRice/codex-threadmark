# 题签 · Codex Threadmark

**让你在「优先事项」里一眼认出项目和任务。** 题签把当前 Codex 对话整理成 `项目名称 | 任务主题`，让同一任务从讨论到实现都能沿用同一个标题。

*Project-first titles for local Codex chats on Windows. Use the current conversation to suggest a name, preview it, or opt into naming new untitled chats. No separate model calls or background service.*

| 侧栏里原来的标题 | 用题签整理后 |
| --- | --- |
| 分析一下 | `Codex \| 会话自动命名` |
| 帮我检查一下最近的构建 | `Atlas \| 构建失败排查` |
| 继续讨论昨天的实验 | `示例评测 \| 模型输出评估` |

上表展示明确要求替换已有标题时的效果。**默认保护所有已有标题**，包括 Codex 先生成的标题。题签只在当前对话工作，不批量整理历史。

## 一分钟试用

在 Windows 上使用 PowerShell 7.2+、Node.js 24 和支持 App Server 的本地 Codex。无需安装 npm 依赖，也无需提供新 API Key。

```powershell
git clone https://github.com/iFryRice/codex-threadmark.git
Set-Location -LiteralPath .\codex-threadmark
node .\rename.mjs preview --project Codex --topic 会话自动命名
```

预览完全离线。结果中的 `title` 应为 `Codex | 会话自动命名`。从以下两种方式中选择一种，也可以同时使用。

| 想做什么 | 安装入口 | 何时运行 |
| --- | --- | --- |
| 自己挑选需要整理的会话 | [手动技能](#手动技能) | 明确调用 `$threadmark` 时 |
| 为新建且还没有标题的会话命名 | [自动命名](#自动命名) | 仅在新会话启动时注入一次提示 |

## 手动技能

在源码目录中运行以下命令。脚本创建一个指向当前项目的目录联接，拒绝覆盖已有的同名入口。

```powershell
.\Register-Threadmark.ps1 -Action Install
.\Register-Threadmark.ps1 -Action Check
```

接着在**目标 Codex 对话**中输入一句话。

| 输入 | 动作 |
| --- | --- |
| `$threadmark 预览` | 根据已有上下文建议标题，不写入 |
| `$threadmark 给本对话命名` | 仅在尚无标题时尝试写入 |
| `$threadmark 根据内容替换当前已有标题` | 初次接管前核对准确原名，再尝试替换 |
| `$threadmark 查看状态` | 显示当前标题和能否恢复 |
| `$threadmark 恢复原标题` | 仅恢复题签成功替换过的非空标题 |

技能的 `allow_implicit_invocation` 设为 `false`。如果已打开的对话中暂时找不到入口，可在下次新开对话时检查。详见 [Codex 技能文档](https://developers.openai.com/codex/skills/)。

## 自动命名

这是独立的可选功能。安装前可以先读 [启动脚本](auto-start.mjs) 和 [向当前模型提供的提示](src/startup.mjs)。

```powershell
.\Enable-Threadmark.ps1 -Action Enable
.\Enable-Threadmark.ps1 -Action Check
```

1. 在 Codex 桌面端的 **Settings → Hooks** 或 CLI 的 `/hooks` 中审核新增的 `SessionStart` 命令。核对它调用本项目的 `auto-start.mjs`，匹配器为 `^startup$`。只信任你已审阅的命令。未信任时 Codex 会跳过该 Hook。
2. 新建本地对话，发出目标明确的请求，例如「为 Atlas 项目设计导出文件的命名规则」。任务明确且标题仍为空时，可能得到 `Atlas | 导出文件命名`。
3. 如果保留了客户端原标题，先用 `$threadmark 预览` 查看建议。需要更换时明确要求替换。不要为了让工具生效而删除已有标题。

**自动命名的工作方式**

- 注册脚本向用户级 `hooks.json` 追加一个处理器。修改已有文件前备份到用户 Codex 目录中的 `threadmark-backups`。已有配置与新入口独立。Check 只核对注册，不代表已经信任。
- 启动时只返回命名提示，由当前会话的模型在理解任务后调用本地工具。没有另起模型或常驻进程。提示及工具调用会占用当前会话的少量上下文，执行权限由宿主管理。
- 只处理本地新主会话。恢复、压缩、清空、分叉和子代理不参与。程序会核对会话身份、目录和创建时间，启动标记有效期一小时。信息不足时保留原状。
- **客户端可能先产生标题**。接口不能可靠区分人工和系统标题，因此自动模式只填写空名。已有标题、模型未调用工具、权限受限或启动标记过期时均可能跳过。侧栏显示也可能晚于接口保存结果。
- 每个会话只接管一次。后续手动改名时，题签若发现当前名称不同，就停止写入或恢复。接口没有原子条件更新，写入前复核可减少同时改名的风险。

详见 [Codex Hooks 与信任机制](https://developers.openai.com/codex/hooks/#review-and-trust-hooks) 和 [App Server 接口](https://developers.openai.com/codex/app-server/)。

## 项目名称与隐私

项目优先使用用户明确指定的简称，其次匹配最长目录映射、已知上层目录别名及当前目录名。去掉日期前缀和常见版本尾缀。在 Inbox 等通用工作区中，依据对话的实际对象命名。主题概括长期目标，省略阶段、角色和日期。

编辑 [settings.json](settings.json) 可调整宽度提醒。默认建议项目、主题、总标题分别不超过 8、12、16 个汉字宽度，ASCII 按半个汉字估算。超限只提示，不截断。

公共别名放在 [projects.json](projects.json)。个人目录和别名可在项目根目录新建 `projects.local.json`，例如下面这个虚构项目。

```json
{
  "paths": { "X:/Demo/Workspace/Example": "示例项目" },
  "aliases": { "example-ui": "示例前端" }
}
```

- 程序请求单条会话元数据，不读取完整轮次，丢弃接口附带的预览，不枚举历史或直接写入 Codex 数据库。
- 恢复记录位于项目下的 `.state/`，包含线程 ID、旧标题、新标题和格式版本，以明文保存。仅在本地使用可信目录。该目录及个人配置均已被 Git 忽略，请勿另行上传。
- 不要在标题中输入敏感信息。内置检测只能识别部分可疑内容。工具无需外部命名服务，Codex 自身的模型与数据设置仍然生效。

## CLI 与故障排查

只有 `preview` 可以在普通终端独立运行。其余命令需要当前 Codex 本地主会话提供的身份和可执行文件路径。保持原工作目录不变，使用脚本绝对路径。以下示例假设已注册手动技能。

```powershell
$tool = Join-Path $HOME '.agents\skills\threadmark\rename.mjs'
node $tool status
'{"project":"Atlas","topic":"导出文件命名","ready":true}' | node $tool preview --stdin
node $tool apply --project Atlas --topic 导出文件命名
```

仅当用户明确要求替换指定原名时，才给 `apply` 追加 `--expect '完整原名'`。恢复使用 `node $tool restore`。不接受自选会话 ID。自动入口不能使用 `--expect`。

| 结果或错误 | 如何理解 |
| --- | --- |
| `preview` / `deferred` | 已生成候选或需要更明确的任务 |
| `protected` / `unchanged` | 保留现名或名称已一致 |
| `renamed` / `restored` | 写入后回读成功 |
| `no_record` / `no_original_name` | 无恢复记录，或原名为空。当前实测接口无法清空标题 |
| `external_change` / `uncertain` | 检测到外部修改或写入结果未确认，禁止自动覆盖 |
| `NO_ROOT` / `THREAD_MISMATCH` | 无法确认当前根会话，请检查调用环境与工作目录 |
| `UNVERIFIED` / `BUSY` | 先查状态并等待已有任务结束，避免重复写入或删除恢复记录 |

## 停用与卸载

在项目目录中按需执行对应命令。停用自动命名只移除题签的启动处理器。卸载手动入口只移除匹配项目的目录联接。源码、恢复记录和已有对话标题都会保留。请在移动工程前先移除已注册的入口。

```powershell
.\Enable-Threadmark.ps1 -Action Disable
.\Register-Threadmark.ps1 -Action Remove
```

## 验证

```powershell
node --test tests/*.test.mjs
node tests/isolated.integration.mjs (Get-Command codex.exe).Source
```

如果只有 npm 包装器，第二条命令请直接传入 Codex 原生 `codex.exe` 的绝对路径。测试基于 Windows、Node.js 24.18、Codex CLI 0.179.0。隔离集成测试使用临时 Codex 用户目录和真实本地 App Server，模拟启动事件与模型输出，验证命名、恢复、重复调用和跨会话保护。它不发起模型轮次，也不能代替桌面端审核后的实际触发验证。
