// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    // Agent 拉起的 MCP server：不开窗口，只在 stdio 和正在运行的 App 之间转发
    if args.iter().any(|a| a == "--mcp") {
        excalidesk_lib::mcp::bridge::run();
    }
    // 命令行（skill 用）：`excalidesk <tool> …`、`excalidesk help` 等，跑完就退出
    if let Some(code) = excalidesk_lib::mcp::cli::dispatch(&args) {
        std::process::exit(code);
    }
    excalidesk_lib::run()
}
