# 题签 · Codex Threadmark

让 Codex「优先事项」里的对话按项目一眼可辨。

```text
Codex | 会话自动命名
示例评测 | 模型输出评估
Atlas | 双语翻译优化
```

题签由当前对话里的 Codex 提炼任务目标，Node.js 程序验证字段、核对会话身份，通过本地 [App Server](https://developers.openai.com/codex/app-server/) 写入标题。每次只处理一个当前主会话，无需后台服务或额外模型调用。

## 直接使用

在目标对话中输入以下任意一句。入口仅在明确调用时启用。

```text
$threadmark 预览
$threadmark 给本对话命名
$threadmark 根据内容替换当前已有标题
$threadmark 查看状态
$threadmark 恢复原标题
```

- 默认保留任何已有标题，包括 Codex 自己生成的标题。只有明确要求**替换当前已有标题**时，才会在首次接管前核对完整原名并尝试写入。已被题签处理过的对话不会反复改名。
- 若你后来手动改名，题签发现名称不同就不再写入或恢复。念头变了、想再换标题时可直接在桌面端重命名。
- 恢复要求有题签写入成功的记录、非空原名，且现名仍是当时写入的标题。恢复后不再自动接管。工具安装前的修改无法撤销。
- 新建的对话不会因为安装本工具而自动触发。没有添加全局 Hooks，未启动常驻进程。没有开启历史会话整理。

## Windows 安装和检查

已在 Windows、Node.js 24 和 Codex CLI 0.179.0 实测。需要本地 Codex 主会话及可用的 App Server。无第三方运行依赖，无需 npm install。在源码目录使用 PowerShell 7。

```powershell
.\Register-Threadmark.ps1 -Action Install
.\Register-Threadmark.ps1 -Action Check
node .\rename.mjs preview --project Codex --topic 会话自动命名
```

注册程序只创建一个指向项目目录的用户级目录联接 `$HOME\.agents\skills\threadmark`，不覆盖同名文件。技能元数据设置 `allow_implicit_invocation: false`，实际加载时间由客户端决定。若已打开的对话暂时找不到入口，可在下次新开对话时检查，或显式要求 Codex 读取本目录的 `SKILL.md`。详见 [Codex 技能文档](https://developers.openai.com/codex/skills/)。

卸载入口时在源码目录运行 `.\Register-Threadmark.ps1 -Action Remove`。只移除经核验的目录联接，原项目和恢复记录保留。若要移动工程，先移除入口，移动后重新注册。

## 命名规则

- 始终使用 `项目名称 | 任务主题`，半角竖线左右各一个半角空格。省略日期、角色、任务阶段和状态。
- 任务主题概括长期目标。信息不足时返回 `deferred`，可以在目标明确后再调用。
- 优先取模型提供的项目简称，然后匹配最具体的目录映射、已知上层项目别名及当前目录名。识别日期前缀和版本后缀。Inbox 等通用工作区需要明确可辨的项目。
- 默认项目、主题、总标题的建议宽度分别是 8、12、16 个汉字，ASCII 按半个汉字估算。超限只给提示，不硬截断。见 [settings.json](settings.json) 和 [projects.json](projects.json)。
- 支持在根目录创建仅本机使用的 `projects.local.json`，用以下结构补充映射。不要提交个人目录、项目隐私或真实病例信息。

```json
{
  "paths": { "D:/Work/Research/Trial": "研究A" },
  "aliases": { "my-benchmark": "模型评测" }
}
```

## CLI 和结构化输入

`preview` 可在普通终端运行。其余操作依赖当前 Codex 主会话的环境变量及原工作目录。调用时保持该工作目录不变，使用脚本绝对路径。以下示例假设已注册入口。

```powershell
$tool = Join-Path $HOME '.agents\skills\threadmark\rename.mjs'
node $tool status
'{"ready":true,"project":"Codex","topic":"会话自动命名"}' | node $tool preview --stdin
node $tool apply --project Codex --topic 会话自动命名
```

`--stdin` 接受 UTF-8 编码的一份 JSON，仅允许 `project`、`topic`、`ready`。不接收会话 ID、路径、任意命令或覆盖授权。只有用户明确要求替换某个既有标题时才使用下面的命令，原名必须精确匹配。

```powershell
node $tool apply --project Codex --topic 会话自动命名 --expect '分析一下'
```

如要恢复则运行 `node $tool restore`。所有操作返回 JSON。退出码为 0 只代表已完成判断，调用方还须检查状态。

| 返回值 | 含义 |
|---|---|
| preview / deferred | 已生成候选，或信息尚不充分 |
| protected / unchanged | 保留原名，或标题已匹配 |
| renamed / restored | 写入后读回一致 |
| no_record / no_original_name / already_original | 无记录、原名为空或已是原名 |
| status 查询中的 named / original / untitled | 当前为题签标题、原名或空名 |
| external_change / uncertain | 名称已在外部修改，或上次写入结果未确认 |
| error | 退出码 1，先排查原因，避免自动重试 |

## 数据与边界

- 程序只请求当前线程的元数据，明确关闭完整轮次读取，丢弃接口附带的预览。不会枚举对话或直接操作 Codex 数据库。无需联网获取命名建议。
- 要求线程 ID、会话 ID、调用来源及工作目录与本地根会话一致。跳过分叉、子代理、临时会话和存储位置不明的线程。无权访问 App Server 时按宿主提示处理，禁止伪造环境。
- `.state/` 保存每个已处理线程的 ID、旧标题、新标题和格式版本，文件为本地明文。限制并发写入。写入前暂存为 `.pending`，成功后转正，恢复后标记为 `.restored`。这些文件和本机映射已加入忽略规则，请勿共享。不要在标题中包含敏感信息，规则检测无法识别所有隐私。
- 目前接口没有提供可靠的标题作者标识。写入前再次核对只能减小并发风险，仍应避免同时手动改名。原名为空时当前版本的接口无法清空标题。侧栏更新可能有延迟。
- `UNVERIFIED` 先查 `status`。结果不明时保留记录，不自动再次写入。若出现 `BUSY`，先等同一会话的任务结束，确认没有进程正在执行后再检查该线程对应的锁文件。不要删除恢复记录来绕过保护。

## 验证

```powershell
node --test tests/*.test.mjs
node tests/isolated.integration.mjs (Get-Command codex.exe).Source
```

第一组覆盖命名、CLI、单会话保护、并发和 RPC 故障。第二组使用临时 CODEX_HOME 创建一条独立测试线程，验证默认保护、改名、跨进程回读和恢复，不发起模型轮次。仅清理本次测试创建的临时目录。
