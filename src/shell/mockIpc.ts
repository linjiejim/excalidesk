// 浏览器里（npm run dev / preview）没有 Tauri：用内存假实现跑同一套外壳 UI，方便看界面、调样式。
import type { Persisted, SaveResult, SyncStatus, TreeNode } from "./ipc";

const ROOT = "/Users/demo/Library/Mobile Documents/com~apple~CloudDocs/Excalidraw";
const LOCAL = "/Users/demo/Code/docs";
const files = new Map<string, string>();
const empty = JSON.stringify({ type: "excalidraw", version: 2, elements: [], appState: {}, files: {} });
// 假文件名跟着界面语言走（官网截图要中英两版，scripts/site-screens.mjs）。
// 这个模块在真 App 里也会被加载，settings 坏了不能抛
const lang = (() => {
  try {
    return String(JSON.parse(localStorage.getItem("settings") ?? "{}")?.lang ?? "system");
  } catch {
    return "system";
  }
})();
const en = lang === "en" || (lang === "system" && !navigator.language.toLowerCase().startsWith("zh"));
const N = en
  ? { product: "Product", home: "Home redesign", journey: "User journey", arch: "Architecture", system: "System overview", flow: "Data flow", weekly: "Weekly sync" }
  : { product: "产品", home: "App 首页改版", journey: "用户旅程", arch: "架构", system: "系统架构", flow: "数据流", weekly: "周会白板" };
const LARGE = `${ROOT}/${N.arch}/${N.system}.excalidraw`;
const DATALESS = `${ROOT}/${N.arch}/${N.flow}.excalidraw`;
const seed = [`${ROOT}/${N.product}/${N.home}.excalidraw`, `${ROOT}/${N.product}/${N.journey}.excalidraw`, LARGE, DATALESS, `${LOCAL}/${N.weekly}.excalidraw`];
seed.forEach((p) => files.set(p, empty));
const state: Persisted = { roots: [ROOT, LOCAL], recent: [LARGE], viewports: {} };

function tree(root: string): TreeNode[] {
  const out: TreeNode[] = [];
  for (const p of [...files.keys()].filter((f) => f.startsWith(root + "/")).sort()) {
    const parts = p.slice(root.length + 1).split("/");
    let level = out, base = root;
    for (const [i, part] of parts.entries()) {
      base += "/" + part;
      const isFile = i === parts.length - 1;
      let n = level.find((x) => x.path === base);
      if (!n) {
        const mtime = Date.now() - (p.length % 7) * 3600e3;
        n = { name: isFile ? part.replace(/\.excalidraw$/, "") : part, path: base, dir: !isFile, children: isFile ? undefined : [], mtime, ctime: mtime - 86400e3, dataless: p === DATALESS };
        level.push(n);
      }
      level = n.children ?? [];
    }
  }
  return out;
}

const decode = (b: Uint8Array) => new TextDecoder().decode(b);
const ok = <T>(v: T) => Promise.resolve(v);
/** 浏览器预览里记住开关，和设置、标签栏弹出层共用。?mcp=0 从关掉开始。 */
let mcpEnabled = new URLSearchParams(location.search).get("mcp") !== "0";
// 假装连着的 Agent：Claude Code 在首页改版上等反馈；?agents=2 再加一个正在改架构图的 Codex；?agents=0 一个都没有
const agentsParam = new URLSearchParams(location.search).get("agents");
const now = Date.now();
const agents = agentsParam === "0" ? [] : [
  { id: 1, name: "Claude Code", status: "waiting" as const, tool: "wait_for_feedback", path: seed[0], files: [seed[0]], since: now, last: now },
  ...(agentsParam === "2" ? [{ id: 2, name: "Codex", status: "working" as const, tool: "draw", path: LARGE, files: [LARGE, seed[1]], since: now, last: now }] : []),
];
/** 改名后路径跟着换，和 Rust 的 Host::renamed 一样 */
const moved = (p: string, from: string, to: string) => (p === from ? to : p.startsWith(from + "/") ? to + p.slice(from.length) : p);

export const mockIpc = {
  state: () => ok(state),
  pickWorkspace: () => ok(null),
  reorderRoots: (roots: string[]) => { state.roots = roots; return ok(undefined); },
  recentRemove: (p: string) => { state.recent = state.recent.filter((r) => r !== p); return ok(undefined); },
  setMenuLang: () => ok(undefined),
  addWorkspace: () => ok(undefined),
  removeWorkspace: () => ok(undefined),
  icloudDefaultDir: () => ok(ROOT),
  tree: (root: string) => ok(tree(root)),
  watch: () => ok(undefined),
  setViewport: () => ok(undefined),
  syncStatus: (): Promise<SyncStatus> => ok({ ubiquitous: true, dataless: false, downloaded: true, uploaded: true, uploading: false, downloading: false, conflict: false }),
  reveal: () => ok(undefined),
  realPath: (p: string) => ok(p),
  takePendingOpens: () => ok([] as string[]),
  openDoc: async (p: string) => (p === LARGE ? fetch("/scenes/large.excalidraw").then((r) => r.text()) : files.get(p) ?? empty),
  diskStatus: () => ok("same"),
  closeDoc: () => ok(undefined),
  saveDoc: (_: string, body: Uint8Array): Promise<SaveResult> => ok({ bytes: body.length, elements: 0, ms: 1 }),
  createDoc: (dir: string) => { const p = `${dir}/未命名.excalidraw`; files.set(p, empty); return ok(p); },
  pickOpenFile: () => ok(null),
  pickSavePath: () => ok(null),
  writeBytes: (p: string, b: Uint8Array) => { files.set(p, decode(b)); return ok(undefined); },
  closeNow: () => ok(undefined),
  restartNow: () => ok(undefined),
  historyList: () => ok([{ id: "1", ts: Date.now() - 3600e3, reason: "auto", elements: 3048, bytes: 1 }, { id: "2", ts: Date.now() - 86400e3, reason: "before_external", elements: 3000, bytes: 1 }]),
  historyRead: () => fetch("/scenes/large.excalidraw").then((r) => r.text()),
  historySnapshot: () => ok(null),
  conflictsList: () => ok([]),
  conflictRead: () => ok(empty),
  conflictsResolve: () => ok(undefined),
  rename: (from: string, name: string) => {
    const to = `${from.slice(0, from.lastIndexOf("/"))}/${name}${from.endsWith(".excalidraw") && !name.endsWith(".excalidraw") ? ".excalidraw" : ""}`;
    for (const p of [...files.keys()]) {
      const n = moved(p, from, to);
      if (n !== p) { files.set(n, files.get(p)!); files.delete(p); }
    }
    for (const a of agents) {
      a.files = a.files.map((f) => moved(f, from, to));
      a.path = a.path && moved(a.path, from, to);
    }
    return ok(to);
  },
  duplicate: (p: string) => ok(p),
  trash: () => ok(""),
  mkdir: (parent: string) => ok(`${parent}/新建文件夹`),
  copyText: () => ok(undefined),
  confirm: (_t: string, m: string) => ok(window.confirm(m)),
  debugRemove: () => ok(undefined),
  selftestDir: () => ok("/tmp"),
  debugRead: (p: string) => ok(files.get(p) ?? ""),
  debugSize: () => ok(0),
  externalEdit: () => ok(undefined),
  benchResult: () => ok(""),
  mcpReady: () => ok(agents.map((a) => ({ ...a, files: [...a.files] }))),
  mcpReply: () => ok(undefined),
  mcpSend: () => ok({ woke: ["Claude Code"], pushed: [] as string[] }),
  mcpInfo: () => ok({ exe: "/Applications/Excalidesk.app/Contents/MacOS/excalidesk", socket: "", enabled: mcpEnabled }),
  mcpSetEnabled: (on: boolean) => { mcpEnabled = on; return ok(undefined); },
};
