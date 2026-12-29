# 题签 · Codex Threadmark

**让你在「优先事项」里一眼认出项目和任务。** 题签把当前 Codex 对话整理成 `项目名称 | 任务主题`，让同一任务从讨论到实现都能沿用同一个标题。

*Project-first titles for local Codex chats on Windows. Use a short category for standalone questions, verify the visible title, and sync a stale sidebar on request. No separate naming model or background service.*

**[v1.1.2 发布说明](docs/releases/v1.1.2.md)** · [下载源码](https://github.com/iFryRice/codex-threadmark/archive/refs/tags/v1.1.2.zip) · [从旧版升级](#从旧版升级)

- **[日常提问自动分类](#项目名称与隐私)**　有明确项目时沿用项目名。独立提问没有项目归属时，可用「硬件」「软件」等短分类。
- **[旧标题按需同步](#旧对话仍显示原名)**　当保存的名称和桌面显示不一致时，先核对侧栏与顶部，再按需同步当前对话。后台 Hook 不操作窗口。

| 侧栏里原来的标题 | 用题签整理后 |
| --- | --- |
| 为 Orchid 项目设计一套展品编号规则 | `Orchid \| 展品编号规则` |
| 帮我检查一下最近的构建 | `Atlas \| 构建失败排查` |
| 继续讨论昨天的实验 | `示例评测 \| 模型输出评估` |
| 有线和无线鼠标怎么选 | `硬件 \| 鼠标选购` |

上表展示任务明确后的标题示例。题签只在当前对话工作，不批量整理历史。手动模式默认保留已有标题。自动模式可接管新会话的空标题和与首条消息预览严格匹配的占位标题。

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
| 整理新会话的空标题或首句占位名 | [自动命名](#自动命名) | 新建时提示，得到候选后异步写入 |

## 从旧版升级

如果你通过 Git 安装并跟踪 `main`，可在原目录运行 `git pull --ff-only`。需要固定版本时，使用上方 v1.1.2 源码。保留原目录中的 `projects.local.json` 和 `.state/`，它们分别存放个人映射和恢复记录。

- 只用手动技能且安装路径不变时，更新源码即可。
- 从 [v1.1.1](docs/releases/v1.1.1.md) 或 [v1.1.0](docs/releases/v1.1.0.md) 升级时，自动命名仍使用原有的两条 Hook 命令。更新并审阅源码后，运行 `.\Enable-Threadmark.ps1 -Action Check`。如果 `StartupRegistered` 和 `WriterRegistered` 均为 `True` 且命令路径未变，无需重新安装。
- 如果只注册过启动处理器，请按[自动命名](#自动命名)一节执行 `Enable` 和 `Check`，补齐写入处理器并在 Codex 中审核。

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
| `$threadmark 核对侧栏` | 只读核对已打开的对话顶部和侧栏 |
| `$threadmark 同步当前对话的旧标题` | 核实旧名后通过桌面标题菜单同步一次 |
| `$threadmark 恢复原标题` | 仅恢复题签成功替换过的非空标题 |

技能的 `allow_implicit_invocation` 设为 `false`。如果已打开的对话中暂时找不到入口，可在下次新开对话时检查。详见 [Codex 技能文档](https://developers.openai.com/codex/skills/)。

## 自动命名

这是独立的可选功能。安装前请先审阅 [启动脚本](auto-start.mjs)、[命名提示](src/startup.mjs)、[写入脚本](auto-write.mjs) 和 [标题保护逻辑](src/threadmark.mjs)。需要本机原生 `codex.exe`，可通过 `-CodexPath` 指定绝对路径。

```powershell
.\Enable-Threadmark.ps1 -Action Enable
.\Enable-Threadmark.ps1 -Action Check
```

1. 在 Codex 桌面端 **设置 → Hooks** 或 CLI 的 `/hooks` 中分别审核两条命令。只信任已审阅的命令及其加载的本地代码。
2. 新建本地对话，发出目标明确的请求，例如「为 Atlas 项目设计导出文件的命名规则」。可能得到 `Atlas | 导出文件命名`。侧栏显示可能晚于接口保存。
3. 如未改名，先确认两个处理器均已信任。需要替换受保护的标题时，请在该对话中明确调用手动技能。

| 处理器 | 执行时机 | 职责 |
| --- | --- | --- |
| `SessionStart` · `^startup$` | 新建主会话 | `auto-start.mjs` 给当前模型一条命名提示。模型理解任务后执行 `rename.mjs auto`，只输出候选，无需访问 Codex 状态库 |
| `PostToolUse` · `^Bash$` | 本地 Shell 命令完成后异步运行 | `auto-write.mjs` 只接受与本项目模板、候选输出、启动标记及当前目录一致的请求。以注册时固定的程序启动短时 App Server，检查标题并在写入后回读 |

注册脚本向用户级 `hooks.json` 补齐缺少的项，修改前备份至 Codex 目录下的 `threadmark-backups`。`Check` 只检查注册。未信任的处理器不会生效。写入端会收到匹配 Shell 事件的命令及输出，普通命令只做本地筛选，不执行输入，不记日志，不启动 App Server。每次筛选有一次短时进程开销，没有额外的命名模型或常驻服务。

启动提示要求模型在提出候选后单独调用一次 `receipt`。它只检查本会话的本地保存记录，合计等待约 1.8 秒以内，让写入有机会在桌面端处理本轮完成事件前结束。未确认时继续原任务，不会重新写入。独立 App Server 无法向已打开的桌面窗口强制推送刷新。后台创建的对话、长时间运行的轮次以及异步写入超时的对话仍可能延迟显示。

### 旧对话仍显示原名

独立 App Server 保存后，已打开的窗口有时会继续显示旧标题。按下面的顺序处理。

1. 打开目标对话并让对应的侧栏行可见，输入 `$threadmark 核对侧栏`。此步骤只读。
2. 若返回 `stale`，确认旧标题对应的就是当前对话，再输入 `$threadmark 同步当前对话的旧标题`。让 Codex 保持前台，将焦点移出聊天输入框，保持键鼠空闲至少 3 秒。
3. 只有 `visible` 表示两处标题都已核对。若结果为 `unconfirmed`，先重新核对，避免重复写入。

| 结果 | 含义 |
| --- | --- |
| `visible` | 桌面顶部、可见侧栏行和保存的标题一致 |
| `stale` | 两处都精确匹配可以核实的旧名 |
| `busy` | 前台、键鼠或编辑状态不适合操作 |
| `protected` / `unavailable` | 原名、身份、窗口或控件条件不足，未确认同步 |
| `unconfirmed` | 无法确认同步结果，请重新核对 |

使用 CLI 时，在目标 Codex 主会话的原工作目录里运行 `node $tool sidebar` 核对。仅在确认需要同步时运行一次 `node $tool sidebar --sync`。`$tool` 是 `rename.mjs` 的绝对路径。

[同步脚本](src/sidebar.ps1) 使用本机 Windows PowerShell 和 UI Automation 调用 Codex 的「重命名」菜单，核对标题框原文后填入已保存的名称，再让标题框失去焦点以保存。它不发送按键、不切换会话、不改聊天输入，也不会随后台 Hook 运行。

桌面控件没有可核对的会话 ID。工具要求侧栏行和顶部按钮各有且仅有一个匹配，**遇到同名疑问请勿同步**。仅支持匹配当前 Windows 控件布局的中文或英文重命名菜单。无法核实旧名、存在多个匹配窗口或控件不可用时，请在 Codex 中手动确认。

### 自动写入边界

- 只处理新建的本地主会话。检查身份、目录、启动标记和创建时间。标记在启动后一小时内有效，启动与创建时间差限两分钟。恢复旧对话、分叉和子代理无资格。模型未提议、命令被改写或输出不符合约定时不写入。
- 空标题可填写。对于 Windows 桌面端的首句占位名，按实测版本的显示方式合并预览中的空白，超过 60 个 UTF-16 单元时保留前 59 个单元，避免切断代理对，去掉末尾空格并加 `…`。只有保存的标题与结果逐字一致时才允许替换。
- 默认保留带竖线的标题。唯一例外是能够逐字核实的[引用占位名](#引用旧对话)。
- App Server 不提供标题作者。人工标题恰好等于同一首句占位名时，程序也无法区分。不同客户端版本可能采用其他规则。题签不猜测来源，不依靠“几秒内生成”判断。
- 每个会话只自动接管一次，写入前再次核对，写入后回读。接口没有原子条件更新，极短时间内并发改名仍有竞争风险。后续名称变化不会触发自动纠正。

详见 [Codex Hooks 与信任机制](https://developers.openai.com/codex/hooks/#review-and-trust-hooks) 和 [App Server 接口](https://developers.openai.com/codex/app-server/)。

### 引用旧对话

在新对话的第一条消息开头插入一条 Codex 对话引用，随后写下新请求。题签只看链接中显示的标题和新请求，不打开引用，也不改动旧对话。

假设引用的标题是 `Atlas | 图书清单`，当前目录没有项目映射。

| 引用后的新请求 | 可能的结果 |
| --- | --- |
| 沿用这个项目，设计借阅表。 | `Atlas \| 借阅表设计` |
| 为 Orchid 项目设计展品编号。 | `Orchid \| 展品编号` |
| 只有引用，没有新请求 | 保留原有的结构化标题 |

题签会检查开头是否只有一条符合格式的对话链接，链接文字是否为 `项目名称 | 任务主题`，以及预览中能否看到后续请求。对已有标题，必须与「引用标题 + 请求预览」逐字一致才允许替换。仅在正文中输入竖线、引用多条对话或现名与预览有一字之差，均不满足这条例外。引用中的项目名不能单独覆盖冲突的目录映射。

## 项目名称与隐私

自动命名时，模型提取项目原名和任务主题。程序用首条消息预览核对项目名，再按 `aliases` 统一简称。假设工作目录映射到 Atlas，下面三条虚构请求展示了项目名的选择。

| 首条消息 | 自动命名示例 |
| --- | --- |
| 为 Orchid 项目设计展品编号规则 | `Orchid \| 展品编号规则`，明确指定的项目优先 |
| 设计展品编号规则 | `Atlas \| 展品编号规则`，沿用目录映射 |
| 比较 Orchid 项目和 Atlas 项目的编号规则 | 跳过，保留当前标题 |

没有明确项目名或可沿用的引用时，程序先查 `paths` 中匹配最具体的目录（包含子目录），再查已配置的目录别名。用户仅提及某个名称且与目录映射冲突时会跳过。

独立日常提问由当前会话模型另给一个简短的 `category`，如硬件、软件、科研或 AI工具。分类限 2 至 8 个汉字、英文字母或数字，不能以数字开头。仅在没有项目名、没有匹配的目录或别名、首条预览可核对且没有对话引用时，分类才用于标题前缀。磁盘根目录和系统识别的用户主目录不使用分类。归属有冲突或缺少可靠前缀时跳过。分类不会写入项目映射。

手动命名和预览仍优先采用明确传入的项目名，并允许用去掉日期和版本号的文件夹名兜底。标题省略阶段、角色和日期。

编辑 [settings.json](settings.json) 可调整宽度提醒。默认建议项目、主题、总标题分别不超过 8、12、16 个汉字宽度，ASCII 按半个汉字估算。超限只提示，不截断。

公共别名放在 [projects.json](projects.json)。个人目录和别名可在项目根目录新建 `projects.local.json`，例如下面这个虚构项目。

```json
{
  "paths": { "X:/Demo/Workspace/Example": "示例项目" },
  "aliases": { "example-ui": "示例前端" }
}
```

- 程序请求单条会话元数据，不读取完整轮次。首条消息预览仅在内存中用于核对项目名并计算占位名。程序不枚举历史或直接写入 Codex 数据库。
- 恢复记录位于项目下的 `.state/`，包含线程 ID、新标题和格式版本。手动替换会保存明文原名，自动替换首句占位名只保存其指纹。恢复时须再次用预览核对指纹。仅在本地使用可信目录。该目录及个人配置均已被 Git 忽略，请勿另行上传。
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
| `proposed` | 候选已生成，不能据此判断异步写入成功 |
| `saved` / `unconfirmed` | 已看到回读成功后的本地记录，或限时内未确认。这两种结果均不证明桌面侧栏已刷新 |
| `APP_SERVER_CLOSED` | 检查宿主运行环境和 Codex 用户目录访问权限，勿直接改数据库 |
| `protected` / `unchanged` | 保留现名或名称已一致 |
| `renamed` / `restored` | 写入后回读成功 |
| `no_record` / `no_original_name` | 无恢复记录，或原名为空。当前实测接口无法清空标题 |
| `external_change` / `uncertain` | 检测到外部修改或写入结果未确认，禁止自动覆盖 |
| `NO_ROOT` / `THREAD_MISMATCH` | 无法确认当前根会话，请检查调用环境与工作目录 |
| `UNVERIFIED` / `BUSY` | 先查状态并等待已有任务结束，避免重复写入或删除恢复记录 |

## 停用与卸载

在项目目录中按需执行对应命令。停用自动命名只移除题签的启动和写入处理器。卸载手动入口只移除匹配项目的目录联接。源码、恢复记录和已有对话标题都会保留。请在移动工程前先移除已注册的入口。

```powershell
.\Enable-Threadmark.ps1 -Action Disable
.\Register-Threadmark.ps1 -Action Remove
```

## 验证

```powershell
node --test tests/*.test.mjs
node tests/isolated.integration.mjs (Get-Command codex.exe).Source
```

如果只有 npm 包装器，第二条命令请直接传入 Codex 原生 `codex.exe` 的绝对路径。测试基于 Windows、Node.js 24.18、Codex CLI 0.179.0。隔离集成测试使用临时 Codex 用户目录和真实本地 App Server，以本机回环地址模拟模型响应，向两个处理器传入模拟的 Hook 事件。测试覆盖空名、首句占位名、引用、项目优先、自动分类、保存确认、恢复和跨会话保护。侧栏测试使用模拟的桌面控件返回值，验证命令参数与中文标题传递。测试不请求外部模型，也不操作真实桌面。
