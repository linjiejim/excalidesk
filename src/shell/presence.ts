// 「Agent 在用」：标签栏和侧边栏上的小点。连着的 Agent 碰过这张图（files 里有它，和底部 Agent 栏同一个判断），
// 或者正在操作它（path 在工具调用一开始就设好）。
import type { AgentView } from "./store";

export type PresenceState = "working" | "waiting" | "idle";
export type Presence = { state: PresenceState; agents: { name: string; state: PresenceState; reading: boolean }[] };

const RANK: Record<PresenceState, number> = { idle: 0, waiting: 1, working: 2 };

/** 某个 Agent 对这张图来说在干什么：正在操作的只有它最近那张图，在等反馈的它碰过的图都算（和「发回」一样） */
export function stateFor(a: AgentView, path: string): PresenceState {
  if (a.status === "working" && a.path === path) return "working";
  if (a.status === "waiting") return "waiting";
  return "idle";
}

/** 只读的工具（底部 Agent 栏显示「正在看」而不是「正在画」） */
export const isReading = (tool: string | null) => !!tool && /^(read|render|list|get_)/.test(tool);

/** 没有 Agent 在用就是 null；几个 Agent 同时在用，取最忙的那个：working > waiting > idle */
export function presenceOf(agents: readonly AgentView[], path: string): Presence | null {
  // 碰过的图，加上正在操作、还没碰过的那张（第一次往里画的时候也有点）
  const here = agents.filter((a) => a.files.includes(path) || (a.status === "working" && a.path === path)).map((a) => {
    const state = stateFor(a, path);
    return { name: a.name, state, reading: state === "working" && isReading(a.tool) };
  });
  if (!here.length) return null;
  const state = here.reduce<PresenceState>((s, a) => (RANK[a.state] > RANK[s] ? a.state : s), "idle");
  return { state, agents: here };
}

/** 给 useShell 用的稳定键：小点只在状态或名单变了时才重渲染 */
export function presenceKey(agents: readonly AgentView[], path: string): string {
  const p = presenceOf(agents, path);
  return p ? `${p.state}|${p.agents.map((a) => `${a.name}:${a.state}${a.reading ? "r" : ""}`).join(",")}` : "";
}
