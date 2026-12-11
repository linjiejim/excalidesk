#!/usr/bin/env python3 -I
"""MCP 端到端自测：真 App + 真 `excalidesk --mcp`，扮演 Agent 走一遍「画 → 用户批注 → 发回 → 改 → 处理批注」。
最后一节换成命令行（`excalidesk <tool> …`，skill 用的那条路）再走一遍，外加 install / uninstall。

用临时工作区、临时状态文件和单独的 socket，不碰正在用的 Excalidesk。App 以 --mcp-selftest 启动：
Agent 一调用 wait_for_feedback，前端就替用户给 id 为 login 的元素加一条批注并点「发回」。

用法：bench/mcp-e2e.py [--show] [App 路径，默认 src-tauri/target/release/bundle/macos/Excalidesk.app]
默认无头（--headless：窗口停在屏幕外、不抢前台）；--show 用正常窗口跑。
"""
import json, os, shutil, subprocess, sys, tempfile, threading, time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ARGS = [a for a in sys.argv[1:] if a != "--show"]
SHOW = "--show" in sys.argv[1:]
APP = Path(ARGS[0]) if ARGS else ROOT / "src-tauri/target/release/bundle/macos/Excalidesk.app"
EXE = APP / "Contents/MacOS/excalidesk"
TMP = Path(tempfile.mkdtemp(prefix="excalidesk-mcp-e2e-"))
WS = TMP / "workspace"
WS.mkdir()
(WS / "sub").mkdir()
OUTSIDE = TMP / "outside.excalidraw"
OUTSIDE.write_text(json.dumps({"type": "excalidraw", "version": 2, "elements": [], "appState": {}, "files": {}}))
STATE = TMP / "state/state.json"
STATE.parent.mkdir()
STATE.write_text(json.dumps({"roots": [str(WS.resolve())], "recent": [], "viewports": {}}))
SOCK = Path("/tmp") / f"excalidesk-e2e-{os.getpid()}.sock"
ENV = {**os.environ, "EXCALIDESK_MCP_SOCKET": str(SOCK)}

results = []


def step(name, ok, detail=""):
    results.append(ok)
    print(f"{'PASS' if ok else 'FAIL'}  {name}  {str(detail)[:300]}")


class Client:
    """最小的 MCP stdio 客户端：一行一个 JSON-RPC 消息"""

    def __init__(self, name):
        self.p = subprocess.Popen([str(EXE), "--mcp"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=ENV, text=True)
        self.id = 0
        self.lock = threading.Lock()
        self.pending = {}
        self.notes = []
        threading.Thread(target=self._read, daemon=True).start()
        r = self.request("initialize", {"protocolVersion": "2025-11-25", "capabilities": {}, "clientInfo": {"name": name, "version": "1"}})
        self.info = r
        self.notify("notifications/initialized")

    def _read(self):
        for line in self.p.stdout:
            m = json.loads(line)
            if "id" in m and m["id"] in self.pending:
                self.pending[m["id"]]["msg"] = m
                self.pending[m["id"]]["ev"].set()
            else:
                self.notes.append(m)

    def send(self, m):
        with self.lock:
            self.p.stdin.write(json.dumps(m) + "\n")
            self.p.stdin.flush()

    def notify(self, method, params=None):
        self.send({"jsonrpc": "2.0", "method": method, **({"params": params} if params else {})})

    def request(self, method, params=None, timeout=120):
        with self.lock:
            self.id += 1
            i = self.id
        slot = {"ev": threading.Event()}
        self.pending[i] = slot
        self.send({"jsonrpc": "2.0", "id": i, "method": method, **({"params": params} if params is not None else {})})
        if not slot["ev"].wait(timeout):
            raise TimeoutError(method)
        m = slot["msg"]
        if "error" in m:
            raise RuntimeError(m["error"])
        return m["result"]

    def call(self, tool, args, timeout=120, progress=None):
        params = {"name": tool, "arguments": args}
        if progress:
            params["_meta"] = {"progressToken": progress}
        r = self.request("tools/call", params, timeout)
        texts = [c["text"] for c in r["content"] if c["type"] == "text"]
        images = [c for c in r["content"] if c["type"] == "image"]
        return r.get("isError", False), texts, images

    def close(self):
        self.p.stdin.close()
        self.p.wait(5)


def js(texts):
    return json.loads(texts[0])


app = subprocess.Popen([str(EXE), f"--state={STATE}", "--mcp-selftest", *([] if SHOW else ["--headless"])], env=ENV, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
try:
    for _ in range(80):
        if SOCK.exists():
            break
        time.sleep(0.25)
    step("App 监听 socket", SOCK.exists(), SOCK)
    mode = oct(SOCK.stat().st_mode & 0o777) if SOCK.exists() else None
    step("socket 只有本人可读写", mode == "0o600", mode)

    a = Client("claude-code")
    step("握手：协议 2025-11-25 + channels 能力", a.info["protocolVersion"] == "2025-11-25" and "claude/channel" in a.info["capabilities"].get("experimental", {}), a.info["protocolVersion"])
    tools = [t["name"] for t in a.request("tools/list")["tools"]]
    step("11 个工具", len(tools) == 11, tools)

    err, t, _ = a.call("list_drawings", {})
    step("list_drawings 列出工作区", not err and str(WS.resolve()) in js(t)["workspaces"], t[0][:120])

    err, t, _ = a.call("open_drawing", {"create": "e2e 原型"})
    path = js(t)["path"] if not err else None
    step("open_drawing 新建", not err and path and Path(path).exists(), t)

    login = [
        {"type": "rectangle", "id": "phone", "x": 0, "y": 0, "width": 260, "height": 460},
        {"type": "text", "id": "title", "x": 24, "y": 28, "text": "Welcome back", "fontSize": 24},
        {"type": "rectangle", "id": "login", "x": 24, "y": 210, "width": 212, "height": 44, "backgroundColor": "#a5d8ff", "fillStyle": "solid", "label": {"text": "Sign in"}},
        {"type": "ellipse", "id": "home", "x": 400, "y": 200, "width": 140, "height": 70, "label": {"text": "Home"}},
        {"type": "arrow", "id": "go", "start": {"id": "login"}, "end": {"id": "home"}, "label": {"text": "ok"}},
    ]
    err, t, _ = a.call("draw", {"path": path, "elements": login, "frame": "Option A", "style": "clean"})
    step("draw：frame + 箭头绑定", not err and "login" in js(t)["created"], t[0][:200])
    err, t, _ = a.call("draw", {"path": path, "elements": [{"type": "rectangle", "id": "login", "x": 0, "y": 0, "width": 10, "height": 10}]})
    step("draw：重复 id 报错", err and "already used" in t[0], t)
    # 模型常把每个元素再编码成字符串（Codex 实测这么干过）：照样要能画
    err, t, _ = a.call("draw", {"path": path, "at": {"x": 0, "y": 600}, "elements": [json.dumps({"type": "text", "id": "hint", "x": 0, "y": 0, "text": "Forgot password?"})]})
    step("draw：元素被编码成字符串也能画", not err and "hint" in js(t)["created"], t[0][:160])
    err, t, _ = a.call("draw_mermaid",{"path": path, "frame": "Flow", "mermaid": "flowchart LR\n A[Open] --> B{Signed in?}\n B -- yes --> C[Home]\n B -- no --> D[Sign in]"})
    step("draw_mermaid", not err and len(js(t)["created"]) >= 4, t[0][:160] if t else "")

    err, t, _ = a.call("read_drawing", {"path": path})
    d = js(t) if not err else {}
    go = next((e for e in d.get("elements", []) if e["id"] == "go"), {})
    step("read_drawing：两个 frame、箭头两端", len(d.get("frames", [])) == 2 and go.get("start") == "login" and go.get("end") == "home", {"frames": d.get("frames"), "go": go})
    step("read_drawing：标签并进容器、记作者", any(e["id"] == "login" and e.get("text") == "Sign in" and e.get("by") == "Claude Code" for e in d.get("elements", [])))

    err, t, img = a.call("render_drawing", {"path": path, "frame": "Option A"})
    import base64
    png = base64.b64decode(img[0]["data"]) if img else b""
    step("render_drawing 返回 PNG", not err and png[:8] == b"\x89PNG\r\n\x1a\n", t)

    err, t, _ = a.call("get_feedback", {"path": path})
    fb = js(t)
    step("get_feedback：Agent 自己画的不算改动", not err and fb["comments"] == [] and not any(fb["changes"].values()), fb.get("summary"))

    # 「用户」（外部编辑）直接改文件：加一个矩形
    doc = json.loads(Path(path).read_text())
    doc["elements"].append({"id": "user-box", "type": "rectangle", "x": -400, "y": 0, "width": 100, "height": 60, "version": 1, "versionNonce": 1, "isDeleted": False,
                            "angle": 0, "strokeColor": "#1e1e1e", "backgroundColor": "transparent", "fillStyle": "solid", "strokeWidth": 2, "strokeStyle": "solid", "roughness": 1,
                            "opacity": 100, "groupIds": [], "frameId": None, "roundness": None, "seed": 1, "boundElements": None, "updated": 1, "link": None, "locked": False})
    time.sleep(1.1)
    Path(path).write_text(json.dumps(doc))
    time.sleep(2.5)
    err, t, _ = a.call("get_feedback", {"path": path})
    fb = js(t)
    step("get_feedback：外部加的元素算用户改动", [e["id"] for e in fb["changes"]["added"]] == ["user-box"], fb["changes"])

    # 第二个 Agent 也看过这张图：用户点一次「发回」，两个 Agent 各自都要收到
    b = Client("codex")
    b.call("read_drawing", {"path": path})

    # 自测钩子（只演一次）：App 看到 Agent 在等，就给 login 加批注并点「发回」
    err, t, img = a.call("wait_for_feedback", {"path": path, "timeout_seconds": 60}, progress="w1")
    fb = js(t) if not err else {}
    c = (fb.get("comments") or [{}])[0]
    err, t, _ = b.call("get_feedback", {"path": path})
    fbb = js(t)
    step("另一个 Agent 也收到同一次发回", fbb.get("sent") is True and len(fbb.get("comments", [])) == 1 and fbb["comments"][0].get("new") is True, fbb.get("summary"))
    step("wait_for_feedback：收到批注和指向的元素", fb.get("sent") is True and c.get("text") == "make the button green" and c.get("targets", [{}])[0].get("id") == "login" and c.get("new") is True, fb)
    step("wait_for_feedback 附带 PNG", bool(img))
    err, t, _ = a.call("wait_for_feedback", {"path": path, "timeout_seconds": 5})
    step("wait_for_feedback 没人发回时超时返回", not err and "No feedback yet" in t[0], t)

    err, t, _ = a.call("update_elements", {"path": path, "updates": [{"id": "login", "backgroundColor": "#b2f2bb", "text": "Continue"}, {"id": "home", "x": 420, "y": 320}]})
    step("update_elements", not err and js(t)["missing"] == [], t[0][:200])
    err, t, _ = a.call("update_elements", {"path": path, "updates": [{"id": "phone", "text": "Phone"}]})
    ph = next((e for e in js(a.call("read_drawing", {"path": path})[1])["elements"] if e["id"] == "phone"), {})
    step("update_elements：给没标签的形状加标签", not err and ph.get("text") == "Phone", ph)
    err, t, _ = a.call("update_elements", {"path": path, "updates": [{"id": "phone", "text": ""}]})
    ph = next((e for e in js(a.call("read_drawing", {"path": path})[1])["elements"] if e["id"] == "phone"), {})
    step("update_elements：空字符串去掉标签", not err and "text" not in ph, t[0][:160])
    # 改形状的描边色：标签跟着变（和在 Excalidraw 里选中形状改颜色一样）；字段全没生效的不算 updated
    err, t, _ = a.call("update_elements", {"path": path, "updates": [{"id": "login", "strokeColor": "#2f9e44"}, {"id": "home", "foo": 1}]})
    r = js(t) if not err else {}
    lbl = next((e for e in json.loads(Path(path).read_text())["elements"] if e.get("containerId") == "login" and not e.get("isDeleted")), {})
    step("update_elements：形状改描边色，标签跟着变", not err and lbl.get("strokeColor") == "#2f9e44", lbl.get("strokeColor"))
    step("update_elements：字段全没生效的不算 updated", r.get("updated") == ["login"] and [i["id"] for i in r.get("ignored", [])] == ["home"], r)
    err, t, _ = a.call("delete_elements", {"path": path, "ids": [c.get("id", "?")]})
    step("delete_elements 不许删用户批注", err and "resolve_comments" in t[0], t)
    err, t, _ = a.call("resolve_comments", {"path": path, "comments": [{"id": c.get("id", "?"), "reply": "made it green"}]})
    step("resolve_comments", not err and js(t)["resolved"] == [c.get("id")], t)
    err, t, _ = a.call("read_drawing", {"path": path})
    d = js(t)
    cm = d["comments"][0] if d["comments"] else {}
    lg = next((e for e in d["elements"] if e["id"] == "login"), {})
    step("read_drawing：批注已处理、按钮已改", cm.get("status") == "resolved" and cm.get("reply") == "made it green" and lg.get("text") == "Continue" and lg.get("bg") == "#b2f2bb", {"comment": cm, "login": lg})
    err, t, _ = a.call("get_feedback", {"path": path})
    fb = js(t)
    step("get_feedback：Agent 改的不回报给自己", fb["comments"] == [] and not any(fb["changes"].values()), fb["changes"])

    # 图层顺序、复用删掉的 id、没生效的字段要报出来、箭头头部
    _, t, _ = a.call("open_drawing", {"create": "layers"})
    lp = js(t)["path"]

    def stack(fid=None):
        """文件里一个 frame 内（或不在 frame 里）的活元素，从下到上；按 index 排，同时核对数组顺序和 index 一致"""
        els = [e for e in json.loads(Path(lp).read_text())["elements"] if not e.get("isDeleted")]
        arr = [e["id"] for e in els if e.get("frameId") == fid and e["type"] != "frame"]
        by_index = [e["id"] for e in sorted(els, key=lambda e: e["index"]) if e.get("frameId") == fid and e["type"] != "frame"]
        return arr if arr == by_index else ["index 和数组顺序不一致", arr, by_index]

    err, t, _ = a.call("draw", {"path": lp, "frame": "L", "style": "clean", "elements": [
        {"type": "rectangle", "id": "c1", "x": 0, "y": 0, "width": 120, "height": 60, "label": {"text": "one"}},
        {"type": "rectangle", "id": "c2", "x": 200, "y": 0, "width": 120, "height": 60},
        {"type": "rectangle", "id": "bg", "x": -20, "y": -20, "width": 360, "height": 100, "backgroundColor": "#e9ecef", "fillStyle": "solid", "order": "back"},
        {"type": "arrow", "id": "ln", "start": {"id": "c1"}, "end": {"id": "c2"}},
    ]})
    fid = js(t)["frame"] if not err else None
    st = stack(fid)
    step("draw：order back 放到 frame 最下面", not err and st[0] == "bg" and st.index("c1") < st.index("ln"), st)
    err, t, _ = a.call("draw", {"path": lp, "elements": [{"type": "rectangle", "id": "zz", "x": 0, "y": 0, "width": 1, "height": 1, "order": "middle"}]})
    step("draw：order 写错报错", err and "order" in t[0], t)

    a.call("update_elements", {"path": lp, "updates": [{"id": "c1", "order": "front"}]})
    st = stack(fid)
    lab = next(e["id"] for e in json.loads(Path(lp).read_text())["elements"] if e.get("containerId") == "c1" and not e.get("isDeleted"))
    step("update_elements：order front，标签跟着", st[-2:] == ["c1", lab], st)
    a.call("update_elements", {"path": lp, "updates": [{"id": lab, "order": "back"}]})
    st = stack(fid)
    step("update_elements：对标签调 order 等于对容器", st[:2] == ["c1", lab], st)

    err, t, _ = a.call("update_elements", {"path": lp, "updates": [{"id": fid, "backgroundColor": "#eee", "name": "L2"}, {"id": "c2", "foo": 1, "endArrowhead": "dot"}, {"id": "ln", "endArrowhead": "triangle", "startArrowhead": "dot"}]})
    r = js(t) if not err else {}
    ig = {(i["id"], tuple(i["fields"])) for i in r.get("ignored", [])}
    raw = {e["id"]: e for e in json.loads(Path(lp).read_text())["elements"]}
    step("update_elements：没生效的字段报 ignored", ig == {(fid, ("backgroundColor",)), ("c2", ("foo",)), ("c2", ("endArrowhead",))} and raw[fid]["name"] == "L2" and raw[fid]["backgroundColor"] == "transparent", r)
    step("update_elements：箭头头部", raw["ln"]["endArrowhead"] == "triangle" and raw["ln"]["startArrowhead"] == "dot", {k: raw["ln"][k] for k in ("startArrowhead", "endArrowhead")})

    old_v = raw["c2"]["version"]
    a.call("delete_elements", {"path": lp, "ids": ["c2"]})
    err, t, _ = a.call("draw", {"path": lp, "frame": fid, "elements": [{"type": "ellipse", "id": "c2", "x": 0, "y": 0, "width": 80, "height": 80}]})
    raw = {e["id"]: e for e in json.loads(Path(lp).read_text())["elements"]}
    step("draw：删掉的 id 可以再用（版本压过删除记录、放最上面）", not err and raw["c2"]["type"] == "ellipse" and not raw["c2"].get("isDeleted") and raw["c2"]["version"] > old_v + 1 and stack(fid)[-1] == "c2", t[0][:160])
    err, t, _ = a.call("draw", {"path": lp, "elements": [{"type": "rectangle", "id": "c1", "x": 0, "y": 0, "width": 1, "height": 1}]})
    step("draw：活着的 id 仍然不许重复", err and "already used" in t[0], t)
    a.call("delete_elements", {"path": lp, "ids": ["bg"]})
    err, t, _ = a.call("draw", {"path": lp, "frame": fid, "elements": [{"type": "rectangle", "id": "bg", "x": 0, "y": 0, "width": 10, "height": 10}, {"type": "rectangle", "id": "fg", "x": 0, "y": 0, "width": 10, "height": 10}]})
    st = stack(fid)
    step("draw：复用的 id 和新 id 一起画，按请求先后叠放", not err and st[-2:] == ["bg", "fg"], st)
    a.call("update_elements", {"path": lp, "updates": [{"id": "fg", "order": "front"}, {"id": "fg", "order": "back"}]})
    st = stack(fid)
    step("update_elements：同一元素调了几次 order，最后一次算数", st[0] == "fg", st)
    err, t, _ = a.call("get_feedback", {"path": lp})
    fb = js(t)
    step("get_feedback：Agent 调图层、复用 id 都不算用户改动", not any(fb["changes"].values()), fb["changes"])

    # 演示文稿：固定尺寸页、横排、不撑大、备注、放映顺序（docs/specs/20261117-presentation-mode.md）
    _, t, _ = a.call("open_drawing", {"create": "deck"})
    dp = js(t)["path"]

    def frames_in_file():
        return {e["name"]: e for e in json.loads(Path(dp).read_text())["elements"] if e["type"] == "frame" and not e.get("isDeleted")}

    err, t, _ = a.call("draw", {"path": dp, "slide": True, "frame": "Intro", "style": "clean", "notes": "Say hello.", "elements": [
        {"type": "text", "id": "title", "x": 120, "y": 120, "text": "Decks in Excalidesk", "fontSize": 72},
    ]})
    r1 = js(t) if not err else {}
    err2, t2, _ = a.call("draw", {"path": dp, "slide": True, "frame": "Plan", "style": "clean", "elements": [
        {"type": "text", "id": "plan", "x": 120, "y": 120, "text": "Plan", "fontSize": 72},
        {"type": "rectangle", "id": "wide", "x": 1700, "y": 500, "width": 400, "height": 200},
    ]})
    r2 = js(t2) if not err2 else {}
    fr = frames_in_file()
    intro, plan = fr.get("Intro", {}), fr.get("Plan", {})
    step("draw slide：1920×1080 固定页、带标记", not err and (intro.get("width"), intro.get("height")) == (1920, 1080) and intro.get("customData", {}).get("excalidesk", {}).get("slide") is True, {k: intro.get(k) for k in ("x", "y", "width", "height")})
    step("draw slide：第二页在右边 160、顶边对齐", not err2 and plan.get("x") == intro.get("x", 0) + 1920 + 160 and plan.get("y") == intro.get("y"), {k: plan.get(k) for k in ("x", "y")})
    step("draw slide：超出的报 overflow，页不撑大", r2.get("overflow") == ["wide"] and (plan.get("width"), plan.get("height")) == (1920, 1080), r2.get("overflow"))
    nf = next((f for f in fr.values() if f.get("customData", {}).get("excalidesk", {}).get("notesFor") == intro.get("id")), {})
    step("draw slide：notes 在页下方建备注 frame", r1.get("notes") and nf.get("y") == intro.get("y", 0) + 1080 + 80 and nf.get("x") == intro.get("x") and "overflow" not in r1, {k: nf.get(k) for k in ("name", "x", "y")})
    err, t, _ = a.call("draw", {"path": dp, "slide": True, "frame": "Intro", "elements": [], "notes": "Say hello, then the plan."})
    step("draw slide：再给 notes 是替换文字", not err and js(t).get("notes") == r1.get("notes") and len(frames_in_file()) == 3, t[0][:160])
    err, t, _ = a.call("draw", {"path": dp, "notes": "x", "elements": [{"type": "text", "x": 0, "y": 0, "text": "x"}]})
    step("draw：notes 不带 slide 报错", err and "slide" in t[0], t)
    err, t, _ = a.call("draw_mermaid", {"path": dp, "slide": True, "frame": "Flow", "mermaid": "flowchart LR\n A[Draw] --> B[Present] --> C[PDF]"})
    flow = frames_in_file().get("Flow", {})
    # Plan 页上的 wide 伸出页外到 plan.x + 2100：新页跳过它，再空 160
    step("draw_mermaid slide：第三页（跳过伸出来的内容）、不撑大", not err and flow.get("x") == plan.get("x", 0) + 2100 + 160 and flow.get("y") == plan.get("y") and (flow.get("width"), flow.get("height")) == (1920, 1080), {k: flow.get(k) for k in ("x", "y", "width", "height")})
    err, t, _ = a.call("read_drawing", {"path": dp})
    d = js(t) if not err else {}
    sl = d.get("slides", [])
    step("read_drawing：slides 按放映顺序、带备注", [x.get("name") for x in sl] == ["Intro", "Plan", "Flow"] and sl[0].get("notes") == "Say hello, then the plan." and sl[0].get("fixed") is True and "notes" not in sl[1], sl)
    step("read_drawing：备注 frame 标了 notesFor", [f.get("notesFor") for f in d.get("frames", []) if f.get("notesFor")] == [intro.get("id")], d.get("frames"))
    a.call("update_elements", {"path": dp, "updates": [{"id": intro["id"], "y": intro["y"] + 3000}]})
    nf2 = next((f for f in frames_in_file().values() if f["id"] == nf.get("id")), {})
    step("update_elements：挪页时备注跟着走", nf2.get("y") == nf.get("y", 0) + 3000 and nf2.get("x") == nf.get("x"), {k: nf2.get(k) for k in ("x", "y")})
    err, t, img = a.call("render_drawing", {"path": dp, "frame": "Plan"})
    step("render_drawing 单独一页", not err and bool(img), t)
    err, t, _ = a.call("get_feedback", {"path": dp})
    step("get_feedback：Agent 建页、写备注都不算用户改动", not err and not any(js(t)["changes"].values()), js(t)["changes"] if not err else t)

    err, t, _ = a.call("read_drawing", {"path": str(OUTSIDE)})
    step("工作区外的文件拒绝", err and "outside" in t[0], t)
    err, t, _ = a.call("open_drawing", {"create": "x", "dir": "/tmp"})
    step("工作区外不能新建", err, t)
    err, t, _ = a.call("open_drawing", {"create": "x", "dir": str(TMP / "outside-new" / "deep")})
    step("工作区外的文件夹不会被建出来", err and not (TMP / "outside-new").exists(), t)

    same = {}
    th = [threading.Thread(target=lambda cl, k: same.__setitem__(k, js(cl.call("open_drawing", {"create": "same"})[1])["path"]), args=(cl, k)) for cl, k in ((a, "a"), (b, "b"))]
    [x.start() for x in th]
    [x.join(60) for x in th]
    step("两个 Agent 同时新建同名的图，各拿一个文件", len(set(same.values())) == 2, same)

    # 多个 Agent 同时改不同的图（都不在当前标签）
    _, t1, _ = a.call("open_drawing", {"create": "agent-a", "dir": "sub"})
    _, t2, _ = b.call("open_drawing", {"create": "agent-b"})
    pa, pb = js(t1)["path"], js(t2)["path"]
    out = {}

    def work(cl, p, key):
        out[key] = [cl.call("draw_mermaid", {"path": p, "frame": f"{key} {i}", "mermaid": f"flowchart LR\n A{i}[{key} {i}] --> B{i}[done]"})[0] for i in range(3)]

    th = [threading.Thread(target=work, args=(a, pa, "A")), threading.Thread(target=work, args=(b, pb, "B"))]
    [x.start() for x in th]
    [x.join(120) for x in th]
    time.sleep(1)
    na = sum(1 for e in json.loads(Path(pa).read_text())["elements"] if e["type"] == "frame")
    nb = sum(1 for e in json.loads(Path(pb).read_text())["elements"] if e["type"] == "frame")
    step("两个 Agent 并行各画各的图，都已存盘", out.get("A") == [False] * 3 and out.get("B") == [False] * 3 and na == 3 and nb == 3, {"A": na, "B": nb})
    authors = {e.get("customData", {}).get("excalidesk", {}).get("by") for e in json.loads(Path(pb).read_text())["elements"]}
    step("作者标记区分两个 Agent", "Codex" in authors, authors)

    # 用户把 Agent 正在等的图改名（前端替用户改成 renamed，再在新名字上点「发回」）：host 跟着换路径，在等的 Agent 照样收到
    _, t, _ = a.call("open_drawing", {"create": "rename-me"})
    rp = Path(js(t)["path"])
    draw_err, _, _ = a.call("draw", {"path": str(rp), "elements": [{"type": "rectangle", "id": "box", "x": 0, "y": 0, "width": 120, "height": 60}]})
    err, t, _ = a.call("wait_for_feedback", {"path": str(rp), "timeout_seconds": 30, "render": False}, timeout=60)
    newp = rp.with_name("renamed.excalidraw")
    fb = js(t) if not err and t[0].lstrip().startswith("{") else {}
    step("改名后在新名字上发回，在等的 Agent 收到", fb.get("path") == str(newp) and fb.get("sent") is True and newp.exists() and not rp.exists(), t[0][:200])
    # 基线跟着搬了：有差异可比（没搬会是 null + "No earlier snapshot"），Agent 自己画的框不算用户改动
    step("改名后基线还在，Agent 自己画的不算改动", not draw_err and fb.get("changes") is not None and not any(fb["changes"].values()), fb.get("changes"))
    step("改名后 Agent 用新路径照常读", not a.call("read_drawing", {"path": str(newp)})[0], str(newp))
    b.close()
    a.close()
    time.sleep(0.5)

    # ── 命令行：一次调用一条短连接，同一个 Agent 会话的多次调用算一个 Agent ──
    CLI_ENV = {k: v for k, v in ENV.items() if k not in ("CODEX_THREAD_ID", "EXCALIDESK_AGENT", "EXCALIDESK_SESSION")}
    CLI_ENV.update({"CLAUDECODE": "1", "CLAUDE_CODE_SESSION_ID": f"e2e-cli-{os.getpid()}", "TMPDIR": f"{TMP}/"})

    def cli(*args, stdin=None, env=None, timeout=120):
        r = subprocess.run([str(EXE), *args], input=stdin, capture_output=True, text=True, env=env or CLI_ENV, timeout=timeout)
        return r.returncode, r.stdout, r.stderr

    def cli_bg(*args, stdin=None):
        pr = subprocess.Popen([str(EXE), *args], stdin=subprocess.PIPE if stdin is not None else subprocess.DEVNULL,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=CLI_ENV)
        if stdin is not None:
            pr.stdin.write(stdin)
            pr.stdin.close()
        return pr

    code, out, _ = cli("tools")
    step("命令行 tools 列出 11 个工具", code == 0 and all(f"{t} " in out for t in tools), out[:120])
    code, out, _ = cli("tools", "draw")
    step("命令行 tools draw：说明 + 参数", code == 0 and "skeleton format" in out and "elements: array (required)" in out, out[-120:])
    code, out, _ = cli("help")
    step("命令行 help：协作流程 + 用法", code == 0 and out.startswith("Excalidesk is") and "excalidesk <tool>" in out, out[:80])
    code, _, err = cli("drw")
    step("命令行：拼错的命令退出码 2", code == 2 and "unknown command" in err, err)

    code, out, err = cli("open_drawing", "create=cli-demo")
    cp = json.loads(out)["path"] if code == 0 else ""
    step("命令行 open_drawing（key=value）", code == 0 and cp.endswith("/cli-demo.excalidraw"), out or err)
    els = {"path": cp, "frame": "CLI", "style": "clean", "elements": [
        {"type": "rectangle", "id": "card", "x": 0, "y": 0, "width": 300, "height": 200},
        {"type": "rectangle", "id": "cta", "x": 40, "y": 130, "width": 220, "height": 44, "label": {"text": "Start"}}]}
    code, out, err = cli("draw", "-", stdin=json.dumps(els))
    step("命令行 draw（stdin 传 JSON）", code == 0 and "cta" in json.loads(out)["created"], out[:160] or err)

    # 两次调用同时跑：还是同一个 Agent（作者都是 Claude Code，不会冒出 Claude Code 2）
    p1 = cli_bg("draw", "-", stdin=json.dumps({"path": cp, "frame": "CLI", "elements": [{"type": "text", "id": "t1", "x": 20, "y": 20, "text": "one"}]}))
    p2 = cli_bg("draw", "-", stdin=json.dumps({"path": cp, "frame": "CLI", "elements": [{"type": "text", "id": "t2", "x": 20, "y": 60, "text": "two"}]}))
    p1.wait(60)
    p2.wait(60)
    code, out, _ = cli("read_drawing", f"path={cp}")
    by = {e["id"]: e.get("by") for e in (json.loads(out) if code == 0 else {}).get("elements", [])}
    step("命令行：并行的两次调用算同一个 Agent", p1.returncode == 0 and p2.returncode == 0 and by.get("t1") == by.get("t2") == by.get("cta") == "Claude Code", by)

    code, out, _ = cli("render_drawing", f"path={cp}", "frame=CLI")
    img = next((ln[len("image: "):] for ln in out.splitlines() if ln.startswith("image: ")), "")
    step("命令行 render_drawing：PNG 存成文件", code == 0 and img and Path(img).read_bytes()[:8] == b"\x89PNG\r\n\x1a\n", out)

    code, out, _ = cli("get_feedback", f"path={cp}")
    fb = json.loads(out) if code == 0 else {}
    step("命令行：跨进程基线接得上，自己画的不算改动", fb.get("changes") is not None and not any(fb["changes"].values()), fb.get("changes"))

    # 后台等反馈，不带 path（靠 host 记住这个会话碰过的图）：自测钩子替用户给 cta 加批注并点「发回」。
    # 等的同时再调一次别的工具，等待不能被打断
    w = cli_bg("wait_for_feedback", "timeout_seconds=60")
    time.sleep(0.3)
    code2, _, _ = cli("list_drawings")
    out, err = w.communicate(timeout=90)
    fb = json.loads(out.split("\nimage: ")[0]) if w.returncode == 0 and out.lstrip().startswith("{") else {}
    c = (fb.get("comments") or [{}])[0]
    step("命令行 wait_for_feedback（后台、不带 path）收到批注", fb.get("sent") is True and c.get("text") == "cli works" and c.get("targets", [{}])[0].get("id") == "cta", out[:300] or err)
    step("命令行 wait_for_feedback 附带 PNG 文件，等待中别的调用照常", "image: " in out and code2 == 0, out[-160:])

    rf = TMP / "resolve.json"
    rf.write_text(json.dumps({"comments": [{"id": c.get("id"), "reply": "done"}]}))
    code, out, err = cli("resolve_comments", f"path={cp}", f"@{rf}")
    step("命令行 resolve_comments（@file 传参）", code == 0 and json.loads(out)["resolved"] == [c.get("id")], out or err)
    code, out, err = cli("read_drawing", "path=/nope/none")
    step("命令行：工具报错进 stderr、退出码 1", code == 1 and not out and "doesn't exist" in err, err)

    cx = {**CLI_ENV, "CODEX_THREAD_ID": f"e2e-codex-{os.getpid()}"}
    cli("draw", "-", stdin=json.dumps({"path": cp, "elements": [{"type": "text", "id": "cx", "x": 500, "y": 0, "text": "codex"}]}), env=cx)
    code, out, _ = cli("read_drawing", f"path={cp}")
    by = {e["id"]: e.get("by") for e in (json.loads(out) if code == 0 else {}).get("elements", [])}
    step("命令行：在 Codex 里跑认成 Codex", by.get("cx") == "Codex", by.get("cx"))

    home = TMP / "home"
    (home / ".claude").mkdir(parents=True)
    henv = {**CLI_ENV, "HOME": str(home)}
    code, out, err = cli("install", env=henv)
    link = home / ".local/bin/excalidesk"
    step("命令行 install：PATH 链接 + skill", code == 0 and link.is_symlink() and Path(os.readlink(link)) == EXE.resolve()
         and (home / ".agents/skills/excalidesk/SKILL.md").exists() and (home / ".claude/skills/excalidesk").is_symlink(), out or err)
    r = subprocess.run([str(link)], capture_output=True, text=True, env=henv, timeout=20)
    step("通过链接不带参数运行：打印帮助，不起窗口", r.returncode == 0 and "excalidesk <tool>" in r.stdout, r.stdout[:80])
    code, out, err = cli("uninstall", env=henv)
    step("命令行 uninstall 收干净", code == 0 and not link.is_symlink() and not (home / ".agents/skills/excalidesk").exists() and not (home / ".claude/skills/excalidesk").is_symlink(), out or err)
finally:
    app.terminate()
    try:
        app.wait(5)
    except subprocess.TimeoutExpired:
        app.kill()
    shutil.rmtree(TMP, ignore_errors=True)
    SOCK.unlink(missing_ok=True)

print(f"\n{sum(results)} / {len(results)} passed")
sys.exit(0 if all(results) else 1)
