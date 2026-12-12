# Oalo Desktop

**Local-first AI chat, 2D/3D Design Studio, and multi-squad coding workbench for macOS, Windows, and Linux.**

- **Built-in Local AI Runtime (No Ollama or Homebrew Required):** One-click managed `llama-server` installer (`~/.oalo/runtime/llama/`) with `~/.oalo/models/` GGUF library, native context window (`--ctx-size 0` + `q8_0` KV cache), RAM-fit HuggingFace quantization picking, optional Ollama GGUF migrator, collapsible `<think>` reasoning, and live tok/s telemetry. Also auto-discovers existing `llama-server`, Ollama, LM Studio, and OpenAI-compatible servers.
- **Local Design Studio (2D UI & 3D Scene Builder):** Generate 4 parallel visual directions on an infinite canvas, nudge OKLCH hues, palettes, fonts, and light/dark polarity live, pin elements, fork variations on git worktree branches, and merge the winner.
- **Bring Your Own Coding CLIs (Worktree Threads):** Wrap Claude Code, OpenAI Codex, and OpenCode in isolated git worktrees with mid-thread provider switching, per-turn git checkpoints with 1-click rewind, inline diffs, embedded terminal + localhost preview, and 1-click Commit / Push & PR / Merge.
- **Multi-Squad Oalo Harmony (`oalo-coord`):** Run ensembles of specialized squads (`Plan -> Build -> Verify` or `PR Review`) with user-selected **Skills** (`*/SKILL.md`) per role, mechanically enforced `read_only` seats and `owned_paths`, mandatory `verify_cmd` evidence gates, `.oalo/harness/rules.md` distillation, and mixed local + hosted models.
- **Optional Upgrade to [Oalo Base](https://oalo.ai):** Works 100% offline with zero account required. Connect an Oalo Base anytime to serve your local GPU to your bots over one outbound connection (`Start Bridge` / `oalo serve`), chat with hosted Base models and Permissioned Knowledge Graphs, bulk-import CSV/JSON/PDF/folder data, or deploy any app live.

## Download

Pre-built installers for macOS (Apple Silicon & Intel), Windows, and Linux are published on **GitHub Releases** whenever a `v*` tag is pushed.

> **macOS unsigned preview builds:** Until Apple Developer ID notarization secrets are configured on releases, macOS Gatekeeper may show *"Oalo is damaged and can't be opened"* for browser-downloaded `.dmg` builds. After dragging `Oalo.app` to `/Applications`, clear the quarantine attribute once:
> ```bash
> xattr -cr /Applications/Oalo.app
> ```
> Or build locally from source below.

## Build from Source

Prerequisites: **Node.js 20+** and **Rust (`rustup`)**.

```bash
# Development mode (hot reload)
npm install
npm run tauri dev

# Production installer (.dmg / .msi / .AppImage / .deb)
npm run tauri build
```

## Release Automation

Pushing a version tag (e.g. `git tag v0.1.0 && git push origin v0.1.0`) triggers [`.github/workflows/release.yml`](.github/workflows/release.yml) via `tauri-apps/tauri-action` to build and attach macOS, Windows, and Linux installers to a draft GitHub Release.

To enable automatic Apple Developer ID signing and notarization on macOS releases, add these repository secrets in GitHub Settings → Secrets and variables → Actions:
- `APPLE_CERTIFICATE` (base64-encoded Developer ID Application `.p12`)
- `APPLE_CERTIFICATE_PASSWORD`
- `APPLE_SIGNING_IDENTITY` (e.g. `Developer ID Application: Your Name (TEAMID)`)
- `APPLE_ID`
- `APPLE_PASSWORD` (Apple app-specific password)
- `APPLE_TEAM_ID`

## License

MIT
