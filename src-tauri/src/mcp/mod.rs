//! MCP：让 Claude Code、Codex 这些 Agent 在 Excalidesk 里画图、读用户的批注和改动。
//!
//! 两个进程：
//! - `excalidesk --mcp`（bridge.rs）：Agent 拉起的 stdio MCP server。握手和工具列表自己答，
//!   第一次真正调用工具时才连 App（没开就拉起来），所以每开一个 Claude Code 会话不会顺带打开 App。
//! - App 里的 host.rs：监听 Unix socket，一条连接 = 一个 Agent。工具逻辑、文档状态、批注、基线都在这里；
//!   需要 Excalidraw 本身的事（把简化元素转成真实元素、Mermaid、渲染 PNG、放进画布）交给前端。
//! - `excalidesk <tool> …`（cli.rs）：给 skill 用的命令行，一次调用一条短连接；握手带 `session`，
//!   同一个 Agent 会话的多次调用在 host 里算同一个 Agent。
//!
//! socket 上是一行一个 JSON 的消息（Up / Down）。

pub mod bridge;
pub mod cli;
pub mod host;
pub mod scene;

use std::path::PathBuf;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const IDENTIFIER: &str = "dev.jim.excalidesk";

/// 和 Tauri 的 app_config_dir 一致：~/Library/Application Support/<identifier>/mcp.sock。
/// 自测用 EXCALIDESK_MCP_SOCKET 换一个，免得和正在用的 App 抢。
pub fn socket_path() -> PathBuf {
    if let Some(p) = std::env::var_os("EXCALIDESK_MCP_SOCKET") {
        return PathBuf::from(p);
    }
    let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(std::env::temp_dir);
    home.join("Library/Application Support").join(IDENTIFIER).join("mcp.sock")
}

/// bridge → App
#[derive(Serialize, Deserialize, Debug)]
#[serde(tag = "t", rename_all = "lowercase")]
pub enum Up {
    /// `session`：命令行带上 Agent 自己的会话 id，同一个 session 的多条连接算同一个 Agent（MCP 不带）
    Hello {
        client: Value,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        session: Option<String>,
    },
    Call { id: u64, tool: String, args: Value },
    Cancel { id: u64 },
}

/// App → bridge
#[derive(Serialize, Deserialize, Debug)]
#[serde(tag = "t", rename_all = "lowercase")]
pub enum Down {
    Result {
        id: u64,
        /// MCP content blocks：{"type":"text",...} / {"type":"image",...}
        content: Vec<Value>,
        #[serde(default)]
        error: bool,
    },
    /// Claude Code channels：推一条消息进 Agent 的会话（用户点「发回」且 Agent 没在等时）
    Push { content: String, meta: Value },
}

// ── 工具参数 ────────────────────────────────────────────

#[derive(Deserialize, JsonSchema, Default)]
pub struct ListArgs {
    /// Only drawings whose path contains this text (case-insensitive).
    pub query: Option<String>,
}

#[derive(Deserialize, JsonSchema)]
pub struct OpenArgs {
    /// An existing drawing: absolute path, or relative to a workspace folder. The .excalidraw extension is optional.
    pub path: Option<String>,
    /// Create a new drawing with this name (no extension) instead of opening one. An existing name gets a number appended.
    pub create: Option<String>,
    /// Folder for `create`: absolute, or relative to the first workspace folder. Defaults to the first workspace folder.
    pub dir: Option<String>,
    /// Bring the tab to the front. Default false: it opens in the background so the user isn't interrupted.
    pub focus: Option<bool>,
}

#[derive(Deserialize, JsonSchema)]
pub struct ReadArgs {
    /// The drawing: absolute path, or relative to a workspace folder.
    pub path: String,
    /// Only this frame (id or name).
    pub frame: Option<String>,
}

#[derive(Deserialize, JsonSchema, Serialize)]
pub struct RenderArgs {
    pub path: String,
    /// Only this frame (id or name).
    pub frame: Option<String>,
    /// Only these elements.
    pub ids: Option<Vec<String>>,
    /// Longest side of the PNG in pixels. Default 1600, at most 3000.
    #[serde(rename = "maxSize")]
    pub max_size: Option<u32>,
    /// Include the user's comment notes. Default true.
    pub comments: Option<bool>,
}

#[derive(Deserialize, JsonSchema, Serialize, Clone, Copy)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

#[derive(Deserialize, JsonSchema, Serialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum Style {
    /// Hand-drawn look (Excalidraw default).
    Sketch,
    /// Straight lines and a plain font; suits UI wireframes.
    Clean,
}

#[derive(Deserialize, JsonSchema, Serialize)]
pub struct DrawArgs {
    pub path: String,
    /// Elements in Excalidraw skeleton format (see the tool description). Coordinates are relative to the origin.
    pub elements: Vec<Value>,
    /// Put the elements in a frame with this name. A new frame is placed to the right of the existing content and wraps the elements with a 48 px margin. An existing frame (name or id) grows to fit; without `at`, the elements go below what's already inside it.
    pub frame: Option<String>,
    /// Origin in scene coordinates (read_drawing gives frames' x, y). Default: to the right of the existing content, or below the contents of an existing `frame`. Not with `slide`.
    pub at: Option<Point>,
    pub style: Option<Style>,
    /// Draw on a presentation slide. Every frame is a slide, played left to right, row by row; the user presents with ⌥⌘P and exports a PDF. `frame` names an existing slide, or a new 1920×1080 slide with that name (default "Slide n") is added after the last one. Coordinates are relative to the slide's top-left: keep a ~100 px margin, body text fontSize 32+ and titles 64+, style "clean", one draw call per slide. Slides never grow: fix anything listed in `overflow`, then render_drawing each slide by its frame name. `elements` may be empty (just add the slide or set its notes).
    pub slide: Option<bool>,
    /// Speaker notes for this slide (needs `slide`), kept in a frame under the slide and not shown to the audience. Creates it, or replaces its text. read_drawing lists the slides in order with their notes.
    pub notes: Option<String>,
}

#[derive(Deserialize, JsonSchema, Serialize)]
pub struct MermaidArgs {
    pub path: String,
    /// Mermaid source: flowchart, sequenceDiagram, classDiagram, erDiagram, stateDiagram, gantt, timeline, quadrantChart. Other types are inserted as an image.
    pub mermaid: String,
    /// Put the diagram in a frame with this name (new, or an existing one to add to).
    pub frame: Option<String>,
    pub at: Option<Point>,
    pub style: Option<Style>,
    /// Put the diagram on a presentation slide (see `draw`): centered, below what's already on it. The slide doesn't grow; check `overflow`.
    pub slide: Option<bool>,
}

#[derive(Deserialize, JsonSchema, Serialize)]
pub struct UpdateArgs {
    pub path: String,
    /// [{"id": "...", ...fields to change}]. Fields: x, y, width, height (scene coordinates), text (a text element's text, or a shape's/arrow's label), strokeColor, backgroundColor, fillStyle, strokeStyle, strokeWidth, roughness, opacity, fontSize, link, name (frames), locked, startArrowhead / endArrowhead (arrows and lines: "arrow", "triangle", "dot", "bar", null…), order ("back" sends it behind everything else in its frame, "front" brings it on top). Moving a shape moves its label, and its label takes the shape's strokeColor and opacity; moving a frame moves what's inside. Frames have no fill: for a background, draw a rectangle inside and give it order "back". Fields that had no effect come back in `ignored` with the reason.
    pub updates: Vec<Value>,
}

#[derive(Deserialize, JsonSchema, Serialize)]
pub struct DeleteArgs {
    pub path: String,
    /// Element ids. Deleting a shape deletes its label; deleting a frame deletes what's inside.
    pub ids: Vec<String>,
}

#[derive(Deserialize, JsonSchema)]
pub struct FeedbackArgs {
    pub path: String,
    /// Also return a PNG of the drawing. Default false.
    pub render: Option<bool>,
}

#[derive(Deserialize, JsonSchema)]
pub struct WaitArgs {
    /// The drawing to wait on. Omit to wait on any drawing you've worked on in this session.
    pub path: Option<String>,
    /// Give up after this many seconds and return "no feedback yet". Default 1500, at most 3600.
    pub timeout_seconds: Option<u64>,
    /// Also return a PNG of the drawing. Default true.
    pub render: Option<bool>,
}

#[derive(Deserialize, JsonSchema, Serialize)]
pub struct ResolveItem {
    pub id: String,
    /// Short note shown on the comment, e.g. what you changed.
    pub reply: Option<String>,
}

#[derive(Deserialize, JsonSchema, Serialize)]
pub struct ResolveArgs {
    pub path: String,
    pub comments: Vec<ResolveItem>,
}

/// MCP 的服务器说明，也是 `excalidesk help` 的前半段。每个接了 MCP 的会话都背着它，只留必须一开始就知道的；
/// 某个工具 / 参数的细节写进它自己的说明（用到才加载）。
pub const INSTRUCTIONS: &str = "Excalidesk is the user's Excalidraw desktop app (macOS): sketch ideas, flows, architectures and UI prototypes that the user sees live, edits and annotates.

Loop: open_drawing (create or open) → draw / draw_mermaid, one idea or option per frame → render_drawing to check it → tell the user it's ready, then wait_for_feedback (or get_feedback once they say they've annotated) → act on their comments and edits → resolve_comments with a short reply → repeat.

The user's comments are notes pinned to elements: never delete or rewrite them, resolve them. Paths are absolute or relative to a workspace folder (list_drawings).

Prefer draw_mermaid for flowcharts, sequence, class, ER and state diagrams; draw with style \"clean\" for UI wireframes and slides (slide: true), \"sketch\" for loose ideas. Keep text short; leave space between frames.";

pub struct ToolDef {
    pub name: &'static str,
    pub description: &'static str,
    pub schema: fn() -> Value,
    pub read_only: bool,
}

fn schema<T: JsonSchema>() -> Value {
    let mut v = serde_json::to_value(schemars::schema_for!(T)).unwrap_or_default();
    slim(&mut v);
    v
}

/// schemars 的输出去掉模型用不上的部分：`$schema`、`title`、`format`，以及 `Option<T>` 写成的「T 或 null」
/// （缺省就是没给，serde 照样接受 null）。`properties` / `$defs` 的键是字段名，不当成关键字删。
fn slim(v: &mut Value) {
    let Value::Object(m) = v else { return };
    for k in ["$schema", "title", "format"] {
        m.remove(k);
    }
    if let Some(Value::Array(alts)) = m.get("anyOf") {
        let rest: Vec<&Value> = alts.iter().filter(|a| a.get("type").and_then(Value::as_str) != Some("null")).collect();
        if rest.len() == 1 && alts.len() == 2 {
            if let Value::Object(inner) = rest[0].clone() {
                m.remove("anyOf");
                for (k, x) in inner {
                    m.entry(k).or_insert(x);
                }
            }
        }
    }
    if let Some(Value::Array(ts)) = m.get("type") {
        let rest: Vec<Value> = ts.iter().filter(|t| t.as_str() != Some("null")).cloned().collect();
        if rest.len() < ts.len() {
            m.insert("type".into(), if rest.len() == 1 { rest[0].clone() } else { Value::Array(rest) });
        }
    }
    for (k, x) in m.iter_mut() {
        match (k.as_str(), x) {
            ("properties" | "$defs", Value::Object(fields)) => fields.values_mut().for_each(slim),
            (_, Value::Array(items)) => items.iter_mut().for_each(slim),
            (_, x) => slim(x),
        }
    }
}

const DRAW_DESC: &str = r##"Add elements to a drawing. It opens in a background tab if needed; the user sees the result live and can undo it.

Elements use Excalidraw's skeleton format. Coordinates are relative to the origin (see `at` / `frame`):
- Shapes: {"type":"rectangle"|"ellipse"|"diamond", "id":"login_btn", "x":0, "y":0, "width":160, "height":48, "label":{"text":"Sign in","fontSize":16}, "backgroundColor":"#a5d8ff", "strokeColor":"#1971c2", "fillStyle":"solid", "strokeStyle":"solid"|"dashed"|"dotted", "roundness":{"type":3}}
- Text: {"type":"text", "x":0, "y":0, "text":"Title", "fontSize":28, "textAlign":"left"}
- Arrows and lines: {"type":"arrow"|"line", "x":0, "y":0, "points":[[0,0],[200,0]], "start":{"id":"a"}, "end":{"id":"b"}, "label":{"text":"yes"}, "endArrowhead":"arrow"|null}. With both start and end ids you can leave out x, y and points; the arrow is drawn between the two shapes and stays attached.
- Layering: later elements are drawn on top. Add "order":"back" to an element to put it behind everything else in its frame (backgrounds, panels, swimlanes). Frames themselves have no fill.
- Give elements short readable ids so you can update them later. Ids must not belong to a live element in this drawing (ids of deleted elements can be reused).
Colors: stroke #1e1e1e #e03131 #2f9e44 #1971c2 #f08c00 #9c36b5; fill #ffc9c9 #b2f2bb #a5d8ff #ffec99 #eebefa #e9ecef.
Returns `created` (the new elements, a new frame included) and `ids` (everything written, labels' generated ids too), plus `frame` and `bounds`. Call render_drawing to check the result."##;

pub fn tools() -> Vec<ToolDef> {
    vec![
        ToolDef {
            name: "list_drawings",
            description: "List the .excalidraw drawings in the user's Excalidesk workspace folders (newest first) and the tabs open in the app.",
            schema: schema::<ListArgs>,
            read_only: true,
        },
        ToolDef {
            name: "open_drawing",
            description: "Open a drawing in Excalidesk, or create a new one with `create`. Opens in a background tab unless focus is true. Returns its absolute path, element count and frames.",
            schema: schema::<OpenArgs>,
            read_only: false,
        },
        ToolDef {
            name: "read_drawing",
            description: "Read a drawing as compact JSON: frames, elements {id,type,x,y,w,h,text,name,stroke,bg,style,frame,start,end,link,by} (a shape's label is its text; `by` is the agent that last wrote it) and the user's comments {id,text,targets,status,reply}. Includes unsaved edits. Also marks the drawing as seen, so get_feedback reports only what changes after this.",
            schema: schema::<ReadArgs>,
            read_only: true,
        },
        ToolDef {
            name: "render_drawing",
            description: "Render a drawing (or one frame, or some elements) to a PNG so you can see it, the user's comment notes included. One frame is cropped to the frame, so notes pinned outside it don't show; render the whole drawing to see them.",
            schema: schema::<RenderArgs>,
            read_only: true,
        },
        ToolDef { name: "draw", description: DRAW_DESC, schema: schema::<DrawArgs>, read_only: false },
        ToolDef {
            name: "draw_mermaid",
            description: "Draw a Mermaid diagram as editable Excalidraw elements (flowchart, sequence, class, ER, state, gantt, timeline, quadrant; other types become an image). Placed like `draw`. Returns the ids created.",
            schema: schema::<MermaidArgs>,
            read_only: false,
        },
        ToolDef {
            name: "update_elements",
            description: "Change existing elements: position, size, text or label, colors and style, arrowheads, layer order (front / back), link, frame name. The user can undo it. Returns `ignored` for any field that had no effect, with the reason.",
            schema: schema::<UpdateArgs>,
            read_only: false,
        },
        ToolDef {
            name: "delete_elements",
            description: "Delete elements (a shape's label and a frame's contents go with it). The user's comment notes can't be deleted; resolve them instead.",
            schema: schema::<DeleteArgs>,
            read_only: false,
        },
        ToolDef {
            name: "get_feedback",
            description: "What the user did since you last looked at this drawing: open comments (notes pinned to elements; `new` if you haven't seen them, `edited` if the user changed the text since you last looked, which also reopens a comment you resolved), and the elements they added, modified or removed. `sent` tells whether they pressed \"Send to agent\". Marks everything as seen.",
            schema: schema::<FeedbackArgs>,
            read_only: true,
        },
        ToolDef {
            name: "wait_for_feedback",
            description: "Wait until the user presses \"Send to agent\" in Excalidesk (for this drawing, or for any drawing you've worked on when path is left out), then return what get_feedback returns plus a PNG. Use it after presenting a proposal the user wants to review. Returns \"No feedback yet\" after timeout_seconds; call it again to keep waiting.",
            schema: schema::<WaitArgs>,
            read_only: true,
        },
        ToolDef {
            name: "resolve_comments",
            description: "Mark the user's comments as handled once you've acted on them. The note turns grey and shows your reply.",
            schema: schema::<ResolveArgs>,
            read_only: false,
        },
    ]
}

#[cfg(test)]
mod tests {
    #[test]
    fn tool_schemas_are_objects() {
        for t in super::tools() {
            let s = (t.schema)();
            assert_eq!(s["type"], "object", "{}", t.name);
        }
    }

    #[test]
    fn schemas_are_slim() {
        for t in super::tools() {
            let s = (t.schema)().to_string();
            for junk in ["\"$schema\"", "\"format\"", "\"null\"", "\"title\""] {
                assert!(!s.contains(junk), "{} still has {junk}: {s}", t.name);
            }
        }
        let draw = super::tools().into_iter().find(|t| t.name == "draw").unwrap();
        let s = (draw.schema)();
        assert_eq!(s["required"], serde_json::json!(["path", "elements"]));
        assert_eq!(s["properties"]["at"]["$ref"], "#/$defs/Point");
        assert_eq!(s["properties"]["frame"]["type"], "string");
        assert_eq!(s["$defs"]["Point"]["properties"]["x"]["type"], "number");
    }

    #[test]
    fn wire_roundtrip() {
        let up: super::Up = serde_json::from_str(r#"{"t":"call","id":3,"tool":"draw","args":{}}"#).unwrap();
        assert!(matches!(up, super::Up::Call { id: 3, .. }));
        // 老的 bridge 不带 session；新的命令行带
        let up: super::Up = serde_json::from_str(r#"{"t":"hello","client":{"name":"codex"}}"#).unwrap();
        assert!(matches!(up, super::Up::Hello { session: None, .. }));
        let s = serde_json::to_string(&super::Up::Hello { client: serde_json::json!({}), session: Some("t1".into()) }).unwrap();
        assert!(s.contains(r#""session":"t1""#));
        let s = serde_json::to_string(&super::Down::Push { content: "x".into(), meta: serde_json::json!({}) }).unwrap();
        assert!(s.contains(r#""t":"push""#));
    }
}
