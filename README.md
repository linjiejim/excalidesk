# Excalidesk

一个快、离线优先的 [Excalidraw](https://github.com/excalidraw/excalidraw) macOS 桌面版，基于 Tauri 2。官网：<https://excalidesk.linjiejim.com/>

- **文件就是标准 `.excalidraw`**：工作区就是普通文件夹，excalidraw.com、Obsidian 插件、git 都能直接用
- **iCloud Drive 同步**：把工作区放进 iCloud Drive 即可；显示上传 / 下载状态，外部修改按元素自动合并
- **120Hz**：解除 WKWebView 默认的 60fps 限制，ProMotion 屏上平移、手绘和 Chrome 一样跟手
- **增量保存**：编辑时只把变了的元素交给 Rust，大图保存不卡主线程
- **本地历史版本**：自动留档，合并前先备份，一键恢复或另存为副本
- **和 Agent 协作（Skill / MCP）**：Claude Code、Codex 在图上画原型和方案，你改图或按 C 钉批注，点「发回」让它接着改；多个 Agent 可同时改不同的图，侧边栏和标签上的小点标出哪张图有 Agent 在用
- **演示**：每个 frame 是一页，⌥⌘P 全屏放映（方向键翻页、K 激光笔、N 看备注），演讲者备注放在页下方的备注 frame 里；导出 PDF 一页一张。Agent 可以直接画一整套幻灯片
- **边界情况都兜住**：iCloud 冲突版本自动合并；文件在外部被删除或移走时暂停保存，不会把它写回来
- **iPhone 预览**（`mobile/`，Expo）：选 iCloud 云盘里的文件夹就能看，渲染和桌面端一模一样，双指缩放、按页看幻灯片和备注、搜图里的文字；只看不改（[mobile/README.md](mobile/README.md)）
- 中英双语、浅色 / 深色 / 跟随系统（设置 ⌘,）
- 侧边栏：右键菜单、双击改名、拖动调整工作区顺序、按修改时间 / 创建时间 / 名称排序
- 标签页（双击改名）、原生菜单、双击打开、PNG / SVG / PDF 导出
- 历史版本是叠在画布右侧的浮层，开关时画布不变窄

> 状态：早期版本，目前只支持 macOS 13+。

## 更新

装好之后 Excalidesk 会从 GitHub Releases 自己更新：启动时和之后每隔几小时查一次最新 release，在后台下载，用 App 里内置的公钥验签，装好后提示重启（重启前先把打开的图存完）。在 设置 → 自动更新 里关掉，或用 Excalidesk → 检查更新… 立即检查。0.3.0 及更早的版本还没有这个功能，需要手动下载一次新版本。

## Agent 协作

在标签栏右侧的「接入 Agent」，或设置（⌘,）→ Agent 里复制接入命令。推荐装成 skill，Claude Code、Codex 等都能用，会话里平时只占一行描述：

```bash
/Applications/Excalidesk.app/Contents/MacOS/excalidesk install
```

也可以给单个 Agent 加 MCP：`claude mcp add excalidesk -s user -- /Applications/Excalidesk.app/Contents/MacOS/excalidesk --mcp`。

之后让 Agent「在 Excalidesk 里画个方案」即可。它画完会等你：在图上直接改，或选中元素按 **C** 写批注，再点底部的「发回」。发回只由你手动点。Agent 只能碰工作区里的图，碰过的图在后台标签打开，不打断你手上的那张。详见 [docs/mcp.md](docs/mcp.md)。

## 开发

需要 Node 20+、Rust（stable）、Xcode Command Line Tools。

```bash
npm install
npm run tauri dev        # 开发模式
npm run app              # 打包 .app → src-tauri/target/release/bundle/macos/
npm run selftest         # 构建并在真 App 里跑端到端自测（无头：窗口在屏幕外、不抢前台；-- --show 看过程）
bench/mcp-e2e.py         # 扮演 Agent 走一遍 MCP 协作（先 npm run app；同样无头，--show 看过程）
npm run release          # 打发布包（不带测试场景）→ release/Excalidesk_<版本>_<架构>.dmg
npm run dev              # 只在浏览器里看界面（用假数据，不需要 Tauri）
```

### 发布

推一个 `v0.4.0` 这样的 tag：Release 工作流先建草稿 release，再分别构建 Apple 芯片和 Intel 两个架构上传进去，连同签好名的更新包和更新器读的 `latest.json`。草稿要手动发布：已安装的 App 只读最新一个**已发布** release 里的 `latest.json`，发布了才算推送更新。工作流会先核对 tag 和 `tauri.conf.json` 里的版本号一致，写 `latest.json` 之前再用公钥验一遍两个更新包。

更新包的签名需要仓库 secret `TAURI_SIGNING_PRIVATE_KEY`：本机 `~/.tauri/excalidesk/updater.key` 的内容（没有密码），公钥是 `tauri.conf.json` 里的 `plugins.updater.pubkey`。私钥要备份好：已安装的 App 只接受这把钥匙签的更新，换钥匙就得换 `pubkey`，所有人再手动下载一次。Apple 签名和公证可选，secret 名同 Retrace（`APPLE_CERTIFICATE` 等）。

`npm run release` 仍然可以在本机打 dmg，但不生成更新包，不会推给已安装的 App。

### 官网

`site/` 是纯静态页面（HTML / CSS / JS，不用构建），改了 `site/` 推到 main，Site 工作流就把它发到 GitHub Pages。下载按钮在页面里查最新 release 的两个 dmg，发版不用改官网。

截图和分享图是用浏览器版外壳（假数据）自动截的，界面改了就重新生成一次：

```bash
npm run dev                        # 另开一个终端
node scripts/site-screens.mjs      # 中 / 英 × 浅 / 深 → site/screens/，再拼 site/og.png
```

需要 Node 22+（脚本用 Node 自带的 WebSocket）、Google Chrome 和 `cwebp`（`brew install webp`）。

### PR 里的截图和录屏

```bash
node scripts/pr-assets.mjs 12 light.png dark.png demo.mp4   # 12 是 PR 号；还没开 PR 就写 draft
```

脚本把文件提交到本仓库的 `refs/pr-assets/pr-12`，在标准输出打印一段 markdown，直接贴进 PR 描述的「效果」部分：竖图 240 宽每行三张，横图 460 宽每行两张，文件名当图注。链接钉在提交 SHA 上，之后再传也不会失效。

- 这个 ref 不在 `refs/heads` 下，`git clone`、`git fetch` 默认都不拉，仓库不会因为截图变大（`git clone --mirror` 会拉）。工作区和暂存区不受影响。
- 支持 png / jpg / webp / gif / mp4 / mov，单个文件不超过 50 MB。视频会用 ffmpeg 转成 GIF 内嵌（`brew install ffmpeg`），另附原片链接；没装 ffmpeg 就只有链接。
- **传上去就永久公开**：任何人拿到链接都能打开，旧的 ref 不清理，删掉也不保证马上打不开。截图里不能有真实用户的数据、密钥、token、本机路径。
- 要有本仓库的推送权限。从 fork 提 PR 的外部贡献者用不了，照旧把图拖进 GitHub 网页的输入框就行。
- Claude 云端会话只能推 `refs/heads/*`：脚本被拒后会自动改推临时分支 `pr-assets-inbox/<PR号>-<随机>`，[PR assets inbox](.github/workflows/pr-assets-inbox.yml) 工作流把素材搬进 `refs/pr-assets/pr-<PR号>`，再删掉这个分支。打印出的链接推上去就能用，搬完以后也一直能用。
- 想看一个 PR 传过哪些文件：`git fetch origin refs/pr-assets/pr-12 && git ls-tree -r --name-only FETCH_HEAD`。

## 目录

```
src/shell/        外壳 UI 与文档会话（保存调度、增量、外部修改合并）
src/bench/        性能基准页（?bench=1）
src-tauri/src/    Rust：文档模型与原子写、工作区扫描与 FSEvents、iCloud、菜单、120Hz、mcp/（Agent 协作）
mobile/           iPhone 预览 App（Expo + Swift 原生模块：文件夹访问、离线渲染成 PDF、PDFKit 画布）
bench/            基准与自测脚本、测试场景生成
docs/             方案、P0 性能实验结果、各阶段说明
site/             官网（GitHub Pages）
```

## 设计要点

详见 [docs/plan.md](docs/plan.md)、[docs/p0-results.md](docs/p0-results.md)、[docs/p1-notes.md](docs/p1-notes.md)、[docs/p2-notes.md](docs/p2-notes.md)、[docs/v0.3-notes.md](docs/v0.3-notes.md)、[docs/mcp.md](docs/mcp.md)。

- Excalidraw 用官方 npm 包（锁定 0.18.1），不 fork。
- Web 层只管画，Rust 层掌管文件：读写走 `NSFileCoordinator`，写入是临时文件 + rename 的原子写。
- 视口、最近打开等 App 状态不写进 `.excalidraw`，避免只是滚动一下就触发 iCloud 上传。
- 已删除元素以 `isDeleted` 墓碑保留，多设备合并时不会把删掉的东西合并回来。
- 不用窗口毛玻璃：透明 WKWebView 会让画布渲染慢一倍左右（见 p2-notes）。

## 许可

MIT。Excalidraw 本身同为 MIT 许可。
