import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { listen } from "@tauri-apps/api/event";
import "./shell.css";
import { Editor } from "./Editor";
import { basename, dirname, inTauri, ipc, isICloud, type HistoryEntry, type TreeNode } from "./ipc";
import { getState, hidePrompt, setState, updateSettings, useShell, type Settings, type Tab } from "./store";
import { t, useT, type Key } from "./i18n";
import { popup } from "./contextMenu";
import {
  activate, boot, closeApp, closeOthers, closeTab, copyPath, cycleTab, duplicatePath, exportActive, flushAll,
  historyAsCopy, moveRoot, newDoc, newFolder, onFsChanged, openFileDialog, openPath, pickRoot, refreshSync,
  removeRecent, removeRoot, renamePath, restoreHistory, revealActive, saveMissingAs, sessions, syncNative,
  syncWindowTitle, toggleHistory, trashPath, useICloudRoot,
} from "./actions";
import { runSelftest } from "./selftest";
import { commitComment, initAgents, nextComment, sendToAgent, startComment } from "./agent";
import { toggleNotes, useViewTick } from "./NotesLayer";
import type { AgentView } from "./store";
import { checkForUpdates, scheduleUpdateChecks } from "./updater";
import { isPresenting, paintMask, togglePresentation } from "./present";
import { addNotes, newSlide } from "./slides";
import { exportPdf } from "./pdf";
import { isReading, presenceKey, presenceOf, type PresenceState } from "./presence";

const SELFTEST = new URLSearchParams(location.search).get("selftest") === "1";

const ICLOUD_ROOT = /^\/Users\/[^/]+\/Library\/Mobile Documents\/com~apple~CloudDocs/;
export const prettyPath = (p: string) => p.replace(ICLOUD_ROOT, "iCloud Drive").replace(/^\/Users\/[^/]+/, "~");

function useSystemDark() {
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  const [dark, setDark] = useState(mq.matches);
  useEffect(() => {
    const f = (e: MediaQueryListEvent) => setDark(e.matches);
    mq.addEventListener("change", f);
    return () => mq.removeEventListener("change", f);
  }, []);
  return dark;
}

/** 放映中只放行这些菜单项：其他的（历史、导出、设置、新建页…）会在遮罩下面打开，或者用到放映时的 appState */
const WHILE_PRESENTING = new Set(["present", "present_start", "save", "close_tab", "next_tab", "prev_tab", "check_updates"]);

function onMenu(id: string) {
  const { active } = getState();
  if (isPresenting() && !WHILE_PRESENTING.has(id)) return;
  switch (id) {
    case "new": return newDoc();
    case "open": return openFileDialog();
    case "open_folder": return pickRoot();
    case "save": return active && sessions.get(active)?.flush();
    case "export_png": return exportActive("png");
    case "export_svg": return exportActive("svg");
    case "history": return toggleHistory();
    case "reveal": return revealActive();
    case "close_tab": return active ? closeTab(active) : closeApp();
    case "toggle_sidebar": return setSidebar(!getState().sidebar);
    case "focus_mode": return setState((s) => ({ focus: !s.focus }));
    case "next_tab": return cycleTab(1);
    case "prev_tab": return cycleTab(-1);
    case "settings": return setState({ settingsOpen: true });
    case "check_updates": return checkForUpdates(true);
    case "present": return togglePresentation();
    case "present_start": return togglePresentation(true);
    case "new_slide": return newSlide(active ? sessions.get(active) : null);
    case "add_notes": return addNotes(active ? sessions.get(active) : null);
    case "export_pdf": return exportPdf();
  }
}

function setSidebar(open: boolean) {
  localStorage.setItem("sidebar", open ? "1" : "0");
  setState({ sidebar: open });
}

// ── 图标（线性，跟随文字颜色）────────────────────────

const Svg = ({ children, size = 14 }: { children: ReactNode; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
);
const Icon = {
  chevron: (open: boolean) => <span className={`chev ${open ? "open" : ""}`}><Svg size={10}><path d="M6 4l4 4-4 4" /></Svg></span>,
  file: <Svg><path d="M4 2.5h5l3 3v8H4z" /><path d="M9 2.5v3h3" /></Svg>,
  folder: <Svg><path d="M2.5 4.5h4l1.2 1.5h5.8v6.5h-11z" /></Svg>,
  cloud: <Svg><path d="M4.5 12h7a2.5 2.5 0 0 0 .3-5A3.5 3.5 0 0 0 5 6.2 2.9 2.9 0 0 0 4.5 12z" /></Svg>,
  plus: <Svg><path d="M8 3.5v9M3.5 8h9" /></Svg>,
  close: <Svg size={11}><path d="M4 4l8 8M12 4l-8 8" /></Svg>,
  sidebar: <Svg size={15}><rect x="2" y="3" width="12" height="10" rx="2" /><path d="M6 3v10" /></Svg>,
  history: <Svg><path d="M2.8 8a5.2 5.2 0 1 0 1.5-3.7" /><path d="M2.5 2.8v2.4h2.4" /><path d="M8 5.2V8l1.8 1.2" /></Svg>,
  sort: <Svg><path d="M4.5 3v10M2.5 11l2 2 2-2M9 4.5h4.5M9 8h3.2M9 11.5h2" /></Svg>,
  gear: <Svg size={15}><circle cx="8" cy="8" r="2" /><path d="M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M3.6 12.4l1.1-1.1M11.3 4.7l1.1-1.1" /></Svg>,
  /** 四角星，和齿轮、加号一样是细线 */
  sparkle: <Svg size={15}><path d="M8 1.15 9.2 6.35 14.85 8 9.2 9.65 8 14.85 6.8 9.65 1.15 8 6.8 6.35Z" /></Svg>,
};

/** App 标志：随主题变色的矢量版（工具栏形状拼成的 E：矩形竖笔，矩形、菱形、椭圆三横）。
 *  20 px 下斜线和手绘抖动看不清，这里用干净线条 + 浅紫填充；大图标见 design/logo/make-logo.mjs */
const Logo = ({ text = true }: { text?: boolean }) => (
  <span className="logo" title="Excalidesk">
    <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
      <rect x="1.5" y="1.5" width="21" height="21" rx="6" className="logo-tile" />
      <g className="logo-mark">
        <rect x="6.35" y="5" width="3.1" height="13.7" />
        <rect x="9.45" y="5" width="8" height="3.2" />
        <path d="M9.25 11.7 13.05 10.05 16.95 11.7 13.05 13.35Z" />
        <ellipse cx="13.55" cy="16.95" rx="4.1" ry="1.8" />
      </g>
    </svg>
    {text && <b>Excalidesk</b>}
  </span>
);

// ── 外壳 ───────────────────────────────────────────────

export default function Shell() {
  const systemDark = useSystemDark();
  const settings = useShell((s) => s.settings);
  const lang = useShell((s) => s.lang);
  const theme: "light" | "dark" = settings.theme === "system" ? (systemDark ? "dark" : "light") : settings.theme;
  const presenting = useShell((s) => !!s.presenting);
  const sidebar = useShell((s) => s.sidebar && !s.focus && !s.presenting);
  const focus = useShell((s) => s.focus);
  const fullscreen = useShell((s) => s.fullscreen);
  const width = useShell((s) => s.sidebarWidth);
  const activeTitle = useShell((s) => s.tabs.find((t) => t.path === s.active)?.title ?? "");

  useEffect(() => {
    syncWindowTitle(activeTitle);
  }, [activeTitle]);
  useEffect(() => {
    document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
    syncNative(lang, settings.theme);
  }, [lang, settings.theme]);

  useEffect(() => {
    const un: Promise<() => void>[] = !inTauri ? [] : [
      listen<string>("menu", (e) => onMenu(e.payload)),
      listen<string[]>("fs-changed", (e) => onFsChanged(e.payload)),
      listen<string[]>("open-paths", (e) => e.payload.forEach((p) => openPath(p))),
      listen("app-close-requested", () => closeApp()),
    ];
    if (inTauri) {
      import("@tauri-apps/api/window").then(({ getCurrentWindow }) => {
        const w = getCurrentWindow();
        un.push(w.onResized(async () => setState({ fullscreen: await w.isFullscreen() })));
      });
    }
    (async () => {
      await boot();
      await initAgents().catch((e) => console.error("agents", e));
      for (const p of await ipc.takePendingOpens()) await openPath(p);
      if (SELFTEST) runSelftest();
    })();
    const onBlur = () => flushAll();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && getState().settingsOpen) setState({ settingsOpen: false });
    };
    window.addEventListener("blur", onBlur);
    window.addEventListener("keydown", onKey);
    const sync = window.setInterval(() => refreshSync(getState().active), 4000);
    const stopUpdates = SELFTEST ? () => {} : scheduleUpdateChecks();
    return () => {
      stopUpdates();
      un.forEach((p) => p.then((f) => f()));
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("keydown", onKey);
      clearInterval(sync);
    };
  }, []);

  return (
    <div className={`shell ${theme} ${inTauri ? "native" : ""} ${fullscreen ? "fullscreen" : ""} ${sidebar ? "" : "no-sidebar"} ${presenting ? "presenting" : ""}`}>
      {sidebar && <Sidebar width={width} />}
      <main>
        {presenting ? null : focus ? <div className="focus-strip" data-tauri-drag-region /> : <TabBar />}
        <div className="workspace">
          {/* 放映时强制浅色：和导出的 PDF 一样，深色模式下 Excalidraw 是整体反色 */}
          <EditorArea theme={presenting ? "light" : theme} lang={lang} />
          <HistoryPanel />
        </div>
        {!focus && !presenting && <StatusBar />}
      </main>
      <SettingsDialog />
      <PromptToast />
      <Toast />
    </div>
  );
}

// ── 侧边栏 ─────────────────────────────────────────────

function sortMenu() {
  const cur = getState().settings.sort;
  const opt = (k: Settings["sort"], key: Key) => ({ text: `${cur === k ? "✓ " : "    "}${t(key)}`, action: () => updateSettings({ sort: k }) });
  popup([opt("mtime", "sort.mtime"), opt("ctime", "sort.ctime"), opt("name", "sort.name")]);
}

function Sidebar({ width }: { width: number }) {
  const t = useT();
  const roots = useShell((s) => s.roots);
  const recent = useShell((s) => s.recent);
  const outside = recent.filter((p) => !roots.some((r) => p.startsWith(r + "/"))).slice(0, 6);
  return (
    <aside className="sidebar" style={{ width }} onContextMenu={(e) => { e.preventDefault(); popup([{ text: `${t("side.addFolder")}…`, action: pickRoot }]); }}>
      <div className="side-top" data-tauri-drag-region>
        <Logo />
        <span className="grow" data-tauri-drag-region />
        <button className="icon" title={t("side.hide")} onClick={() => setSidebar(false)}>{Icon.sidebar}</button>
      </div>
      <div className="side-head">
        <span>{t("side.workspaces")}</span>
        <span className="side-head-actions">
          <button className="icon" title={t("side.sort")} onClick={sortMenu}>{Icon.sort}</button>
          <button className="icon" title={t("side.addFolderHint")} onClick={pickRoot}>{Icon.plus}</button>
        </span>
      </div>
      <div className="side-scroll">
        {roots.map((r) => <RootSection key={r} root={r} />)}
        {roots.length === 0 && <div className="muted pad">{t("side.empty")}</div>}
        {outside.length > 0 && (
          <>
            <div className="sec">{t("side.otherRecent")}</div>
            {outside.map((p) => <FileRow key={p} path={p} name={basename(p)} depth={0} dataless={false} recentOnly />)}
          </>
        )}
      </div>
      <div className="side-foot">
        <button className="icon" title={t("side.settings")} onClick={() => setState({ settingsOpen: true })}>{Icon.gear}</button>
      </div>
      <Resizer />
    </aside>
  );
}

function Resizer() {
  const onDown = (e: React.PointerEvent) => {
    const startX = e.clientX, startW = getState().sidebarWidth;
    const move = (ev: PointerEvent) => setState({ sidebarWidth: Math.min(420, Math.max(180, startW + ev.clientX - startX)) });
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      localStorage.setItem("sidebarWidth", String(getState().sidebarWidth));
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  return <div className="resizer" onPointerDown={onDown} onDoubleClick={() => { setState({ sidebarWidth: 240 }); localStorage.removeItem("sidebarWidth"); }} />;
}

const collapsedSet = new Set<string>(JSON.parse(localStorage.getItem("collapsed") ?? "[]"));
function useCollapsed(path: string): [boolean, () => void] {
  const [collapsed, set] = useState(collapsedSet.has(path));
  return [collapsed, () => {
    collapsed ? collapsedSet.delete(path) : collapsedSet.add(path);
    localStorage.setItem("collapsed", JSON.stringify([...collapsedSet]));
    set(!collapsed);
  }];
}

/** 文件夹在前；文件夹的时间取它里面最新的那张图 */
export function sortTree(nodes: TreeNode[], mode: Settings["sort"], lang: string): TreeNode[] {
  const coll = new Intl.Collator(lang === "zh" ? "zh-CN" : "en", { numeric: true, sensitivity: "base" });
  const own = (n: TreeNode) => (mode === "ctime" ? n.ctime : n.mtime);
  const time = (n: TreeNode): number => (n.dir ? Math.max(own(n), ...(n.children ?? []).map(time)) : own(n));
  const sorted = [...nodes].sort((a, b) => {
    if (a.dir !== b.dir) return a.dir ? -1 : 1;
    if (mode !== "name") {
      const d = time(b) - time(a);
      if (d) return d;
    }
    return coll.compare(a.name, b.name);
  });
  return sorted.map((n) => (n.dir && n.children ? { ...n, children: sortTree(n.children, mode, lang) } : n));
}

function folderMenu(path: string, isRoot: boolean) {
  popup([
    { text: t("menu.newDrawing"), action: () => newDoc(path) },
    { text: t("menu.newFolder"), action: () => newFolder(path) },
    "-",
    ...(isRoot ? [] : [{ text: t("menu.rename"), action: () => setState({ renaming: path }) }]),
    { text: t("menu.reveal"), action: () => ipc.reveal(path) },
    { text: t("menu.copyPath"), action: () => copyPath(path) },
    "-",
    isRoot ? { text: t("menu.removeRoot"), action: () => removeRoot(path) } : { text: t("menu.trash"), action: () => trashPath(path, true) },
  ]);
}

function fileMenu(path: string, recentOnly: boolean) {
  const open = sessions.has(path);
  popup([
    { text: t("menu.open"), action: () => openPath(path) },
    "-",
    { text: t("menu.rename"), action: () => setState({ renaming: path }) },
    { text: t("menu.duplicate"), action: () => duplicatePath(path) },
    { text: t("menu.history"), action: async () => { await openPath(path); toggleHistory(true); } },
    "-",
    { text: t("menu.reveal"), action: () => ipc.reveal(path) },
    { text: t("menu.copyPath"), action: () => copyPath(path) },
    ...(recentOnly ? [{ text: t("menu.removeRecent"), action: () => removeRecent(path) }] : []),
    "-",
    { text: open ? t("menu.closeAndTrash") : t("menu.trash"), action: () => trashPath(path, false) },
  ]);
}

/** 正在拖动的工作区（HTML5 拖放；Tauri 自己的文件拖放已关掉，所以 WebView 里的拖放可用） */
let draggingRoot: string | null = null;

function RootSection({ root }: { root: string }) {
  const t = useT();
  const nodes = useShell((s) => s.trees[root]);
  const sort = useShell((s) => s.settings.sort);
  const lang = useShell((s) => s.lang);
  const sorted = useMemo(() => (nodes ? sortTree(nodes, sort, lang) : nodes), [nodes, sort, lang]);
  const [collapsed, toggle] = useCollapsed(root);
  const [drop, setDrop] = useState<"" | "above" | "below">("");
  const icloud = isICloud(root);
  return (
    <div className={`root ${drop ? `drop-${drop}` : ""}`}>
      <div
        className="row root-row"
        draggable
        onDragStart={(e) => { draggingRoot = root; e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", root); }}
        onDragEnd={() => { draggingRoot = null; setDrop(""); }}
        onDragOver={(e) => {
          if (!draggingRoot || draggingRoot === root) return;
          e.preventDefault();
          const r = e.currentTarget.getBoundingClientRect();
          setDrop(e.clientY < r.top + r.height / 2 ? "above" : "below");
        }}
        onDragLeave={() => setDrop("")}
        onDrop={(e) => {
          e.preventDefault();
          const from = draggingRoot, below = drop === "below";
          setDrop("");
          if (from && from !== root) moveRoot(from, root, below);
        }}
        onClick={toggle}
        title={`${prettyPath(root)} · ${t("side.dragHint")}`}
        onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); folderMenu(root, true); }}
      >
        {Icon.chevron(!collapsed)}
        <span className="row-icon">{icloud ? Icon.cloud : Icon.folder}</span>
        <span className="grow ellipsis">{basename(root)}</span>
        <button className="icon hover-only" title={t("side.newHere")} onClick={(e) => { e.stopPropagation(); newDoc(root); }}>{Icon.plus}</button>
      </div>
      {!collapsed && (sorted?.length
        ? sorted.map((n) => <TreeItem key={n.path} node={n} depth={1} />)
        : <div className="muted row empty-row">{sorted ? t("side.noDrawings") : t("side.loading")}</div>)}
    </div>
  );
}

function TreeItem({ node, depth }: { node: TreeNode; depth: number }) {
  const [collapsed, toggle] = useCollapsed(node.path);
  const renaming = useShell((s) => s.renaming === node.path);
  if (!node.dir) return <FileRow path={node.path} name={node.name} depth={depth} dataless={node.dataless} />;
  return (
    <>
      <div
        className="row"
        style={{ paddingLeft: 6 + depth * 14 }}
        onClick={toggle}
        onDoubleClick={(e) => { e.stopPropagation(); setState({ renaming: node.path }); }}
        onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); folderMenu(node.path, false); }}
      >
        {Icon.chevron(!collapsed)}
        <span className="row-icon">{Icon.folder}</span>
        {renaming ? <RenameInput path={node.path} initial={node.name} /> : <span className="grow ellipsis">{node.name}</span>}
      </div>
      {!collapsed && node.children?.map((c) => <TreeItem key={c.path} node={c} depth={depth + 1} />)}
    </>
  );
}

function FileRow({ path, name, depth, dataless, recentOnly = false }: { path: string; name: string; depth: number; dataless: boolean; recentOnly?: boolean }) {
  const t = useT();
  const active = useShell((s) => s.active === path);
  const renaming = useShell((s) => s.renaming === path);
  const tab = useShell((s) => s.tabs.find((x) => x.path === path));
  return (
    <div
      className={`row file ${active ? "on" : ""}`}
      style={{ paddingLeft: 20 + depth * 14 }}
      onClick={() => !renaming && openPath(path)}
      onDoubleClick={(e) => { e.stopPropagation(); setState({ renaming: path }); }}
      onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); fileMenu(path, recentOnly); }}
      title={prettyPath(path)}
    >
      <span className="row-icon file-icon">{Icon.file}<PresenceDot path={path} /></span>
      {renaming ? <RenameInput path={path} initial={name} /> : <span className="grow ellipsis">{name}</span>}
      {tab && tab.save !== "saved" && !renaming && <span className="dot" />}
      {dataless && <span className="muted row-icon" title={t("side.cloudOnly")}>{Icon.cloud}</span>}
    </div>
  );
}

function RenameInput({ path, initial }: { path: string; initial: string }) {
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const commit = () => {
    if (done.current) return;
    done.current = true;
    renamePath(path, ref.current?.value ?? initial);
  };
  return (
    <input
      ref={ref}
      className="rename"
      defaultValue={initial}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        // 输入法选字时的回车 / Esc 是给输入法的，不提交也不取消
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (e.key === "Enter") commit();
        if (e.key === "Escape") { done.current = true; setState({ renaming: null, tabRenaming: null }); }
      }}
      onBlur={commit}
    />
  );
}

// ── 标签栏 / 状态栏 ────────────────────────────────────

function TabBar() {
  const t = useT();
  const tabs = useShell((s) => s.tabs);
  const active = useShell((s) => s.active);
  const sidebar = useShell((s) => s.sidebar);
  // 侧边栏在改名时标签不出输入框：同一时间只有一个
  const renaming = useShell((s) => (s.renaming ? null : s.tabRenaming));
  // 双击改名：和侧边栏各用一个状态，不会两边同时出输入框；文件已经不在的不能改
  const rename = (tab: Tab) => !tab.missing && setState({ tabRenaming: tab.path, renaming: null });
  return (
    <div className="tabbar">
      {/* 拖动区域只包标签，不包右侧弹出层，否则选命令文字会拖动窗口 */}
      <div className="tabbar-scroll" data-tauri-drag-region onDoubleClick={(e) => e.target === e.currentTarget && newDoc()}>
        {!sidebar && (
          <>
            <Logo text={false} />
            <button className="icon show-sidebar" title={t("side.show")} onClick={() => setSidebar(true)}>{Icon.sidebar}</button>
          </>
        )}
        {tabs.map((tab) => (
          <div
            key={tab.path}
            className={`tab ${tab.path === active ? "on" : ""} ${tab.missing ? "missing" : ""}`}
            onClick={() => renaming !== tab.path && activate(tab.path)}
            onDoubleClick={(e) => {
              e.stopPropagation();
              // 双击关闭按钮是在关标签，不是改名
              if (!(e.target as HTMLElement).closest("button")) rename(tab);
            }}
            onAuxClick={(e) => e.button === 1 && closeTab(tab.path)}
            onContextMenu={(e) => {
              e.preventDefault();
              popup([
                { text: t("menu.close"), action: () => closeTab(tab.path) },
                { text: t("menu.closeOthers"), action: () => closeOthers(tab.path), enabled: tabs.length > 1 },
                "-",
                { text: t("menu.rename"), action: () => rename(tab), enabled: !tab.missing },
                { text: t("menu.history"), action: async () => { await activate(tab.path); toggleHistory(true); } },
                { text: t("menu.reveal"), action: () => ipc.reveal(tab.path), enabled: !tab.missing },
                { text: t("menu.copyPath"), action: () => copyPath(tab.path) },
              ]);
            }}
            title={prettyPath(tab.path)}
          >
            <PresenceDot path={tab.path} />
            {renaming === tab.path ? <RenameInput path={tab.path} initial={tab.title} /> : <span className="ellipsis">{tab.title}</span>}
            <span className="tab-end">
              {tab.agentDot && <span className="agent-dot" title={t("agent.badge")} />}
              {tab.save === "error" ? <span className="err-dot" /> : tab.save !== "saved" ? <span className="dot" /> : null}
              <button className="icon close" onClick={(e) => { e.stopPropagation(); closeTab(tab.path); }} title={t("tab.close")}>{Icon.close}</button>
            </span>
          </div>
        ))}
        <button className="icon new-tab" title={t("tab.new")} onClick={() => newDoc()}>{Icon.plus}</button>
      </div>
      <AgentConnect />
    </div>
  );
}

const PRESENCE_LABEL: Record<PresenceState, Key> = { working: "agent.working", waiting: "agent.waiting", idle: "agent.idle" };

/** 有 Agent 在用这张图：标签标题前 / 侧边栏文件图标上的小点。颜色和底部 Agent 栏的状态点一样（见 presence.ts） */
function PresenceDot({ path }: { path: string }) {
  const t = useT();
  const key = useShell((s) => presenceKey(s.agents, path));
  if (!key) return null;
  const p = presenceOf(getState().agents, path)!;
  const title = p.agents.map((a) => `${a.name} · ${t(a.reading ? "agent.reading" : PRESENCE_LABEL[a.state])}`).join("\n");
  return <i className={`presence ${p.state}`} title={title} aria-label={title} role="img" />;
}

/** 路径在斜杠处折行，不在单词中间断开。<wbr> 不会进剪贴板。 */
function SlashWrap({ text }: { text: string }) {
  const parts = text.split("/");
  return (
    <>
      {parts.map((part, i) => (
        <span key={i}>
          {part}
          {i < parts.length - 1 && <>/<wbr /></>}
        </span>
      ))}
    </>
  );
}

/** 第一条是 Skill + 命令行（所有 Agent 通用、会话里只占一行描述），后面是给单个 Agent 加 MCP */
function mcpCommands(exePath: string): [string, string][] {
  const exe = exePath.includes(" ") ? `"${exePath}"` : exePath;
  return [
    ["Skill", `${exe} install`],
    ["Claude Code · MCP", `claude mcp add excalidesk -s user -- ${exe} --mcp`],
    ["Codex · MCP", `codex mcp add excalidesk -- ${exe} --mcp`],
  ];
}

function agentNameList(names: string[]) {
  return names.join(getState().lang === "zh" ? "、" : ", ");
}

/** 设置和标签栏弹出层共用：本机可执行文件路径、开关、拷贝 */
function useMcpConnect() {
  const [info, setInfo] = useState<{ exe: string; enabled: boolean } | null>(null);
  const [copied, setCopied] = useState("");
  const timer = useRef(0);
  useEffect(() => {
    let live = true;
    ipc.mcpInfo().then((i) => { if (live) setInfo({ exe: i.exe, enabled: i.enabled }); }, () => {});
    return () => { live = false; window.clearTimeout(timer.current); };
  }, []);
  const copy = async (k: string, text: string) => {
    await ipc.copyText(text).catch(() => navigator.clipboard?.writeText(text));
    setCopied(k);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(""), 1500);
  };
  const setEnabled = async (on: boolean) => {
    if (!info) return;
    try {
      await ipc.mcpSetEnabled(on);
      setInfo({ ...info, enabled: on });
    } catch { /* 没写成就保持原状 */ }
  };
  return { info, cmds: info ? mcpCommands(info.exe) : [], copied, copy, setEnabled };
}

function openAgentSettings() {
  setState({ settingsOpen: true });
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const el = document.getElementById("settings-agent");
    const modal = el?.closest(".modal") as HTMLElement | null;
    if (!el || !modal) return;
    const modalBox = modal.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    if (box.top < modalBox.top || box.bottom > modalBox.bottom) {
      modal.scrollTo({ top: Math.max(0, box.top - modalBox.top + modal.scrollTop - 8) });
    }
    el.focus();
  }));
}

/** 标签栏最右侧。放在外壳上：欢迎页也在，不会盖住画布右上角的素材库。
 *  放映和专注模式不渲染标签栏，按钮和弹出层一起消失。 */
function AgentConnect() {
  const t = useT();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || getState().settingsOpen) return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    };
    window.addEventListener("mousedown", down);
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("mousedown", down);
      window.removeEventListener("keydown", key, true);
    };
  }, [open]);
  return (
    <div className={`agent-connect ${open ? "open" : ""}`} ref={root}>
      <button
        className="icon"
        aria-label={t("agent.connect")}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((v) => !v)}
      >
        {Icon.sparkle}
      </button>
      <span className="agent-connect-tip" aria-hidden="true">{t("agent.connect")}</span>
      {open && <AgentConnectPopover onClose={() => setOpen(false)} />}
    </div>
  );
}

function AgentConnectPopover({ onClose }: { onClose: () => void }) {
  const t = useT();
  const agents = useShell((s) => s.agents);
  const { info, cmds, copied, copy, setEnabled } = useMcpConnect();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  const names = agentNameList(agents.map((a) => a.name));
  return (
    <div className="agent-pop" ref={ref} role="dialog" tabIndex={-1} aria-label={t("agent.connect")}>
      <div className="agent-pop-head">
        <b>{t("agent.connect")}</b>
        <button className="icon" onClick={onClose} title={t("app.close")}>{Icon.close}</button>
      </div>
      {!info && <div className="muted small">{t("side.loading")}</div>}
      {info && !info.enabled && (
        <label className="agent-pop-toggle">
          <span>
            {t("settings.agents")}
            <span className="setting-desc">{t("settings.agentsDesc")}</span>
          </span>
          <input type="checkbox" checked={info.enabled} onChange={(e) => void setEnabled(e.target.checked)} />
        </label>
      )}
      {info?.enabled && (
        <>
          <p className="agent-pop-desc">{t("agent.connectDesc")}</p>
          <div className="agent-pop-cmds">
            {cmds.map(([k, cmd]) => (
              <div key={k} className="agent-cmd">
                <div className="agent-cmd-head">
                  <span>{k}</span>
                  <button onClick={() => void copy(k, cmd)}>{copied === k ? t("settings.copied") : t("settings.copy")}</button>
                </div>
                <code className="selectable"><SlashWrap text={cmd} /></code>
              </div>
            ))}
          </div>
          <div className="agent-pop-status muted">{agents.length ? t("settings.agentsConnected", { names }) : t("settings.agentsNone")}</div>
        </>
      )}
      <button className="agent-pop-more" onClick={() => { onClose(); openAgentSettings(); }}>{t("agent.connectMore")}</button>
    </div>
  );
}

const time = (ts?: number) => (ts ? new Date(ts).toLocaleTimeString(getState().lang === "zh" ? "zh-CN" : "en", { hour: "2-digit", minute: "2-digit" }) : "");

function saveText(tab: Tab) {
  if (tab.phase === "loading") return t("status.loading");
  if (tab.phase === "downloading") return t("status.downloading");
  if (tab.phase === "error") return t("status.error");
  if (tab.missing) return t("status.missing");
  switch (tab.save) {
    case "saved": return tab.savedAt ? t("status.saved", { time: time(tab.savedAt) }) : t("status.opened");
    case "dirty": return t("status.dirty");
    case "saving": return t("status.saving");
    case "error": return t("status.saveError", { error: tab.saveError ?? "" });
  }
}

function StatusBar() {
  const t = useT();
  const tab = useShell((s) => s.tabs.find((x) => x.path === s.active));
  const sync = useShell((s) => (s.active ? s.sync[s.active] : undefined));
  if (!tab) return null;
  let syncText = "";
  if (sync?.ubiquitous) {
    syncText = sync.conflict ? t("sync.conflict") : sync.uploading ? t("sync.uploading") : sync.uploaded ? t("sync.uploaded") : t("sync.waiting");
  }
  return (
    <div className="statusbar">
      <span className={tab.save === "error" || tab.missing ? "err" : ""}>{saveText(tab)}</span>
      {syncText && <span>{syncText}</span>}
      {tab.phase === "ready" && <span>{t("status.elements", { n: tab.elements })}</span>}
      <span className="grow" />
      <button className="link" onClick={() => toggleHistory()} title="⌥⌘Y">{Icon.history}<span>{t("status.history")}</span></button>
      <span className="ellipsis path" title={tab.path}>{prettyPath(dirname(tab.path))}</span>
    </div>
  );
}

// ── 编辑区 ─────────────────────────────────────────────

/** 打开超过 6 秒：提示可能在等 iCloud 下载，并给一个关闭按钮 */
function Opening({ tab }: { tab: Tab }) {
  const t = useT();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const left = 6000 - (Date.now() - (tab.openedAt ?? Date.now()));
    const id = window.setTimeout(() => setSlow(true), Math.max(0, left));
    return () => clearTimeout(id);
  }, [tab.path]);
  return (
    <>
      <div className="spinner" />
      <div className="muted">{tab.phase === "downloading" ? t("status.downloading") : t("status.loading")}</div>
      {slow && (
        <>
          <div className="muted small slow">{t("editor.slow")}</div>
          <button onClick={() => closeTab(tab.path)}>{t("editor.closeTab")}</button>
        </>
      )}
    </>
  );
}

function EditorArea({ theme, lang }: { theme: "light" | "dark"; lang: "zh" | "en" }) {
  const t = useT();
  const presenting = useShell((s) => !!s.presenting);
  const tab = useShell((s) => s.tabs.find((x) => x.path === s.active));
  if (!tab) return <Welcome />;
  const session = sessions.get(tab.path);
  const dismiss = () => setState((s) => ({ tabs: s.tabs.map((x) => (x.path === tab.path ? { ...x, banner: undefined, bannerAction: undefined } : x)) }));
  return (
    <div className="editor">
      {tab.missing ? (
        <div className="banner warn">
          <span>{t("editor.missing", { title: tab.title })}</span>
          <button onClick={() => session?.restoreAtPath()}>{t("editor.restoreAtPath")}</button>
          <button onClick={() => saveMissingAs(tab.path)}>{t("editor.saveAs")}</button>
          <button onClick={() => closeTab(tab.path)}>{t("app.close")}</button>
        </div>
      ) : tab.banner ? (
        <div className="banner">
          <span>{tab.banner}</span>
          {tab.bannerAction && <button className="banner-action" onClick={tab.bannerAction.run}>{tab.bannerAction.label}</button>}
          <button className="icon" onClick={dismiss}>{Icon.close}</button>
        </div>
      ) : null}
      {tab.phase === "ready" && session ? (
        <>
          <Editor session={session} theme={theme} lang={lang} presenting={presenting} />
          <AgentBar tab={tab} />
          <CommentPopover path={tab.path} />
          <PresentOverlay />
        </>
      ) : (
        <div className="placeholder">
          {tab.phase === "error" ? (
            <>
              <div>{t("editor.cantOpen", { title: tab.title })}</div>
              <div className="muted small selectable">{tab.error}</div>
              <div className="actions">
                <button onClick={() => { closeTab(tab.path).then(() => openPath(tab.path)); }}>{t("app.retry")}</button>
                <button onClick={() => closeTab(tab.path)}>{t("app.close")}</button>
              </div>
            </>
          ) : (
            <Opening tab={tab} />
          )}
        </div>
      )}
    </div>
  );
}

// ── 放映 ───────────────────────────────────────────────

/** 遮罩（框外涂黑，位置由 present.ts 直接写）、页码、备注 */
function PresentOverlay() {
  const t = useT();
  const p = useShell((s) => s.presenting);
  useLayoutEffect(() => paintMask());
  if (!p) return null;
  return (
    <>
      <div className="present-mask" />
      <div className="present-hud" key={p.index}>{p.index + 1} / {p.total}</div>
      {p.notes && <div className="present-notes selectable">{p.notesText || <span className="muted">{t("present.noNotes")}</span>}</div>}
    </>
  );
}

// ── Agent ──────────────────────────────────────────────

function agentStatus(a: AgentView) {
  if (a.status === "waiting") return t("agent.waiting");
  if (a.status === "working") return isReading(a.tool) ? t("agent.reading") : t("agent.working");
  return t("agent.idle");
}

/** 画布底部：哪些 Agent 在这张图上、未处理的批注、批注（C）、收起批注（⇧C）和「发回给 Agent」。只在有 Agent 碰过这张图或有批注时出现 */
function AgentBar({ tab }: { tab: Tab }) {
  const t = useT();
  const agents = useShell((s) => s.agents);
  const folded = useShell((s) => s.notesFolded);
  const here = agents.filter((a) => a.files.includes(tab.path));
  const comments = tab.comments ?? 0;
  if (!here.length && !comments) return null;
  const waiting = here.filter((a) => a.status === "waiting");
  const session = sessions.get(tab.path);
  return (
    <div className="agent-bar">
      {here.map((a) => (
        <span key={a.id} className={`agent-chip ${a.status}`} title={a.files[0]}>
          <i />
          <b>{a.name}</b>
          <span className="muted">{agentStatus(a)}</span>
        </span>
      ))}
      {comments > 0 && (
        <button className="link" title={t("agent.nextComment")} onClick={() => nextComment(tab.path)}>
          {t("agent.comments", { n: comments })}
        </button>
      )}
      <button className="link" title={t("agent.commentHint")} onClick={() => session && startComment(session)}>
        {t("agent.comment")}
        <kbd>C</kbd>
      </button>
      {(comments > 0 || folded) && (
        <button className="link" title={t(folded ? "notes.expandHint" : "notes.foldHint")} aria-pressed={folded} onClick={() => { toggleNotes(); focusCanvas(); }}>
          {t(folded ? "notes.expandShort" : "notes.foldShort")}
          <kbd>⇧C</kbd>
        </button>
      )}
      <button className={`send ${waiting.length ? "primary" : ""}`} title={t("agent.sendHint")} onClick={() => sendToAgent(tab.path)}>
        {waiting.length === 1 ? t("agent.sendTo", { name: waiting[0].name }) : t("agent.send")}
      </button>
    </div>
  );
}

const focusCanvas = () => document.querySelector<HTMLElement>(".editor .excalidraw")?.focus({ preventScroll: true });

/** 按 C 弹出的批注输入框（新建，或者改选中的那条）：↩ 保存，⇧↩ 换行，Esc 取消。钉在画布坐标上，跟着镜头走 */
function CommentPopover({ path }: { path: string }) {
  const t = useT();
  useViewTick();
  const draft = useShell((s) => (s.commentDraft?.path === path ? s.commentDraft : null));
  const [text, setText] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);
  // layout effect：改已有批注时，第一帧就是原来的文字，不会先闪一下空的输入框
  useLayoutEffect(() => {
    setText(draft?.text ?? "");
    if (draft)
      requestAnimationFrame(() => {
        const el = ref.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      });
  }, [draft]);
  const st = draft ? sessions.get(path)?.api?.getAppState() : null;
  if (!draft || !st) return null;
  const host = document.querySelector(".editor")?.getBoundingClientRect();
  const z = st.zoom.value;
  const sx = (draft.scene.x + st.scrollX) * z + st.offsetLeft, sy = (draft.scene.y + st.scrollY) * z + st.offsetTop;
  const left = Math.min(Math.max(8, sx - (host?.left ?? 0)), (host?.width ?? 800) - 288);
  const top = Math.min(Math.max(8, sy - (host?.top ?? 0)), (host?.height ?? 600) - 150);
  const unchanged = !!draft.editing && text.trim() === (draft.text ?? "").trim();
  const what = draft.editing
    ? t(draft.resolved ? "comment.reopen" : "comment.editing")
    : draft.targets.length ? t("comment.targets", { n: draft.targets.length }) : t("comment.free");
  // 关掉后把焦点还给画布：Excalidraw 和 C / ⇧C 的快捷键都挂在画布容器上，焦点留在 body 上就都不响了
  const cancel = () => {
    setState({ commentDraft: null });
    focusCanvas();
  };
  const save = () => {
    commitComment(text);
    focusCanvas();
  };
  return (
    <div className="comment-pop" style={{ left, top }} onPointerDown={(e) => e.stopPropagation()}>
      <textarea
        ref={ref}
        value={text}
        placeholder={t("comment.placeholder")}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") cancel();
          else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            save();
          }
        }}
      />
      <div className="comment-foot">
        <span className="muted small">{what} · {t("comment.hint")}</span>
        <button disabled={!text.trim() || unchanged} onClick={save}>{t("comment.save")}</button>
      </div>
    </div>
  );
}

function when(ts: number) {
  const d = new Date(ts), now = new Date();
  const hm = d.toLocaleTimeString(getState().lang === "zh" ? "zh-CN" : "en", { hour: "2-digit", minute: "2-digit" });
  if (d.toDateString() === now.toDateString()) return t("history.today", { hm });
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return t("history.yesterday", { hm });
  return t("history.date", { m: d.getMonth() + 1, d: d.getDate(), hm });
}

const REASONS = new Set(["auto", "before_external", "before_conflict", "before_restore"]);

/** 叠在画布右侧的浮层：不占宽度，开关时画布不重新排版。开着也能操作画布；×、⌥⌘Y、浮层里按 Esc 关 */
function HistoryPanel() {
  const t = useT();
  const open = useShell((s) => s.history);
  const active = useShell((s) => s.active);
  const [list, setList] = useState<HistoryEntry[] | null>(null);
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (open && active) {
      setList(null);
      ipc.historyList(active).then(setList);
    }
  }, [open, active]);
  // 打开时焦点放进来，Esc 直接能关；关掉时焦点跟着浮层没了（落到 body）就还给画布，画布的快捷键才响
  useEffect(() => {
    if (!open) return;
    ref.current?.focus({ preventScroll: true });
    return () => {
      const el = document.activeElement;
      if (!el || el === document.body) focusCanvas();
    };
  }, [open, active]);
  if (!open || !active) return null;
  const reason = (r: string) => (REASONS.has(r) ? t(`reason.${r}` as Key) : r);
  return (
    <aside
      className="history"
      ref={ref}
      tabIndex={-1}
      role="dialog"
      aria-label={t("history.title")}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        toggleHistory(false);
      }}
    >
      <div className="history-head">
        <b>{t("history.title")}</b>
        <button className="icon" onClick={() => toggleHistory(false)} title={t("app.close")}>{Icon.close}</button>
      </div>
      <p className="muted small">{t("history.desc")}</p>
      <div className="history-list">
        {list === null && <div className="muted small">{t("side.loading")}</div>}
        {list?.length === 0 && <div className="muted small">{t("history.empty")}</div>}
        {list?.map((e) => (
          <div key={e.id} className="history-item">
            <div className="grow">
              <div>{when(e.ts)}</div>
              <div className="muted small">{t("history.elements", { reason: reason(e.reason), n: e.elements })}</div>
            </div>
            <div className="history-actions">
              <button onClick={() => restoreHistory(e.id)}>{t("history.restore")}</button>
              <button onClick={() => historyAsCopy(e.id, e.ts)} title={t("history.copyHint")}>{t("history.copy")}</button>
            </div>
          </div>
        ))}
      </div>
    </aside>
  );
}

function Welcome() {
  const t = useT();
  const roots = useShell((s) => s.roots);
  const recent = useShell((s) => s.recent).slice(0, 8);
  if (!roots.length) {
    return (
      <div className="welcome">
        <img src="/icon.png" alt="" className="welcome-logo" />
        <h1>{t("welcome.where")}</h1>
        <p className="muted">{t("welcome.desc")}</p>
        <div className="cards">
          <button className="card primary" onClick={useICloudRoot}>
            <b>{Icon.cloud} iCloud Drive</b>
            <span className="muted">{t("welcome.icloudDesc")}</span>
          </button>
          <button className="card" onClick={pickRoot}>
            <b>{Icon.folder} {t("welcome.local")}</b>
            <span className="muted">{t("welcome.localDesc")}</span>
          </button>
        </div>
        <p className="muted small">{t("welcome.later")}</p>
      </div>
    );
  }
  return (
    <div className="welcome">
      <img src="/icon.png" alt="" className="welcome-logo small-logo" />
      <div className="actions">
        <button onClick={() => newDoc()}>{t("welcome.new")} <kbd>⌘N</kbd></button>
        <button onClick={openFileDialog}>{t("welcome.open")} <kbd>⌘O</kbd></button>
      </div>
      {recent.length > 0 && (
        <div className="recent">
          <div className="sec">{t("welcome.recent")}</div>
          {recent.map((p) => (
            <div key={p} className="row file" onClick={() => openPath(p)}>
              <span className="row-icon">{Icon.file}</span>
              <span className="grow ellipsis">{basename(p)}</span>
              <span className="muted ellipsis small">{prettyPath(dirname(p))}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ── 设置 ───────────────────────────────────────────────

function Segmented<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div className="segmented" role="radiogroup">
      {options.map(([v, label]) => (
        <button key={v} role="radio" aria-checked={value === v} className={value === v ? "on" : ""} onClick={() => onChange(v)}>{label}</button>
      ))}
    </div>
  );
}

function SettingsDialog() {
  const t = useT();
  const open = useShell((s) => s.settingsOpen);
  const s = useShell((x) => x.settings);
  if (!open) return null;
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setState({ settingsOpen: false })}>
      <div className="modal" role="dialog" aria-label={t("settings.title")}>
        <div className="modal-head">
          <b>{t("settings.title")}</b>
          <button className="icon" onClick={() => setState({ settingsOpen: false })} title={t("app.close")}>{Icon.close}</button>
        </div>
        <div className="setting">
          <span>{t("settings.appearance")}</span>
          <Segmented value={s.theme} onChange={(theme) => updateSettings({ theme })} options={[["system", t("settings.system")], ["light", t("settings.light")], ["dark", t("settings.dark")]]} />
        </div>
        <div className="setting">
          <span>{t("settings.language")}</span>
          <Segmented value={s.lang} onChange={(lang) => updateSettings({ lang })} options={[["system", t("settings.system")], ["zh", t("settings.zh")], ["en", t("settings.en")]]} />
        </div>
        <div className="setting">
          <span>{t("settings.sort")}</span>
          <select value={s.sort} onChange={(e) => updateSettings({ sort: e.target.value as Settings["sort"] })}>
            <option value="mtime">{t("sort.mtime")}</option>
            <option value="ctime">{t("sort.ctime")}</option>
            <option value="name">{t("sort.name")}</option>
          </select>
        </div>
        {inTauri && <UpdateSettings />}
        <AgentSettings />
      </div>
    </div>
  );
}

/** 只在 App 里：浏览器预览没有可更新的东西 */
function UpdateSettings() {
  const t = useT();
  const autoUpdate = useShell((s) => s.settings.autoUpdate);
  const [version, setVersion] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    import("@tauri-apps/api/app").then((m) => m.getVersion()).then(setVersion, () => {});
  }, []);
  const checkNow = async () => {
    setChecking(true);
    await checkForUpdates(true);
    setChecking(false);
  };
  return (
    <>
      <label className="setting">
        <span>
          {t("settings.autoUpdate")}
          <span className="setting-desc">{t("settings.autoUpdateDesc")}</span>
        </span>
        <input type="checkbox" checked={autoUpdate} onChange={(e) => updateSettings({ autoUpdate: e.target.checked })} />
      </label>
      <div className="setting">
        <span>{version ? t("settings.version", { version }) : "Excalidesk"}</span>
        <button disabled={checking} onClick={() => void checkNow()}>{checking ? t("settings.checking") : t("settings.checkNow")}</button>
      </div>
    </>
  );
}

/** 设置 → Agent：开关、接入命令（一键拷贝）、现在连着谁。长说明（channels）只留在这里。 */
function AgentSettings() {
  const t = useT();
  const agents = useShell((s) => s.agents);
  const { info, cmds, copied, copy, setEnabled } = useMcpConnect();
  if (!info) return null;
  return (
    <div id="settings-agent" className="settings-agent" tabIndex={-1}>
      <label className="setting">
        <span>
          {t("settings.agents")}
          <span className="setting-desc">{t("settings.agentsDesc")}</span>
        </span>
        <input type="checkbox" checked={info.enabled} onChange={(e) => void setEnabled(e.target.checked)} />
      </label>
      {info.enabled && (
        <div className="setting-block">
          <span className="setting-desc">{t("settings.agentsConnect")}</span>
          {cmds.map(([k, cmd]) => (
            <div key={k} className="copy-line">
              <span className="copy-label">{k}</span>
              <code className="ellipsis selectable" title={cmd}>{cmd}</code>
              <button onClick={() => void copy(k, cmd)}>{copied === k ? t("settings.copied") : t("settings.copy")}</button>
            </div>
          ))}
          <span className="setting-desc">{agents.length ? t("settings.agentsConnected", { names: agentNameList(agents.map((a) => a.name)) }) : t("settings.agentsNone")}</span>
          <span className="setting-desc">{t("settings.agentsChannels")}</span>
        </div>
      )}
    </div>
  );
}

/** 等用户处理的提示：不自动消失，可以关掉 */
function PromptToast() {
  const t = useT();
  const p = useShell((s) => s.prompt);
  if (!p) return null;
  return (
    <div className="toast prompt" role="status">
      <span>{p.msg}</span>
      {p.action && <button onClick={p.action.run}>{p.action.label}</button>}
      <button className="icon" title={t("app.close")} onClick={() => hidePrompt(p.id)}>{Icon.close}</button>
    </div>
  );
}

function Toast() {
  const msg = useShell((s) => s.toast);
  return msg ? <div className="toast">{msg}</div> : null;
}
