# Agent 协作（Skill / MCP）

2026-11-11 · 0.5.0 起；命令行和 skill 2026-12-11 · 0.11.0 起（[specs/20261211-agent-cli.md](specs/20261211-agent-cli.md)）

Claude Code、Codex 等 Agent 通过 skill + 命令行或 MCP 在 Excalidesk 里画原型、呈现方案；用户在图上直接改或钉批注，点「发回」后 Agent 收到反馈，接着调整或落地。双向，但**发回永远由用户手动点**，不会自动发送。

## 接入

标签栏右侧的「接入 Agent」，或设置（⌘,）→ Agent，可以复制接入命令。路径是本机 App 的实际位置。

推荐 skill：运行一次，所有能跑 shell 的 Agent（Claude Code、Codex 等）都能用，会话里平时只占 skill 的一行描述：

```bash
/Applications/Excalidesk.app/Contents/MacOS/excalidesk install
```

也可以给单个 Agent 加 MCP（Claude Code 的 channels 提醒只有 MCP 有）：

```bash
claude mcp add excalidesk -s user -- /Applications/Excalidesk.app/Contents/MacOS/excalidesk --mcp
```

```bash
codex mcp add excalidesk -- /Applications/Excalidesk.app/Contents/MacOS/excalidesk --mcp
```

两种都装会重复占上下文，装了 skill 就把 MCP 去掉（`claude mcp remove excalidesk -s user`、`codex mcp remove excalidesk`）。

App 没开也没关系：Agent 第一次调用工具时会在后台把它拉起来。设置里能一键关掉 Agent 访问（关掉后所有调用都被拒绝），也能看到当前连着哪些 Agent、各自在干什么。

## 一轮协作

1. Agent `open_drawing` 新建或打开一张图，`draw` / `draw_mermaid` 画方案，一个方案一个 frame，`render_drawing` 自己看一眼。
2. Agent 调 `wait_for_feedback` 等用户。底部 Agent 条上「发回给 Claude Code」变成主按钮。
3. 用户在图上：
   - **直接改**：挪、删、加、改字，都会作为 added / modified / removed 回报；
   - **批注**：选中元素按 **C**（没选就落在画布中间），输入后回车。便签自动连一根虚线箭头指向被批注的元素；
   - Agent 条上「n 条批注」可在未处理的批注之间跳转。
   - 选中一条批注再按 **C** 是改它；改了已处理的批注会重新打开它（Agent 下次 `get_feedback` 看到 `edited: true`）。
   - 批注多了按 **⇧C**（或 Agent 条上的「收起」）收起成小圆点：只改画布上的样子，不写进文件，Agent 照样读得到；悬停小圆点看文字，点一下打开改。见 [specs/20261124-fold-notes.md](specs/20261124-fold-notes.md)。
4. 用户点「发回」。在等的 Agent 立刻拿到：未处理的批注（连同指向的元素）、用户的改动、一张带批注的 PNG。
5. Agent 改图（`update_elements` / `draw` / `delete_elements`），处理完的批注 `resolve_comments` 并附一句回复：便签变灰，显示「✓ Agent: 回复」。

Agent 没在等时点「发回」：先记下来，下次 `wait_for_feedback` / `get_feedback` 会看到 `sent: true`；同时给碰过这张图的 Agent 推一条提醒（`notifications/claude/channel`，只有用 `claude --dangerously-load-development-channels server:excalidesk` 启动的 Claude Code 会话收得到）。也可以直接在 Agent 那边说「看下批注」。

## 工具

| 工具 | 作用 |
|---|---|
| `list_drawings` | 工作区里的图（新的在前）和已打开的标签 |
| `open_drawing` | 打开或新建（`create` + 可选 `dir`），默认后台标签 |
| `read_drawing` | 紧凑 JSON：frames、元素 `{id,type,x,y,w,h,text,…,by}`、批注、`slides`（按放映顺序，带演讲者备注）；并把当前状态记为「看过」 |
| `render_drawing` | 整张 / 一个 frame / 几个元素 → PNG；一个 frame 按 frame 裁切，钉在 frame 外的批注便签不在图里 |
| `draw` | Excalidraw skeleton 格式加元素：`frame` 自动排到已有内容右边，`style` 选 clean / sketch，箭头按 id 绑定；元素带 `"order":"back"` 放到最底层（底板、泳道）；删掉的元素的 id 可以再用。`slide: true` 画在幻灯片上，`notes` 写演讲者备注（见下文「演示文稿」） |
| `draw_mermaid` | Mermaid → 可编辑元素（流程图、时序图等）；`slide: true` 放进一页幻灯片 |
| `update_elements` | 改位置、尺寸、文字 / 标签、颜色样式、箭头头部、图层（`order`: front / back）、链接、frame 名；标签的描边色、透明度跟着形状走；连着的箭头跟着重新走线；挪页时它的备注跟着走；没生效的字段放在 `ignored` 里并说明原因，字段全没生效的元素不算进 `updated` |
| `delete_elements` | 删元素（标签、frame 内容一起）；用户批注不许删 |
| `get_feedback` | 上次看过之后用户的批注（`new` 没见过，`edited` 见过之后用户改了文字）和改动 |
| `wait_for_feedback` | 等用户点「发回」，返回 get_feedback 的内容 + PNG；超时返回「还没有反馈」 |
| `resolve_comments` | 标记批注已处理并回复 |

写操作和用户自己的编辑走同一条保存路径（增量、原子写、历史留档），标签上会出现横幅「Claude Code 改了 n 个元素 · 撤销」。

## 命令行（skill 用）

```bash
excalidesk help                 # 协作流程（就是 MCP 的服务器说明）+ 命令行用法
excalidesk tools [<tool>]       # 工具列表；带名字时打印说明和参数（一行一个，比 JSON schema 短）
excalidesk <tool> [参数…]       # 调工具
excalidesk install | uninstall  # 装 / 卸命令行和 skill
```

- 参数按顺序合并：`key=value`、`{...}`、`@file.json`、`-`（stdin，只有写了 `-` 才读）。`key=value` 的值：schema 里是字符串的字段原样当字符串（`frame=2024` 不会变成数字），其他字段先按 JSON 解析。
- 文本结果打到 stdout；图片存到 `$TMPDIR/excalidesk/<图名>-<时间>.png`，打印 `image: <路径>`。工具报错进 stderr、退出码 1；用法错误退出码 2。
- 一次调用一条短连接。握手带 Agent 名和会话 id：Codex 取 `CODEX_THREAD_ID`，Claude Code 取 `CLAUDE_CODE_SESSION_ID`；别的 Agent 用 `--as <名字> --session <id>` 或 `EXCALIDESK_AGENT` / `EXCALIDESK_SESSION`。host 把同一个会话的连接挂到同一个 Agent 上（同一个名字、基线、「发回」记录、碰过的图），最后一条断开后还保留 10 分钟，所以底部 Agent 栏和小点不会一闪就没，不带 path 的 `wait_for_feedback` 也找得到碰过的图。
- `wait_for_feedback` 默认等 1500 秒。Claude Code 里放后台跑，返回时会话被唤醒；别的 Agent 把 `timeout_seconds` 设得比 shell 的时限短，收到「No feedback yet」再调。在后台等的同时调别的工具不会打断等待，调完 Agent 回到「在等」。
- `install`：`~/.local/bin/excalidesk` 软链接到 App 里的可执行文件；skill 写到 `~/.agents/skills/excalidesk/SKILL.md`（源文件是仓库里的 `skills/excalidesk/SKILL.md`，编进二进制）；有 `~/.claude` 时再建 `~/.claude/skills/excalidesk` 软链接。已经有别人的同名文件就不动，报出来。`uninstall` 只删自己装的。App 启动时发现装的 SKILL.md 是旧版就更新。
- 通过 `~/.local/bin/excalidesk` 不带参数运行时打印帮助，不会在终端里再起一个窗口。
- 沙箱：Codex 默认的 workspace-write 沙箱不许连本地 socket（connect 返回 EPERM），命令行立刻报「A sandbox blocked the connection…」，不去拉 App 干等。Codex 里让它以提权方式重跑这条命令（用户点一次同意），或者在 Codex 配置里给沙箱开网络（`sandbox_workspace_write.network_access = true`，实测开了就能连）。MCP 不受影响：MCP server 由 Codex 自己在沙箱外拉起。

## 图层和「没生效」

- 数组顺序就是图层顺序（从下到上）。`order` 让元素连同标签挪到最下或最上；在 frame 里只在这个 frame 的范围里挪，不跑出 frame 那一段。挪过的元素抬版本、重新分配 fractional index；撤销时连顺序一起复原。
- frame 没有填充：给 frame 设 `backgroundColor` 不会生效，Agent 会在 `ignored` 里看到提示：在 frame 里画个矩形，加 `order: "back"`。不认识的字段、给非箭头设箭头头部、给非 frame 设 `name` 也一样，不再静默忽略。
- 删除是软删除（文件里留着 `isDeleted` 的记录），所以删掉的 id 仍在文件里。`draw` 允许复用这样的 id：新元素的版本压过删除记录（合并时胜出），并放在最上面。

## 演示文稿

2026-11-17 起，设计见 [specs/20261117-presentation-mode.md](specs/20261117-presentation-mode.md)。

- 图里每个 frame 都是一页，先行后列地放映（一行横排就是从左到右）。用户用 演示 → 从当前页开始（⌥⌘P）放映，文件 → 导出 PDF… 导出。
- `draw` 带 `slide: true`：`frame` 是已有的 frame 就画进去，否则在最后一页右边 160 处新建一页 1920×1080 的固定页（`customData.excalidesk.slide`）。元素坐标是页内坐标；不能和 `at` 一起用。`elements` 可以为空（只建页或只写备注）。
- 固定页不撑大：不管哪个工具往里加，伸出页边的元素都列在返回值的 `overflow` 里（放映和 PDF 会裁掉）。普通 frame 照旧撑大。
- `notes`：在页下方 80 处建备注 frame（`customData.excalidesk.notesFor`，和页同宽，高 480，文字长就撑高），已有就替换里面的文字。备注 frame 不算页。
- `read_drawing` 的 `slides`：`[{id, name, x, y, w, h, fixed?, notes?, notesFrame?}]`；`frames` 里的备注 frame 带 `notesFor`。排序和配对在 Rust（`scene.rs`）和前端（`src/shell/slides.ts`）各有一份，规则一样。

## 多个 Agent

- 一条 socket 连接就是一个 Agent，名字取自 MCP 握手的 `clientInfo`（claude-code → Claude Code，codex → Codex）。
- Agent 碰到的图在**后台标签**打开，不抢当前标签；标签右侧一个紫点，切过去就消失。
- **Agent 在用的小点**（2026-12-05 起，[specs/20261205-agent-presence.md](specs/20261205-agent-presence.md)）：连着的 Agent 碰过的图，标签标题前、侧边栏文件图标右下角各有一个小点，颜色和底部 Agent 栏的状态点一样：紫色呼吸 = 正在操作这张图（工具一开始 host 就把 `AgentView.path` 设成它），橙色 = 在等反馈，绿色 = 连着但没在动它。悬停看是哪个 Agent、在干什么；Agent 断开就没了。判断在 `src/shell/presence.ts`。
- 用户改名（侧边栏或双击标签）：host 把 Agent 碰过的图、基线、「发回」记录、在等的 `wait_for_feedback` 都换成新路径（`Host::renamed`），小点跟着走，在新名字上点「发回」照样唤醒。Agent 再用旧路径会得到「不存在」，`list_drawings` 能看到新名字。
- 同一张图的操作按到达顺序串行，不同的图并行。实测两个 Agent 同时各画 3 个 frame 到两张不在前台的图，互不干扰。
- 两个 Agent 改同一张图也行：反馈状态（基线、有没有收到「发回」）按「Agent 名 + 图」分开记，用户点一次「发回」，碰过这张图的每个 Agent 都能收到；正在等的被唤醒，没在等的收到提醒。
- 用户和 Agent 同时改：Agent 的写操作先等保存和留档做完，再**同步地**读画布、算改动、放进去，中间不让出线程，所以不会盖掉用户刚做的编辑（包括挪了同一个元素）。用户在 Agent 操作途中关掉这张图，这次操作作废并告诉 Agent 重试。
- 元素记作者：`customData.excalidesk.by`。

## 「只回报用户的改动」

每个 Agent 看过的每张图都有一份基线（简化后的元素快照，按「Agent 名 + 图」存在状态目录 `mcp/` 下）。`read_drawing`、`get_feedback` 会刷新它；Agent 自己写入的元素直接并进基线，所以回报里只有用户做的事。比较时忽略 2px 以内的位置抖动。

## 架构

```
Agent ──stdio MCP──▶ excalidesk --mcp ─────┐
                                           ├─Unix socket──▶ Excalidesk App ──事件──▶ 前端（Excalidraw）
Agent ──shell──▶ excalidesk <tool> …（每次一条）┘
```

- `excalidesk <tool> …`（`src-tauri/src/mcp/cli.rs`）：命令行，和 bridge 共用连接、拉起 App 的代码。说明文字不另写：流程是 `INSTRUCTIONS`，工具说明和参数来自 `tools()`。
- `excalidesk --mcp`（`src-tauri/src/mcp/bridge.rs`）：用 rmcp 实现 stdio MCP server，只做转发。协议版本封顶 2025-11-25，声明实验能力 `claude/channel`；长时间等待时每 15 秒发一次 progress，避免 Claude Code 的 stdio 空闲超时。
- socket：`~/Library/Application Support/dev.jim.excalidesk/mcp.sock`，权限 0600，可用 `EXCALIDESK_MCP_SOCKET` 覆盖（测试用）。线上格式是一行一个 JSON。已有一个 Excalidesk 在服务时，后开的（比如开发版）让出。
- App 侧（`src-tauri/src/mcp/host.rs`）：路径检查、基线、等待和发回；需要画布的操作发事件给前端执行（`src/shell/agent.ts`），前端回 `mcp_reply`。
- 简化场景、算差异（`src-tauri/src/mcp/scene.rs`）在 Rust 里，有单元测试。

## 边界

- 只能读写工作区文件夹里的图，或者已经在标签里打开的图。路径先 `canonicalize` 再判断，符号链接绕不出去。
- socket 只有当前用户能连。
- 批注存在 `.excalidraw` 文件里（`customData.excalidesk.comment`），所以跟着文件走（iCloud、git、别的设备都看得到）；导出 PNG / SVG 时自动去掉，用 excalidraw.com 打开就是普通便签。
- 批注快捷键 C、⇧C：Excalidraw 只在 ⌘⌥C、⌥⇧C 上用了 C，单按 C 和 ⇧C 都是空的。

## 验证

- `cargo test --lib mcp`：15 个（场景简化、差异、基线吸收、参数解包、新文件夹路径解析、协议往返、工具 schema、放映顺序、备注配对、固定页标记、批注 `edited`、改名后路径跟着走）。
- `bench/mcp-e2e.py`：真 App + 真 `--mcp` 进程，临时工作区和单独 socket，58 步全过（2026-12-05 加了改名 3 步：用户改了 Agent 正在等的图，在新名字上发回照样唤醒、基线跟着搬、新路径照常读）；之前 55 步（2026-11-17 加了幻灯片 12 步）；当初是 43 步全过（新加了图层、复用 id、`ignored`、箭头头部 12 步，核对文件里的数组顺序和 index 一致）。App 以 `--mcp-selftest` 启动，Agent 一进入等待，前端就替用户给 id 为 `login` 的元素加批注并点「发回」（只演一次）。覆盖：握手、新建、画（含元素被编码成字符串）、重复 id、Mermaid、读、渲染、外部修改算用户改动、等待并收到批注、两个 Agent 各自收到同一次发回、改图、加 / 去标签、不许删批注、处理批注、Agent 自己的改动不回报、工作区外拒绝（不建文件夹）、同时新建同名图、两个 Agent 并行、改名后路径跟着走。
- 浏览器预览里用 `window.__agent` 验过并发场景：Agent 写入途中用户加元素、挪同一个元素、删 frame 时里面的批注、同一批先加标签再挪容器、操作途中关掉图。
- Codex 审了 3 轮（`codex review --uncommitted`，后两轮只看修复）：第 1 轮 9 条、第 2 轮 6 条、第 3 轮 1 条，全部修了；没有留下未修的。
- 用真 Agent 跑过一轮：`codex exec`（临时 `-c mcp_servers.excalidesk…`，没改全局配置）画了手机登录页 → 等反馈 → 收到「make the button green」→ 改绿 → 回复并处理批注。它第一次把元素编码成 JSON 字符串传进来被拒，之后服务端改成自动解包。
- `claude -p` 那轮没跑成：本机 Claude Code CLI 的登录过期了。
- 老的端到端自测 22 步照旧全过；`--selftest` 模式不再监听 MCP socket，免得 Agent 连到测试实例上。

## 没做

- 自动发回（按要求不做）。
- 命令行没有 channels 提醒：没有常驻连接。Agent 没在等时点「发回」照样记下来，下次 `get_feedback` / `wait_for_feedback` 看到 `sent: true`。
- 批注的回复线程：现在是一条批注 + Agent 一句回复。
- Windows / Linux：socket 路径和后台拉起 App 只写了 macOS。
