//! `excalidesk <tool> …`：给 skill 用的命令行，Agent 不用配 MCP、会话里也不用背着工具定义。
//!
//! 一次调用 = 一条到 App 的短连接：握手（Agent 名 + 会话 id）→ 调一个工具 → 打印结果 → 退出。
//! 会话 id 取自 Agent 的环境变量，host 把同一个会话的多次调用算成同一个 Agent（基线、「发回」、碰过的图都接得上）。
//! 说明只有一份：流程是 MCP 的 INSTRUCTIONS，工具说明和参数是 tools()，这里只负责打印。

use std::{
    io::Read,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use serde_json::{json, Map, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

use super::{bridge::connect_or_launch, tools, Down, Up, INSTRUCTIONS};

/// 编进二进制的 skill：install 写到 ~/.agents/skills/excalidesk/，App 启动时发现装的是旧版就更新
pub const SKILL: &str = include_str!("../../../skills/excalidesk/SKILL.md");
/// 认「这是 Excalidesk 写的」：uninstall 和启动时更新只碰带这个标记的 SKILL.md
const SKILL_MARK: &str = "generator: excalidesk";

const USAGE: &str = r#"Command line
  excalidesk <tool> [args…]   call a tool. args are merged in order: key=value, a JSON object, @file.json, or - (JSON on stdin).
                              In key=value, string arguments are taken as is and the rest are read as JSON (ids='["a","b"]', render=false).
  excalidesk tools [<tool>]   list the tools, or show one tool's description and arguments
  excalidesk help             this text
  excalidesk install          put excalidesk on PATH (~/.local/bin) and install the agent skill; `uninstall` removes them

Text results go to stdout. Images are saved as PNG files and printed as "image: <path>"; open the file to look at it.
A tool error goes to stderr with exit code 1; a usage error exits with 2.
wait_for_feedback returns when the user presses "Send to agent" (timeout_seconds, default 1500): run it in the background, or give it a timeout below your shell's time limit and call it again on "No feedback yet".
Calls from one agent session count as one agent, so get_feedback reports what changed since you last looked. The session comes from CODEX_THREAD_ID or CLAUDE_CODE_SESSION_ID; other agents pass --as <name> --session <id> (or set EXCALIDESK_AGENT / EXCALIDESK_SESSION).
"#;

/// 命令行入口：是命令行用法就执行并返回退出码；是 App 自己的启动参数（--selftest、-psn_… 等）返回 None
pub fn dispatch(args: &[String]) -> Option<i32> {
    let Some(first) = args.first() else {
        // 从 ~/.local/bin/excalidesk 不带参数运行：打印帮助，不在终端里再起一个窗口
        return via_link().then(|| {
            print!("{}", help());
            0
        });
    };
    Some(match first.as_str() {
        "help" | "--help" | "-h" => {
            print!("{}", help());
            0
        }
        "--version" | "version" => {
            println!("excalidesk {}", env!("CARGO_PKG_VERSION"));
            0
        }
        "tools" => tools_cmd(args.get(1).map(String::as_str)),
        "install" => report(home().and_then(|h| install_in(&h, &own_exe()?))),
        "uninstall" => report(home().and_then(|h| uninstall_in(&h))),
        a if a.starts_with('-') => return None,
        tool if tools().iter().any(|t| t.name == tool) => call(tool, &args[1..]),
        a if a.ends_with(".excalidraw") || Path::new(a).is_absolute() => return None,
        other => {
            eprintln!("excalidesk: unknown command `{other}`. `excalidesk tools` lists the tools, `excalidesk help` shows the usage.");
            2
        }
    })
}

fn help() -> String {
    format!("{INSTRUCTIONS}\n\n{USAGE}")
}

/// 通过软链接（不是 .app 里的路径）调起
fn via_link() -> bool {
    let argv0 = std::env::args().next().unwrap_or_default();
    let real = own_exe().map(|p| p.display().to_string()).unwrap_or_default();
    real.contains(".app/Contents/MacOS/") && !argv0.contains(".app/Contents/MacOS/")
}

fn own_exe() -> Result<PathBuf, String> {
    std::env::current_exe().and_then(std::fs::canonicalize).map_err(|e| e.to_string())
}

fn home() -> Result<PathBuf, String> {
    std::env::var_os("HOME").map(PathBuf::from).ok_or_else(|| "HOME isn't set".to_string())
}

fn report(r: Result<Vec<String>, String>) -> i32 {
    match r {
        Ok(lines) => {
            lines.iter().for_each(|l| println!("{l}"));
            0
        }
        Err(e) => {
            eprintln!("excalidesk: {e}");
            1
        }
    }
}

// ── 调工具 ──────────────────────────────────────────────

#[derive(Default, Debug)]
struct Opts {
    name: Option<String>,
    session: Option<String>,
}

fn call(tool: &str, rest: &[String]) -> i32 {
    let mut stdin = || -> Result<String, String> {
        let mut s = String::new();
        std::io::stdin().read_to_string(&mut s).map_err(|e| format!("stdin: {e}"))?;
        Ok(s)
    };
    let (args, opts) = match parse_args(tool, rest, &mut stdin) {
        Ok(x) => x,
        Err(e) => {
            eprintln!("excalidesk: {e}");
            return 2;
        }
    };
    let (name, session) = identity(&opts, &|k| std::env::var(k).ok());
    let client = json!({ "name": name, "version": env!("CARGO_PKG_VERSION") });
    let rt = match tokio::runtime::Builder::new_current_thread().enable_all().build() {
        Ok(rt) => rt,
        Err(e) => {
            eprintln!("excalidesk: {e}");
            return 1;
        }
    };
    match rt.block_on(run_call(client, session, tool, Value::Object(args.clone()))) {
        Ok((content, error)) => print_result(tool, &args, &content, error),
        Err(e) => {
            eprintln!("excalidesk: {e}");
            1
        }
    }
}

/// 参数按顺序合并：`{...}`、`@file`、`-`（stdin，只有显式写了才读，免得 Agent 的 shell 没关 stdin 时卡住）、`key=value`。
/// key=value 的值：工具 schema 里这个字段是字符串就原样当字符串（`frame=2024` 不变成数字），否则先按 JSON 解析
fn parse_args(tool: &str, items: &[String], stdin: &mut dyn FnMut() -> Result<String, String>) -> Result<(Map<String, Value>, Opts), String> {
    let props = tools().into_iter().find(|t| t.name == tool).map(|t| (t.schema)()["properties"].clone()).unwrap_or_default();
    let mut out = Map::new();
    let mut opts = Opts::default();
    let mut it = items.iter();
    while let Some(a) = it.next() {
        let s = a.as_str();
        if let Some(v) = s.strip_prefix("--as=") {
            opts.name = Some(v.into());
        } else if let Some(v) = s.strip_prefix("--session=") {
            opts.session = Some(v.into());
        } else if s == "--as" {
            opts.name = Some(it.next().ok_or("--as needs a name")?.clone());
        } else if s == "--session" {
            opts.session = Some(it.next().ok_or("--session needs an id")?.clone());
        } else if s == "-" {
            merge(&mut out, &stdin()?, "stdin")?;
        } else if let Some(f) = s.strip_prefix('@') {
            let text = std::fs::read_to_string(f).map_err(|e| format!("{f}: {e}"))?;
            merge(&mut out, &text, f)?;
        } else if s.trim_start().starts_with('{') {
            merge(&mut out, s, "argument")?;
        } else {
            match s.split_once('=') {
                Some((k, v)) if !k.is_empty() && !k.starts_with('-') => {
                    let is_string = props[k]["type"].as_str() == Some("string");
                    let val = if is_string { Value::String(v.into()) } else { serde_json::from_str(v).unwrap_or_else(|_| Value::String(v.into())) };
                    out.insert(k.into(), val);
                }
                _ => return Err(format!("unexpected argument `{s}`: use key=value, a JSON object, @file.json or - (stdin)")),
            }
        }
    }
    Ok((out, opts))
}

fn merge(out: &mut Map<String, Value>, text: &str, from: &str) -> Result<(), String> {
    match serde_json::from_str::<Value>(text) {
        Ok(Value::Object(m)) => {
            out.extend(m);
            Ok(())
        }
        Ok(_) => Err(format!("{from}: expected a JSON object")),
        Err(e) => Err(format!("{from}: invalid JSON: {e}")),
    }
}

/// Agent 名和会话 id。Codex 放在 Claude Code 前面：在 Claude Code 里跑的 Codex 两种变量都有，里层的是 Codex。
/// 认不出来的 Agent 没有会话 id 时按名字算一个会话（至少基线接得上）
fn identity(opts: &Opts, env: &dyn Fn(&str) -> Option<String>) -> (String, Option<String>) {
    let get = |k: &str| env(k).filter(|v| !v.trim().is_empty());
    let codex = get("CODEX_THREAD_ID");
    let claude = get("CLAUDE_CODE_SESSION_ID");
    let name = opts.name.clone().or_else(|| get("EXCALIDESK_AGENT")).unwrap_or_else(|| {
        if codex.is_some() {
            "codex".into()
        } else if claude.is_some() || get("CLAUDECODE").is_some() {
            "claude-code".into()
        } else {
            "Agent".into()
        }
    });
    let session = opts.session.clone().or_else(|| get("EXCALIDESK_SESSION")).or(codex).or(claude).unwrap_or_else(|| format!("name:{name}"));
    (name, Some(session))
}

async fn run_call(client: Value, session: Option<String>, tool: &str, args: Value) -> Result<(Vec<Value>, bool), String> {
    let stream = connect_or_launch().await?;
    // 写的一半要一直留着：关掉 host 就当连接断了，正在跑的调用会被取消
    let (read, mut write) = stream.into_split();
    for m in [Up::Hello { client, session }, Up::Call { id: 1, tool: tool.into(), args }] {
        let mut line = serde_json::to_vec(&m).map_err(|e| e.to_string())?;
        line.push(b'\n');
        write.write_all(&line).await.map_err(|e| e.to_string())?;
    }
    write.flush().await.map_err(|e| e.to_string())?;
    let mut lines = BufReader::new(read).lines();
    while let Some(line) = lines.next_line().await.map_err(|e| e.to_string())? {
        if let Ok(Down::Result { id: 1, content, error }) = serde_json::from_str::<Down>(&line) {
            return Ok((content, error));
        }
    }
    Err("Excalidesk closed the connection before answering (did the app quit?). Try again.".into())
}

fn print_result(tool: &str, args: &Map<String, Value>, content: &[Value], error: bool) -> i32 {
    let stem = args.get("path").and_then(Value::as_str).and_then(|p| Path::new(p).file_stem()).map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| tool.into());
    let mut out = String::new();
    let mut n = 0;
    for c in content {
        match c["type"].as_str() {
            Some("text") => {
                out.push_str(c["text"].as_str().unwrap_or_default());
                out.push('\n');
            }
            Some("image") => {
                match save_png(&stem, n, c) {
                    Ok(p) => out.push_str(&format!("image: {}\n", p.display())),
                    Err(e) => out.push_str(&format!("image: (couldn't save it: {e})\n")),
                }
                n += 1;
            }
            _ => {}
        }
    }
    if error {
        eprint!("{out}");
        1
    } else {
        print!("{out}");
        0
    }
}

fn save_png(stem: &str, n: usize, block: &Value) -> Result<PathBuf, String> {
    use base64::Engine;
    let data = block["data"].as_str().ok_or("no image data")?;
    let bytes = base64::engine::general_purpose::STANDARD.decode(data).map_err(|e| e.to_string())?;
    let dir = std::env::temp_dir().join("excalidesk");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let ms = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    // 文件名里不要空格和斜杠：Agent 拿到路径直接用，不用操心引号
    let safe: String = stem.chars().map(|c| if c.is_whitespace() || c == '/' || c.is_control() { '-' } else { c }).collect();
    let f = dir.join(if n == 0 { format!("{safe}-{ms}.png") } else { format!("{safe}-{ms}-{n}.png") });
    std::fs::write(&f, bytes).map_err(|e| e.to_string())?;
    Ok(f)
}

// ── tools ──────────────────────────────────────────────

fn tools_cmd(name: Option<&str>) -> i32 {
    let all = tools();
    let Some(name) = name else {
        let w = all.iter().map(|t| t.name.len()).max().unwrap_or(0);
        for t in &all {
            println!("{:w$}  {}", t.name, summary(t.description));
        }
        println!("\n`excalidesk tools <tool>` shows a tool's description and arguments.");
        return 0;
    };
    match all.iter().find(|t| t.name == name) {
        Some(t) => {
            println!("{}\n\nArguments:\n{}", t.description, arguments(&(t.schema)()));
            0
        }
        None => {
            eprintln!("excalidesk: no tool named `{name}`. `excalidesk tools` lists them.");
            2
        }
    }
}

/// 说明的第一句，太长就截断
fn summary(desc: &str) -> String {
    let first = desc.split(['\n']).next().unwrap_or_default();
    let first = first.find(". ").map(|i| &first[..=i]).unwrap_or(first);
    if first.chars().count() > 110 {
        format!("{}…", first.chars().take(109).collect::<String>())
    } else {
        first.to_string()
    }
}

/// 参数一行一个：`name: type (required) — 说明`，比原样打 JSON schema 短，也好读
fn arguments(schema: &Value) -> String {
    let defs = &schema["$defs"];
    let mut out = String::new();
    field_lines(schema, defs, "  ", &mut out);
    if out.is_empty() {
        out.push_str("  (none)\n");
    }
    out.trim_end().to_string()
}

fn field_lines(obj: &Value, defs: &Value, indent: &str, out: &mut String) {
    let Some(props) = obj["properties"].as_object() else { return };
    let required: Vec<&str> = obj["required"].as_array().map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
    // 必填的排前面
    let mut fields: Vec<(&String, &Value)> = props.iter().collect();
    fields.sort_by_key(|(k, _)| !required.contains(&k.as_str()));
    for (k, p) in fields {
        let req = if required.contains(&k.as_str()) { " (required)" } else { "" };
        let desc = p["description"].as_str().map(|d| format!(" — {d}")).unwrap_or_default();
        out.push_str(&format!("{indent}{k}: {}{req}{desc}\n", type_of(p, defs)));
        // 数组 / 对象里的字段带说明的，缩进再列一层
        let inner = resolve(if p["type"] == "array" { &p["items"] } else { p }, defs);
        if inner["properties"].as_object().is_some_and(|m| m.values().any(|x| x.get("description").is_some())) {
            field_lines(inner, defs, &format!("{indent}    "), out);
        }
    }
}

fn resolve<'a>(v: &'a Value, defs: &'a Value) -> &'a Value {
    match v["$ref"].as_str().and_then(|r| r.strip_prefix("#/$defs/")) {
        Some(name) => &defs[name],
        None => v,
    }
}

fn type_of(p: &Value, defs: &Value) -> String {
    let p = resolve(p, defs);
    if let Some(alts) = p["oneOf"].as_array().or_else(|| p["anyOf"].as_array()) {
        return alts
            .iter()
            .map(|a| match (&a["const"], a["description"].as_str()) {
                (Value::String(c), Some(d)) => format!("\"{c}\" ({})", d.trim_end_matches('.')),
                (Value::String(c), None) => format!("\"{c}\""),
                _ => type_of(a, defs),
            })
            .collect::<Vec<_>>()
            .join(" | ");
    }
    match p["type"].as_str() {
        Some("array") => match &p["items"] {
            Value::Bool(true) | Value::Null => "array".into(),
            items => format!("{}[]", type_of(items, defs)),
        },
        Some("object") if p["properties"].is_object() => {
            let req: Vec<&str> = p["required"].as_array().map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
            let fields: Vec<String> = p["properties"]
                .as_object()
                .into_iter()
                .flatten()
                .map(|(k, v)| format!("{k}{}: {}", if req.contains(&k.as_str()) { "" } else { "?" }, type_of(v, defs)))
                .collect();
            format!("{{{}}}", fields.join(", "))
        }
        Some(t) => t.into(),
        None => "any".into(),
    }
}

// ── install ────────────────────────────────────────────

fn tilde(home: &Path, p: &Path) -> String {
    match p.strip_prefix(home) {
        Ok(rest) => format!("~/{}", rest.display()),
        Err(_) => p.display().to_string(),
    }
}

/// 软链接指向的是不是某个 Excalidesk.app 里的可执行文件（装过旧位置的也算我们的）
fn is_our_exe(target: &Path) -> bool {
    target.file_name().is_some_and(|n| n == "excalidesk") && target.to_string_lossy().contains(".app/Contents/MacOS/")
}

/// ~/.local/bin/excalidesk → App 里的可执行文件；~/.agents/skills/excalidesk/SKILL.md；
/// 有 ~/.claude 时 ~/.claude/skills/excalidesk → 上面那个目录。已经有别人的文件就不动，报出来
pub fn install_in(home: &Path, exe: &Path) -> Result<Vec<String>, String> {
    let mut log = vec![];
    let bin = home.join(".local/bin");
    let link = bin.join("excalidesk");
    let place = |log: &mut Vec<String>| -> Result<(), String> {
        std::fs::create_dir_all(&bin).map_err(|e| format!("{}: {e}", bin.display()))?;
        std::os::unix::fs::symlink(exe, &link).map_err(|e| format!("{}: {e}", link.display()))?;
        log.push(format!("added  {} → {}", tilde(home, &link), exe.display()));
        Ok(())
    };
    match std::fs::symlink_metadata(&link) {
        Ok(m) if m.file_type().is_symlink() => {
            let to = std::fs::read_link(&link).unwrap_or_default();
            if to == exe {
                log.push(format!("ok     {} → {}", tilde(home, &link), exe.display()));
            } else if is_our_exe(&to) || !link.exists() {
                std::fs::remove_file(&link).map_err(|e| format!("{}: {e}", link.display()))?;
                place(&mut log)?;
            } else {
                log.push(format!("skip   {} already points to {}; left it alone", tilde(home, &link), to.display()));
            }
        }
        Ok(_) => log.push(format!("skip   {} already exists; left it alone", tilde(home, &link))),
        Err(_) => place(&mut log)?,
    }
    let on_path = std::env::var_os("PATH").is_some_and(|p| std::env::split_paths(&p).any(|d| d == bin));
    if !on_path {
        log.push(format!("note   {} isn't on your PATH: add it, or call {} directly", tilde(home, &bin), exe.display()));
    }

    let dir = home.join(".agents/skills/excalidesk");
    let f = dir.join("SKILL.md");
    match std::fs::read_to_string(&f) {
        Ok(cur) if !cur.contains(SKILL_MARK) => log.push(format!("skip   {} wasn't written by Excalidesk; left it alone", tilde(home, &f))),
        Ok(cur) if cur == SKILL => log.push(format!("ok     {}", tilde(home, &f))),
        _ => {
            std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
            std::fs::write(&f, SKILL).map_err(|e| format!("{}: {e}", f.display()))?;
            log.push(format!("wrote  {}", tilde(home, &f)));
        }
    }

    if home.join(".claude").is_dir() {
        let skills = home.join(".claude/skills");
        let l = skills.join("excalidesk");
        match std::fs::symlink_metadata(&l) {
            Ok(m) if m.file_type().is_symlink() && std::fs::read_link(&l).is_ok_and(|t| t == dir) => log.push(format!("ok     {} → {}", tilde(home, &l), tilde(home, &dir))),
            Ok(m) if m.file_type().is_symlink() && !l.exists() => {
                std::fs::remove_file(&l).map_err(|e| format!("{}: {e}", l.display()))?;
                std::os::unix::fs::symlink(&dir, &l).map_err(|e| format!("{}: {e}", l.display()))?;
                log.push(format!("added  {} → {}", tilde(home, &l), tilde(home, &dir)));
            }
            Ok(_) => log.push(format!("skip   {} already exists; left it alone", tilde(home, &l))),
            Err(_) => {
                std::fs::create_dir_all(&skills).map_err(|e| format!("{}: {e}", skills.display()))?;
                std::os::unix::fs::symlink(&dir, &l).map_err(|e| format!("{}: {e}", l.display()))?;
                log.push(format!("added  {} → {}", tilde(home, &l), tilde(home, &dir)));
            }
        }
    }
    log.push("done   Agents now find the `excalidesk` skill. If you also added the excalidesk MCP server, you can remove it to save context: `claude mcp remove excalidesk -s user`, `codex mcp remove excalidesk`.".into());
    Ok(log)
}

/// 只删 install 装的：指向 Excalidesk 的软链接、带标记的 SKILL.md
pub fn uninstall_in(home: &Path) -> Result<Vec<String>, String> {
    let mut log = vec![];
    let link = home.join(".local/bin/excalidesk");
    if std::fs::symlink_metadata(&link).is_ok_and(|m| m.file_type().is_symlink()) && std::fs::read_link(&link).is_ok_and(|t| is_our_exe(&t)) {
        std::fs::remove_file(&link).map_err(|e| format!("{}: {e}", link.display()))?;
        log.push(format!("removed {}", tilde(home, &link)));
    }
    let dir = home.join(".agents/skills/excalidesk");
    let l = home.join(".claude/skills/excalidesk");
    if std::fs::symlink_metadata(&l).is_ok_and(|m| m.file_type().is_symlink()) && std::fs::read_link(&l).is_ok_and(|t| t == dir) {
        std::fs::remove_file(&l).map_err(|e| format!("{}: {e}", l.display()))?;
        log.push(format!("removed {}", tilde(home, &l)));
    }
    let f = dir.join("SKILL.md");
    if std::fs::read_to_string(&f).is_ok_and(|s| s.contains(SKILL_MARK)) {
        std::fs::remove_file(&f).map_err(|e| format!("{}: {e}", f.display()))?;
        let _ = std::fs::remove_dir(&dir);
        log.push(format!("removed {}", tilde(home, &f)));
    }
    if log.is_empty() {
        log.push("nothing to remove".into());
    }
    Ok(log)
}

/// App 启动时：装过的 skill 是旧版就换成这一版（App 自动更新后 skill 跟着更新）
pub fn refresh_installed_skill() {
    let Ok(home) = home() else { return };
    let f = home.join(".agents/skills/excalidesk/SKILL.md");
    if let Ok(cur) = std::fs::read_to_string(&f) {
        if cur.contains(SKILL_MARK) && cur != SKILL {
            let _ = std::fs::write(&f, SKILL);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn key_values_follow_the_schema() {
        let mut no_stdin = || -> Result<String, String> { panic!("stdin must not be read") };
        let (a, _) = parse_args("wait_for_feedback", &args(&["path=2024", "timeout_seconds=60", "render=false"]), &mut no_stdin).unwrap();
        assert_eq!(a["path"], json!("2024"), "a string field stays a string");
        assert_eq!(a["timeout_seconds"], json!(60));
        assert_eq!(a["render"], json!(false));
        let (a, _) = parse_args("delete_elements", &args(&["path=a b", r#"ids=["x","y"]"#]), &mut no_stdin).unwrap();
        assert_eq!(a["ids"], json!(["x", "y"]));
        assert_eq!(a["path"], json!("a b"));
        // 值里还有 =
        let (a, _) = parse_args("draw_mermaid", &args(&["mermaid=flowchart LR\n A-->B", "path=x=y"]), &mut no_stdin).unwrap();
        assert_eq!(a["path"], json!("x=y"));
    }

    #[test]
    fn json_file_and_stdin_merge_in_order() {
        let f = std::env::temp_dir().join(format!("excalidesk-cli-args-{}.json", std::process::id()));
        std::fs::write(&f, r#"{"frame":"from file","style":"clean"}"#).unwrap();
        let mut stdin = || -> Result<String, String> { Ok(r#"{"elements":[{"type":"text","text":"hi"}],"frame":"from stdin"}"#.to_string()) };
        let at = format!("@{}", f.display());
        let (a, o) = parse_args("draw", &args(&[r#"{"path":"p"}"#, &at, "-", "style=sketch", "--as", "Cursor", "--session=s1"]), &mut stdin).unwrap();
        assert_eq!(a["path"], json!("p"));
        assert_eq!(a["frame"], json!("from stdin"));
        assert_eq!(a["style"], json!("sketch"));
        assert_eq!(a["elements"][0]["text"], json!("hi"));
        assert_eq!((o.name.as_deref(), o.session.as_deref()), (Some("Cursor"), Some("s1")));
        std::fs::remove_file(&f).unwrap();
        let mut none = || -> Result<String, String> { unreachable!() };
        assert!(parse_args("draw", &args(&["oops"]), &mut none).unwrap_err().contains("unexpected argument"));
        assert!(parse_args("draw", &args(&["{not json"]), &mut none).unwrap_err().contains("invalid JSON"));
        assert!(parse_args("draw", &args(&["--as"]), &mut none).is_err());
    }

    #[test]
    fn identity_comes_from_the_agent_session() {
        let env = |pairs: &'static [(&'static str, &'static str)]| move |k: &str| pairs.iter().find(|(n, _)| *n == k).map(|(_, v)| v.to_string());
        let o = Opts::default();
        assert_eq!(identity(&o, &env(&[("CLAUDECODE", "1"), ("CLAUDE_CODE_SESSION_ID", "c1")])), ("claude-code".into(), Some("c1".into())));
        // Claude Code 里跑的 Codex：两种变量都有，算 Codex
        assert_eq!(identity(&o, &env(&[("CLAUDECODE", "1"), ("CLAUDE_CODE_SESSION_ID", "c1"), ("CODEX_THREAD_ID", "x1")])), ("codex".into(), Some("x1".into())));
        assert_eq!(identity(&o, &env(&[("EXCALIDESK_AGENT", "Cursor"), ("EXCALIDESK_SESSION", "k")])), ("Cursor".into(), Some("k".into())));
        assert_eq!(identity(&o, &env(&[])), ("Agent".into(), Some("name:Agent".into())));
        let o = Opts { name: Some("Bot".into()), session: Some("s".into()) };
        assert_eq!(identity(&o, &env(&[("CODEX_THREAD_ID", "x1")])), ("Bot".into(), Some("s".into())));
    }

    #[test]
    fn tool_arguments_read_well() {
        let t = |n: &str| (tools().into_iter().find(|t| t.name == n).unwrap().schema)();
        let draw = arguments(&t("draw"));
        assert!(draw.contains("  path: string (required)"), "{draw}");
        assert!(draw.contains("  elements: array (required) — Elements"), "{draw}");
        assert!(draw.contains("  at: {x: number, y: number} — Origin"), "{draw}");
        assert!(draw.contains(r#"style: "sketch" (Hand-drawn look"#), "{draw}");
        let resolve = arguments(&t("resolve_comments"));
        assert!(resolve.contains("comments: {id: string, reply?: string}[] (required)"), "{resolve}");
        assert!(resolve.contains("      reply: string — Short note"), "{resolve}");
        assert_eq!(summary("Add elements. More."), "Add elements.");
        // 每个工具都能打印
        for d in tools() {
            assert!(!arguments(&(d.schema)()).is_empty(), "{}", d.name);
        }
    }

    #[test]
    fn install_and_uninstall_touch_only_their_own_files() {
        let t = std::env::temp_dir().join(format!("excalidesk-cli-home-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&t);
        let home = t.join("home");
        let exe = t.join("Excalidesk.app/Contents/MacOS/excalidesk");
        std::fs::create_dir_all(exe.parent().unwrap()).unwrap();
        std::fs::write(&exe, "").unwrap();
        std::fs::create_dir_all(home.join(".claude")).unwrap();

        install_in(&home, &exe).unwrap();
        assert_eq!(std::fs::read_link(home.join(".local/bin/excalidesk")).unwrap(), exe);
        assert_eq!(std::fs::read_to_string(home.join(".agents/skills/excalidesk/SKILL.md")).unwrap(), SKILL);
        assert_eq!(std::fs::read_link(home.join(".claude/skills/excalidesk")).unwrap(), home.join(".agents/skills/excalidesk"));
        // 再装一次不出错；旧版 skill 被换掉
        std::fs::write(home.join(".agents/skills/excalidesk/SKILL.md"), format!("old\n{SKILL_MARK}\n")).unwrap();
        let log = install_in(&home, &exe).unwrap();
        assert!(log.iter().any(|l| l.starts_with("ok     ~/.local/bin/excalidesk")), "{log:?}");
        assert_eq!(std::fs::read_to_string(home.join(".agents/skills/excalidesk/SKILL.md")).unwrap(), SKILL);

        uninstall_in(&home).unwrap();
        assert!(std::fs::symlink_metadata(home.join(".local/bin/excalidesk")).is_err());
        assert!(std::fs::symlink_metadata(home.join(".claude/skills/excalidesk")).is_err());
        assert!(!home.join(".agents/skills/excalidesk").exists());

        // 别人的文件不碰
        std::fs::write(home.join(".local/bin/excalidesk"), "mine").unwrap();
        std::fs::create_dir_all(home.join(".agents/skills/excalidesk")).unwrap();
        std::fs::write(home.join(".agents/skills/excalidesk/SKILL.md"), "someone else's").unwrap();
        let log = install_in(&home, &exe).unwrap();
        assert!(log.iter().filter(|l| l.starts_with("skip")).count() == 2, "{log:?}");
        uninstall_in(&home).unwrap();
        assert_eq!(std::fs::read_to_string(home.join(".local/bin/excalidesk")).unwrap(), "mine");
        assert_eq!(std::fs::read_to_string(home.join(".agents/skills/excalidesk/SKILL.md")).unwrap(), "someone else's");
        std::fs::remove_dir_all(&t).unwrap();
    }
}
