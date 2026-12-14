import type { Page } from "@playwright/test";

export interface TauriMockOptions {
  mode: "vanilla" | "base";
  runtimeInstalled?: boolean;
  ollamaCandidates?: boolean;
  chatReplyChunks?: string[];
}

/**
 * Injects a faithful Tauri v2 `window.__TAURI_INTERNALS__` bridge before app
 * bootstrap so Playwright exercises the real production React UI (including
 * `@tauri-apps/api/core` `invoke` and `@tauri-apps/api/event` `listen`) with
 * zero mock code inside `src/`.
 */
export async function installTauriMock(page: Page, options: TauriMockOptions) {
  await page.addInitScript((opts: TauriMockOptions) => {
    const isBase = opts.mode === "base";
    const callbacks = new Map<number, (payload: unknown) => void>();
    const listeners = new Map<string, Set<number>>();
    let nextCbId = 1;
    let nextEventId = 1;

    const emit = (eventName: string, payload: unknown) => {
      const ids = listeners.get(eventName);
      if (!ids) return;
      for (const cbId of Array.from(ids)) {
        const cb = callbacks.get(cbId);
        if (cb) {
          cb({ event: eventName, id: nextEventId++, payload });
        }
      }
    };

    // Stateful in-memory backend fixture
    const state = {
      invoked: [] as { cmd: string; args: Record<string, unknown> }[],
      runtimeInstalled: opts.runtimeInstalled ?? true,
      autoStart: true,
      ctxSize: 0,
      keepInTray: true,
      llamaRunning: true,
      llamaRepo: "Qwen3-14B-Q4_K_M.gguf",
      bridgeRunning: false,
      localModels: [
        {
          id: "qwen3-14b-q4",
          name: "Qwen3 14B",
          filename: "Qwen3-14B-Q4_K_M.gguf",
          path: "/tmp/oalo-models/Qwen3-14B-Q4_K_M.gguf",
          size_bytes: 9_100_000_000,
          size_gb: 8.5,
          source: "oalo_library",
          quant: "Q4_K_M",
        },
      ],
      ollamaModels:
        opts.ollamaCandidates === false
          ? []
          : [
              {
                name: "qwen3",
                tag: "8b",
                display_name: "qwen3:8b",
                blob_path: "/tmp/ollama/blobs/sha256-abc123",
                size_bytes: 5_200_000_000,
                size_gb: 4.8,
                already_in_oalo: false,
              },
            ],
      sessions: {} as Record<string, any>,
      designSessions: {} as Record<string, any>,
      projects: [
        {
          id: "proj_demo",
          name: "demo-fitness-app",
          path: "/tmp/demo-fitness-app",
          added_at: "2026-12-12T10:00:00Z",
        },
      ],
      threads: [
        {
          id: "thr_1",
          project_id: "proj_demo",
          title: "Add workout calendar",
          provider: "claude",
          model: null,
          branch: "oalo/add-workout-calendar",
          worktree_path: "/tmp/demo-fitness-app/.worktrees/cal",
          status: "idle",
          permission_mode: "supervised",
          messages: [],
          checkpoints: [],
          updated_at: "2026-12-12T10:00:00Z",
        },
      ] as any[],
      squad: {
        architect: { kind: "local", provider: "llama-server", base_url: "http://127.0.0.1:8080/v1", model: "Qwen3-14B-Q4_K_M.gguf", skills: ["oalo"] },
        executor: { kind: "cli", provider: "claude", base_url: null, model: null, skills: [] },
        reviewer: { kind: "none", provider: "none", base_url: null, model: null, skills: [] },
        pipeline_mode: "harness_pipeline",
        enforce_owned_paths: true,
        require_verify: true,
        verify_cmd: "npm test",
      },
      skills: [
        {
          slug: "oalo",
          name: "Oalo Platform",
          description: "Oalo CLI and Base workflows",
          scope: "repo",
          path: "/tmp/demo-fitness-app/.claude/skills/oalo/SKILL.md",
        },
        {
          slug: "security-audit",
          name: "Security Audit",
          description: "Audit auth and SQL boundaries",
          scope: "global",
          path: "/tmp/home/.oalo/skills/security-audit/SKILL.md",
        },
      ],
      board: {
        initialized: true,
        running: false,
        plan_state: "draft",
        design: "Split workout calendar into read-only audit, UI build, and test verification.",
        tasks: [
          {
            id: 1,
            slug: "audit-routes",
            title: "Audit existing workout routes",
            state: "done",
            model: null,
            waits_on: [],
            writes: [],
            read_only: true,
            merge_state: null,
            merge_commit: null,
            reopen_count: 0,
            feedback: null,
          },
          {
            id: 2,
            slug: "build-calendar",
            title: "Implement calendar component",
            state: "draft",
            model: null,
            waits_on: [1],
            writes: ["src/calendar/**"],
            read_only: false,
            merge_state: null,
            merge_commit: null,
            reopen_count: 0,
            feedback: null,
          },
        ],
        events: [
          { id: 1, at: Date.now(), kind: "plan_drafted", task_id: null, detail: "Drafted 2 tasks" },
        ],
        error: null,
      },
      bases: isBase
        ? [
            {
              workspace: "acme-studio",
              server_url: "https://acme-studio.oalo.ai",
              reachable: true,
              has_cli_token: true,
            },
            {
              workspace: "sandbox-lab",
              server_url: "https://sandbox-lab.oalo.ai",
              reachable: true,
              has_cli_token: true,
            },
          ]
        : [],
    };

    (window as any).__OALO_MOCK_STATE__ = state;

    const handleInvoke = async (cmd: string, args: Record<string, unknown> = {}) => {
      // Tauri v2 event plugin protocol
      if (cmd === "plugin:event|listen") {
        const eventName = String(args.event || "");
        const handlerId = Number(args.handler);
        if (!listeners.has(eventName)) listeners.set(eventName, new Set());
        listeners.get(eventName)!.add(handlerId);
        return handlerId;
      }
      if (cmd === "plugin:event|unlisten") {
        const eventName = String(args.event || "");
        const eventId = Number(args.eventId);
        listeners.get(eventName)?.delete(eventId);
        return null;
      }
      if (cmd === "plugin:dialog|open") {
        return "/tmp/demo-fitness-app";
      }
      if (cmd === "plugin:opener|open_url") {
        return null;
      }

      state.invoked.push({ cmd, args });

      switch (cmd) {
        case "get_hardware_info":
          return {
            os: "macos",
            arch: "aarch64",
            total_ram_gb: 64,
            available_ram_gb: 48,
            cpu_cores: 12,
            accelerator: "Apple Metal",
            recommended_quant: "Q4_K_M",
            max_recommended_model_gb: 40,
          };

        case "get_local_environment":
          return {
            servers: state.llamaRunning
              ? [
                  {
                    id: "llama-server",
                    name: "Oalo Runtime (llama-server)",
                    base_url: "http://127.0.0.1:8080/v1",
                    reachable: true,
                    models: [state.llamaRepo],
                  },
                ]
              : [],
            clis: [
              { id: "claude", name: "Claude Code", path: "/usr/local/bin/claude", installed: true, category: "coding" },
              { id: "codex", name: "Codex CLI", path: "/usr/local/bin/codex", installed: true, category: "coding" },
              { id: "oalo", name: "Oalo CLI", path: "/usr/local/bin/oalo", installed: isBase, category: "oalo" },
            ],
            connected_bases: state.bases,
          };

        case "get_llama_status":
          return {
            running: state.llamaRunning,
            repo: state.llamaRunning ? state.llamaRepo : null,
            quant: state.llamaRunning ? "Q4_K_M" : null,
            port: 8080,
            base_url: state.llamaRunning ? "http://127.0.0.1:8080/v1" : null,
            pid: state.llamaRunning ? 4242 : null,
            log_path: "/tmp/oalo/llama.log",
            ready: state.llamaRunning,
          };

        case "get_llama_logs":
          return "[llama-server] ready on http://127.0.0.1:8080/v1";

        case "models_start_local_file": {
          const p = String(args.path || "");
          state.llamaRunning = true;
          state.llamaRepo = p.split("/").pop() || "local.gguf";
          return handleInvoke("get_llama_status");
        }

        case "stop_llama":
          state.llamaRunning = false;
          return handleInvoke("get_llama_status");

        case "runtime_get_status":
          return {
            installed: state.runtimeInstalled,
            source: state.runtimeInstalled ? "oalo_managed" : "missing",
            binary_path: state.runtimeInstalled ? "/tmp/.oalo/runtime/llama/llama-server" : null,
            version: state.runtimeInstalled ? "b5120" : null,
            models_dir: "/tmp/.oalo/models",
            total_models_gb: 8.5,
            model_count: state.localModels.length,
            platform_supported: true,
          };

        case "runtime_install":
          emit("runtime:install_progress", {
            stage: "downloading",
            message: "Downloading llama-server...",
            downloaded_bytes: 100,
            total_bytes: 100,
            pct: 100,
          });
          state.runtimeInstalled = true;
          emit("runtime:install_progress", {
            stage: "done",
            message: "Installed",
            downloaded_bytes: 100,
            total_bytes: 100,
            pct: 100,
          });
          return handleInvoke("runtime_get_status");

        case "runtime_get_prefs":
          return {
            auto_start_last: state.autoStart,
            default_ctx_size: state.ctxSize,
            last_model: null,
          };

        case "runtime_set_auto_start":
          state.autoStart = Boolean(args.enabled);
          return handleInvoke("runtime_get_prefs");

        case "runtime_set_ctx_size":
          state.ctxSize = Number(args.ctxSize || 0);
          return handleInvoke("runtime_get_prefs");

        case "hf_search_gguf":
        case "hf_list_files":
          return [];

        case "models_list_local":
          return state.localModels;

        case "models_scan_ollama":
          return state.ollamaModels;

        case "models_import_ollama": {
          const name = String(args.displayName || "imported:latest");
          const imported = {
            id: "imp_1",
            name,
            filename: name.replace(":", "-") + ".gguf",
            path: `/tmp/.oalo/models/${name.replace(":", "-")}.gguf`,
            size_bytes: 5_200_000_000,
            size_gb: 4.8,
            source: "oalo_library",
            quant: "Q4_K_M",
          };
          state.localModels.push(imported);
          state.ollamaModels = state.ollamaModels.map((m) =>
            m.display_name === name ? { ...m, already_in_oalo: true } : m,
          );
          return imported;
        }

        case "get_keep_in_tray":
          return state.keepInTray;
        case "set_keep_in_tray":
          state.keepInTray = Boolean(args.enabled);
          return state.keepInTray;

        case "get_base_bridge_status":
          return { running: state.bridgeRunning, pid: state.bridgeRunning ? 9001 : null, log_path: "/tmp/bridge.log" };
        case "start_base_bridge":
          state.bridgeRunning = true;
          return handleInvoke("get_base_bridge_status");
        case "stop_base_bridge":
          state.bridgeRunning = false;
          return handleInvoke("get_base_bridge_status");

        case "sessions_list":
          return Object.values(state.sessions).map((s: any) => ({
            id: s.id,
            title: s.title,
            model: s.model,
            updated_at: s.updated_at,
            message_count: (s.messages || []).length,
          }));
        case "sessions_load":
          return state.sessions[String(args.id)] || null;
        case "sessions_save": {
          const s = args.session as any;
          state.sessions[s.id] = s;
          return s;
        }
        case "sessions_delete":
          delete state.sessions[String(args.id)];
          return null;

        case "stream_chat": {
          const req = args.request as any;
          (window as any).__lastStreamChatReq = req;
          const reqId = req.request_id;
          // Emit realistic <think>, fenced <oalo-action> (regression test for 'undefined'), and clean answer
          const chunks = opts.chatReplyChunks || [
            "<think>Checking local context cleanly.</think>\n\n",
            "Here is your clean local architecture:\n\n",
            "```json\n<oalo-action>{\"type\":\"open_design\",\"title\":\"Design Workout UI\",\"prompt\":\"Clean workout dashboard\"}</oalo-action>\n```\n\n",
            "- Local SQLite + clean modular components\n- Zero doubled tokens verified.",
          ];
          setTimeout(() => {
            for (const delta of chunks) {
              emit("chat:chunk", { request_id: reqId, delta_content: delta, delta_reasoning: "" });
            }
            emit("chat:done", {
              request_id: reqId,
              prompt_tokens: 120,
              completion_tokens: 48,
              tokens_per_sec: 54.2,
              elapsed_ms: 880,
            });
          }, 30);
          return null;
        }

        case "local_list_dir_cmd":
          return {
            ok: true,
            summary: `Listed 2 entries in ${String(args.path || "/tmp/demo")}`,
            output: `Directory: ${String(args.path || "/tmp/demo")}\n  [file] payload.b64 (32 bytes)\n  [file] screenshot.png (128 bytes)`,
            exit_code: 0,
            truncated: false,
            written_path: null,
            detected_kind: null,
          };

        case "local_read_file_cmd":
          return {
            ok: true,
            summary: `Read 32 bytes from ${String(args.path || "payload.b64")}`,
            output: "SGVsbG8gZnJvbSBPYWxvIERlc2t0b3Ah",
            exit_code: 0,
            truncated: false,
            written_path: null,
            detected_kind: "text/plain",
          };

        case "local_search_files_cmd":
          return {
            ok: true,
            summary: `Found 1 match(es) for "${String(args.query || "")}"`,
            output: `${String(args.dir || "/tmp/demo")}/payload.b64:1: SGVsbG8gZnJvbSBPYWxvIERlc2t0b3Ah`,
            exit_code: 0,
            truncated: false,
            written_path: null,
            detected_kind: null,
          };

        case "local_base64_transform_cmd": {
          const mode = String(args.mode || "decode");
          const raw = String(args.text || "SGVsbG8gZnJvbSBPYWxvIERlc2t0b3Ah");
          const decoded = mode === "decode" ? atob(raw.trim()) : btoa(raw);
          return {
            ok: true,
            summary: `Base64-${mode}d ${decoded.length} bytes (UTF-8 text)`,
            output: decoded,
            exit_code: 0,
            truncated: false,
            written_path: args.outputPath || null,
            detected_kind: "text/plain",
          };
        }

        case "local_run_command_cmd":
          return {
            ok: true,
            summary: `Command exited 0 in ${String(args.cwd || "/tmp/demo")}`,
            output: `ran: ${String(args.command || "")}`,
            exit_code: 0,
            truncated: false,
            written_path: null,
            detected_kind: null,
          };

        case "diagnostics_list":
          return [
            {
              id: "ev_mock_1",
              at: new Date().toISOString(),
              severity: "error",
              category: "sync_api",
              message: "HTTP 502 from /api/sync/v1/orders",
              endpoint: "POST /api/sync/v1/orders",
              status_code: 502,
              detail: null,
            },
          ];

        case "diagnostics_record":
          return {
            id: "ev_mock_rec",
            at: new Date().toISOString(),
            severity: String(args.severity || "error"),
            category: String(args.category || "ui"),
            message: String(args.message || ""),
            endpoint: args.endpoint || null,
            status_code: args.statusCode || null,
            detail: args.detail || null,
          };

        case "diagnostics_clear":
          return null;

        case "diagnostics_export_bundle":
          return {
            app_version: "0.1.4",
            os: "macos",
            arch: "aarch64",
            generated_at: new Date().toISOString(),
            connected_base: isBase ? "acme-studio.oalo.ai" : null,
            user_note: args.userNote || null,
            recent_events: [],
          };

        case "diagnostics_submit_report":
          return {
            report_id: "diag_test_001",
            created_at: new Date().toISOString(),
          };

        case "cancel_chat_stream":
          return null;

        case "get_agent_context_preamble":
          return isBase
            ? "Connected Oalo Base: acme-studio (https://acme-studio.oalo.ai)"
            : "Mode: 100% Local Offline (no Oalo Base connected)";

        case "platform_docs_sync":
          return { synced: isBase, doc_count: isBase ? 58 : 0, version: "1", server_url: isBase ? "https://acme-studio.oalo.ai" : null, error: null };

        case "platform_docs_context":
          return { matched_slugs: [], doc_count: 0, context_xml: "" };

        case "bot_connections_list":
          return [];

        case "base_list_bots":
          return isBase
            ? [
                {
                  id: "bot_canon_1",
                  name: "Fitness Coach KG",
                  status: "published",
                  search_sources: ["workouts", "knowledge_graph"],
                  server_url: String(args.serverUrl || "https://acme-studio.oalo.ai"),
                },
              ]
            : [];

        case "base_list_models":
          return isBase
            ? {
                server_url: String(args.serverUrl || "https://acme-studio.oalo.ai"),
                default_model: "google/gemini-4-argon",
                models: [
                  { id: "google/gemini-4-argon", label: "Gemini 4 Argon", short_label: "Gemini 4 Argon", tier: "fast", is_default: true },
                  { id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6", short_label: "Sonnet 4.6", tier: "balanced", is_default: false },
                ],
              }
            : { server_url: "", default_model: "", models: [] };

        case "base_sync_models_list":
          return isBase
            ? [{ table: "workouts", fields: ["title", "difficulty", "muscle_group"], owner_field: "user_id" }]
            : [];

        case "base_db_schemas_list":
          return { schemas: ["public", "app_demo"], apps: ["demo-fitness-app"] };

        case "projects_list":
          return state.projects;
        case "projects_scan_all":
          return [
            {
              project_id: "proj_demo",
              name: "demo-fitness-app",
              path: "/tmp/demo-fitness-app",
              stack: ["React", "Vite", "TypeScript"],
              remote_kind: "local-only",
              remote_url: null,
              branch: "main",
              dirty_files: 0,
              has_oalo_link: isBase,
              linked_server: isBase ? "https://acme-studio.oalo.ai" : null,
              has_design_system: false,
              design_system_name: null,
              detected_backends: [],
              default_verify_cmd: "npm test",
            },
          ];
        case "projects_scan_one":
          return (await handleInvoke("projects_scan_all"))[0];

        case "threads_list":
          return state.threads;
        case "threads_load":
          return state.threads.find((t) => t.id === args.id) || state.threads[0];
        case "threads_save":
          return args.thread;
        case "worktree_diff":
          return { branch: "oalo/add-workout-calendar", files: [], raw_diff: "" };

        case "harmony_get_board":
          return state.board;
        case "harmony_get_squad":
          return state.squad;
        case "harmony_save_squad":
          state.squad = args.config as any;
          return state.squad;
        case "harmony_list_skills":
          return state.skills;
        case "harmony_approve":
          state.board.plan_state = "approved";
          return "Approved";
        case "harmony_distill_harness":
          return {
            rules_added: ["Always run npm test before merging."],
            total_rules: 1,
            rules_path: "/tmp/demo-fitness-app/.oalo/harness/rules.md",
            claude_md_updated: true,
          };

        case "design_sessions_list":
          return Object.values(state.designSessions).map((s: any) => ({
            id: s.id,
            title: s.title,
            canvas_kind: s.canvas_kind,
            project_id: s.project_id,
            artboard_count: s.artboards.length,
            locked_artboard_id: s.locked_artboard_id,
            updated_at: s.updated_at,
          }));
        case "design_session_load":
          return state.designSessions[String(args.id)] || null;
        case "design_session_save": {
          const s = args.session as any;
          state.designSessions[s.id] = s;
          return s;
        }
        case "design_generate": {
          const req = args.request as any;
          const html =
            '<!doctype html><html><head><style>body{background:var(--bg,#0b1117);color:var(--fg,#f1f5f9);font-family:var(--font-body,sans-serif);padding:24px}h1{color:var(--accent,#3dd6d0)}</style></head><body><h1>Workout Studio</h1><button>Start Session</button></body></html>';
          setTimeout(() => {
            emit("design:chunk", { request_id: req.request_id, delta: html });
            emit("design:done", { request_id: req.request_id, full_text: html });
          }, 25);
          return null;
        }

        case "design_lock_repo":
        case "design_lock_to_repo": {
          return {
            written_files: [
              ".oalo/design/DESIGN.md",
              ".oalo/design/tokens.json",
              ".oalo/design/theme.css",
              "CLAUDE.md",
            ],
          };
        }

        default:
          return null;
      }
    };

    (window as any).__TAURI_EVENT_PLUGIN_INTERNALS__ = {
      unregisterListener: (event: string, eventId: number) => {
        listeners.get(event)?.delete(eventId);
        callbacks.delete(eventId);
      },
    };

    (window as any).__TAURI_INTERNALS__ = {
      invoke: handleInvoke,
      transformCallback: (cb: (payload: unknown) => void, once = false) => {
        const id = nextCbId++;
        callbacks.set(id, (payload) => {
          cb(payload);
          if (once) callbacks.delete(id);
        });
        return id;
      },
      unregisterCallback: (id: number) => {
        callbacks.delete(id);
      },
      convertFileSrc: (path: string) => path,
      metadata: {
        currentWindow: { label: "main" },
        currentWebview: { label: "main", windowLabel: "main" },
      },
    };
  }, options);
}
