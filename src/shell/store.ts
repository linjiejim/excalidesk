// 外壳状态：一个极简的外部 store，组件按 selector 订阅，外壳变化不会连带 Excalidraw 重渲染。
import { useSyncExternalStore } from "react";
import type { SyncStatus, TreeNode, Viewport } from "./ipc";

export type SaveState = "saved" | "dirty" | "saving" | "error";

export type Settings = {
  theme: "system" | "light" | "dark";
  lang: "system" | "zh" | "en";
  /** 侧边栏排序，默认最新修改的在上面 */
  sort: "mtime" | "ctime" | "name";
  /** 启动时和之后每隔几小时查一次新版本，下载装好 */
  autoUpdate: boolean;
};
const DEFAULT_SETTINGS: Settings = { theme: "system", lang: "system", sort: "mtime", autoUpdate: true };
const loadSettings = (): Settings => {
  try {
    return { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem("settings") ?? "{}") };
  } catch {
    return DEFAULT_SETTINGS;
  }
};
const effectiveLang = (s: Settings): "zh" | "en" =>
  s.lang !== "system" ? s.lang : navigator.language.toLowerCase().startsWith("zh") ? "zh" : "en";

export type Tab = {
  path: string;
  title: string;
  phase: "loading" | "downloading" | "ready" | "error";
  error?: string;
  save: SaveState;
  savedAt?: number;
  saveError?: string;
  elements: number;
  banner?: string;
  /** 文件在外部被删除或移走 */
  missing?: boolean;
  /** 开始打开的时间：打开太久时提示可能在等 iCloud 下载 */
  openedAt?: number;
  /** 未处理的批注数 */
  comments?: number;
  /** 横幅上的按钮（撤销 Agent 修改等） */
  bannerAction?: { label: string; run: () => void };
  /** Agent 在后台改过、用户还没看 */
  agentDot?: boolean;
};

/** 连着的 Agent（Rust 侧 mcp::host::AgentView） */
export type AgentView = { id: number; name: string; status: "idle" | "working" | "waiting"; tool: string | null; path: string | null; files: string[]; since: number; last: number };
/** 批注输入框：放在画布坐标 scene（跟着镜头走）+ 指向的元素。editing = 改已有的那条批注（text 是它原来的文字，resolved = 已处理，保存后重新打开） */
export type CommentDraft = {
  path: string; targets: string[]; scene: { x: number; y: number };
  editing?: string; text?: string; resolved?: boolean;
};

/** 等用户处理的提示（装好的更新等重启）：不自动消失，普通 toast 也顶不掉它 */
export type Prompt = { id: string; msg: string; action?: { label: string; run: () => void } };

/** 正在放映：哪张图、第几页、要不要叠备注 */
export type Presenting = { path: string; index: number; total: number; notes: boolean; notesText: string };

export type ShellState = {
  roots: string[];
  trees: Record<string, TreeNode[]>;
  recent: string[];
  viewports: Record<string, Viewport>;
  tabs: Tab[];
  active: string | null;
  sidebar: boolean;
  focus: boolean;
  sync: Record<string, SyncStatus>;
  toast?: string;
  prompt?: Prompt;
  /** 侧边栏里正在行内重命名的路径 */
  renaming: string | null;
  /** 标签栏里正在双击改名的标签（和侧边栏分开，不会两边同时出输入框） */
  tabRenaming: string | null;
  history: boolean;
  fullscreen: boolean;
  sidebarWidth: number;
  settings: Settings;
  /** 实际生效的界面语言 */
  lang: "zh" | "en";
  settingsOpen: boolean;
  agents: AgentView[];
  commentDraft: CommentDraft | null;
  /** 批注收起成小圆点：只影响画布上的样子，不写进文件；所有标签共用，重启后保留 */
  notesFolded: boolean;
  presenting: Presenting | null;
};

let state: ShellState = {
  roots: [], trees: {}, recent: [], viewports: {}, tabs: [], active: null,
  sidebar: localStorage.getItem("sidebar") !== "0", focus: false, sync: {},
  renaming: null, tabRenaming: null, history: false, fullscreen: false,
  sidebarWidth: Number(localStorage.getItem("sidebarWidth")) || 240,
  settings: loadSettings(),
  lang: effectiveLang(loadSettings()),
  settingsOpen: false,
  agents: [],
  commentDraft: null,
  notesFolded: localStorage.getItem("notesFolded") === "1",
  presenting: null,
};

export function updateSettings(patch: Partial<Settings>) {
  const settings = { ...state.settings, ...patch };
  localStorage.setItem("settings", JSON.stringify(settings));
  setState({ settings, lang: effectiveLang(settings) });
}
const listeners = new Set<() => void>();

export const getState = () => state;
export function setState(patch: Partial<ShellState> | ((s: ShellState) => Partial<ShellState>)) {
  const p = typeof patch === "function" ? patch(state) : patch;
  state = { ...state, ...p };
  listeners.forEach((l) => l());
}
export function updateTab(path: string, patch: Partial<Tab>) {
  setState((s) => ({ tabs: s.tabs.map((t) => (t.path === path ? { ...t, ...patch } : t)) }));
}
export function subscribe(l: () => void) {
  listeners.add(l);
  return () => void listeners.delete(l);
}
export function useShell<T>(selector: (s: ShellState) => T): T {
  return useSyncExternalStore(subscribe, () => selector(state));
}

let toastTimer = 0;
export function toast(msg: string) {
  setState({ toast: msg });
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => setState({ toast: undefined }), 3500);
}

/** 同一个 id 再显示就替换掉 */
export const showPrompt = (prompt: Prompt) => setState({ prompt });
/** 只关掉这个 id 的，别的提示已经顶上来就不动 */
export function hidePrompt(id: string) {
  if (getState().prompt?.id === id) setState({ prompt: undefined });
}
