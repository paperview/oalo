# Oalo Desktop

**Local-first AI chat, 2D/3D Design Studio, and multi-squad coding workbench for macOS, Windows, and Linux.**

Free, open-source, and 100% offline out of the box — no account, API key, Ollama, or Homebrew required.

[Download Latest Release](https://github.com/paperview/oalo/releases/latest) · [Oalo Cloud / Base](https://oalo.ai)

---

## What's Inside

- **Built-in Local AI Runtime** — One-click `llama.cpp` runtime installer with a local GGUF model library (`~/.oalo/models/`), native full context window support (`q8_0` KV cache), RAM-fit HuggingFace quantization picker, Ollama model migrator, collapsible `<think>` reasoning traces, and live tok/s telemetry. Also auto-connects to existing `llama-server`, Ollama, LM Studio, or any OpenAI-compatible server.
- **2D UI & 3D Scene Design Studio** — Generate 4 parallel visual directions on an infinite canvas, tweak OKLCH palettes, typography, and light/dark polarity live, pin elements for targeted revisions, explore Three.js 3D scenes, and lock the winning design system directly into your repository (`DESIGN.md`, `tokens.json`, `theme.css`, `CLAUDE.md`).
- **Isolated Worktree Coding Threads** — Run Claude Code, OpenAI Codex, OpenCode, or local models inside isolated git worktrees with mid-thread provider switching, automatic per-turn git checkpoints with 1-click rewind, inline diffs, embedded terminal, and 1-click Commit / Push / PR / Merge.
- **Multi-Squad Harmony (`oalo-coord`)** — Orchestrate ensembles of specialized agent squads (`Research -> Build -> Verify` or read-only `PR Review`) with per-role **Skills** (`SKILL.md`), mechanically enforced `read_only` seats and disjoint `owned_paths`, mandatory verification gates, independent pre-merge review, and distilled repo guardrails.
- **Optional [Oalo Base](https://oalo.ai) Connection** — Connect your Oalo Base anytime to serve your local GPU to your bots over a single outbound bridge (`oalo serve`), chat with hosted models and Permissioned Knowledge Graphs, bulk-import CSV/JSON/PDF/SQL/folder data, or deploy apps live.

---

## Download

Grab the latest pre-built installer for **macOS (Apple Silicon & Intel)**, **Windows**, or **Linux** from **[GitHub Releases](https://github.com/paperview/oalo/releases/latest)**.

> **macOS note:** Preview builds are currently unsigned. If macOS Gatekeeper warns that the app can't be opened after dragging `Oalo.app` into `/Applications`, run:
> ```bash
> xattr -cr /Applications/Oalo.app
> ```

---

## Build from Source

Requires **Node.js 20+** and **Rust (`rustup`)**.

```bash
npm install
npm run tauri dev      # Run locally with hot reload
npm run tauri build    # Build native installer (.dmg / .msi / .AppImage / .deb)
```

---

## License

[MIT](LICENSE)
