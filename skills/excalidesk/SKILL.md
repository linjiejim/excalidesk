---
name: excalidesk
description: Draw and iterate on diagrams in Excalidesk, the user's Excalidraw desktop app (flowcharts, architecture and sequence diagrams, UI wireframes, slide decks). The user sees it live, edits it and pins comments; you read them and revise. Use for 画图 / 草图 / 原型 / 流程图 / 架构图, "draw / sketch / wireframe this", or any .excalidraw drawing.
metadata:
  generator: excalidesk
---

# Excalidesk

Excalidesk's drawing tools are a command line: `excalidesk` (if it isn't on PATH: `/Applications/Excalidesk.app/Contents/MacOS/excalidesk`). The app starts in the background when it isn't running.

1. Run `excalidesk help` once: the collaboration loop, the rules, and how to pass arguments.
2. Before using a tool the first time, run `excalidesk tools <tool>` for its arguments (`excalidesk tools draw` has the element format).
3. Call a tool as `excalidesk <tool> key=value …`; send larger arguments as JSON on stdin:

```bash
excalidesk open_drawing create="Login flow"
excalidesk draw - <<'JSON'
{"path": "Login flow", "frame": "Option A", "style": "clean", "elements": [ ... ]}
JSON
excalidesk render_drawing path="Login flow"   # prints "image: <file>.png"; open the file to look at it
```

Waiting for the user: `excalidesk wait_for_feedback path=…` returns when they press "Send to agent". In Claude Code, run it in the background and carry on when it finishes. Elsewhere, pass `timeout_seconds` below your shell's time limit and call it again on "No feedback yet".

If a command says a sandbox blocked the connection (Codex's default sandbox does), rerun it with escalated permissions.
