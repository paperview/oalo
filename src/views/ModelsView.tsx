import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  Cpu,
  Download,
  FolderOpen,
  HardDrive,
  Loader2,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  Zap,
} from "lucide-react";
import {
  createListenerScope,
  deleteLocalModel,
  getLlamaLogs,
  getOaloRuntimeStatus,
  getRuntimePrefs,
  hfListFiles,
  hfSearchGguf,
  importOllamaModel,
  installOaloRuntime,
  listLocalModels,
  onRuntimeInstallProgress,
  scanOllamaModels,
  setRuntimeAutoStart,
  setRuntimeCtxSize,
  startLlamaHf,
  startLlamaLocalFile,
  stopLlama,
  type HardwareInfo,
  type HfGgufFile,
  type HfModelSummary,
  type LocalGgufModel,
  type ManagedLlamaStatus,
  type OaloRuntimeStatus,
  type OllamaModelCandidate,
  type RuntimeInstallProgress,
} from "../lib/tauri";

interface ModelsViewProps {
  hardware: HardwareInfo | null;
  llama: ManagedLlamaStatus | null;
  onLlamaChanged: () => void;
  onSwitchToChat: () => void;
}

const FEATURED_REPOS = [
  {
    id: "AtomicChat/Qwen4-35B-A3B-Uncensored-GGUF",
    blurb: "Fast MoE 35B (3B active) uncensored weights — ideal on 32GB+ unified memory.",
    tag: "Uncensored MoE",
  },
  {
    id: "bartowski/Qwen_Qwen3-14B-GGUF",
    blurb: "Strong everyday reasoning & coding model with comfortable 16GB–32GB headroom.",
    tag: "Reasoning",
  },
  {
    id: "bartowski/google_gemma-3-12b-it-GGUF",
    blurb: "Crisp, low-latency instruction & editorial writing model.",
    tag: "Fast 12B",
  },
];

export function ModelsView({
  hardware,
  llama,
  onLlamaChanged,
  onSwitchToChat,
}: ModelsViewProps) {
  const [runtime, setRuntime] = useState<OaloRuntimeStatus | null>(null);
  const [autoStartLast, setAutoStartLast] = useState(true);
  const [ctxSize, setCtxSize] = useState<number>(0);
  const [installingRuntime, setInstallingRuntime] = useState(false);
  const [installProgress, setInstallProgress] = useState<RuntimeInstallProgress | null>(null);
  const [localModels, setLocalModels] = useState<LocalGgufModel[]>([]);
  const [ollamaModels, setOllamaModels] = useState<OllamaModelCandidate[]>([]);
  const [importingName, setImportingName] = useState<string | null>(null);
  const [deletingPath, setDeletingPath] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  const [query, setQuery] = useState("Qwen GGUF");
  const [results, setResults] = useState<HfModelSummary[]>([]);
  const [searching, setSearching] = useState(false);
  const [selectedRepo, setSelectedRepo] = useState<string>(FEATURED_REPOS[0].id);
  const [files, setFiles] = useState<HfGgufFile[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [logs, setLogs] = useState("");
  const [showLogs, setShowLogs] = useState(false);

  const refreshLibrary = useCallback(async () => {
    try {
      const [rt, locals, ollamas, prefs] = await Promise.all([
        getOaloRuntimeStatus(),
        listLocalModels(),
        scanOllamaModels(),
        getRuntimePrefs(),
      ]);
      setRuntime(rt);
      setLocalModels(locals);
      setOllamaModels(ollamas);
      setAutoStartLast(prefs.auto_start_last);
      setCtxSize(prefs.default_ctx_size ?? 0);
    } catch {}
  }, []);

  const runSearch = async (q: string) => {
    setSearching(true);
    setError(null);
    try {
      const list = await hfSearchGguf(q);
      setResults(list);
    } catch (e) {
      setError(String(e));
    } finally {
      setSearching(false);
    }
  };

  const inspectRepo = async (repo: string) => {
    setSelectedRepo(repo);
    setLoadingFiles(true);
    setError(null);
    try {
      const list = await hfListFiles(repo);
      setFiles(list);
    } catch (e) {
      setFiles([]);
      setError(String(e));
    } finally {
      setLoadingFiles(false);
    }
  };

  useEffect(() => {
    refreshLibrary();
    inspectRepo(FEATURED_REPOS[0].id);
    runSearch("Qwen3 GGUF");
  }, [refreshLibrary]);

  useEffect(() => {
    const scope = createListenerScope();
    scope.add(
      onRuntimeInstallProgress((ev) => {
        setInstallProgress(ev);
        if (ev.done) {
          setInstallingRuntime(false);
          if (ev.error) {
            setError(ev.error);
          } else {
            setBanner(ev.message);
            refreshLibrary();
            onLlamaChanged();
          }
        }
      }),
    );
    return () => scope.dispose();
  }, [refreshLibrary, onLlamaChanged]);

  useEffect(() => {
    if (!showLogs && !llama?.running) return;
    let active = true;
    const tick = async () => {
      try {
        const text = await getLlamaLogs();
        if (active) setLogs(text);
      } catch {}
    };
    tick();
    const id = setInterval(tick, 2000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, [showLogs, llama?.running]);

  const handleInstallRuntime = async () => {
    if (installingRuntime) return;
    setInstallingRuntime(true);
    setError(null);
    setBanner(null);
    setInstallProgress({
      stage: "fetching",
      message: "Starting Oalo native runtime installation…",
      downloaded_bytes: 0,
      total_bytes: 0,
      percent: 0,
      done: false,
      error: null,
    });
    try {
      const st = await installOaloRuntime();
      setRuntime(st);
      setBanner(
        `Oalo Runtime installed (${st.version || "latest"}) — runs natively with zero Ollama or Homebrew.`,
      );
      await refreshLibrary();
      onLlamaChanged();
    } catch (e) {
      setError(String(e));
    } finally {
      setInstallingRuntime(false);
    }
  };

  const handleLaunchHf = async (repo: string, quant: string) => {
    setLaunching(true);
    setError(null);
    setShowLogs(true);
    try {
      await startLlamaHf(repo, quant, 8080, ctxSize);
      onLlamaChanged();
      setTimeout(refreshLibrary, 4000);
    } catch (e) {
      setError(String(e));
    } finally {
      setLaunching(false);
    }
  };

  const handleLaunchLocal = async (model: LocalGgufModel) => {
    setLaunching(true);
    setError(null);
    setShowLogs(true);
    try {
      await startLlamaLocalFile(model.path, model.name, 8080, ctxSize);
      setBanner(`Starting ${model.name} on Oalo Runtime (127.0.0.1:8080)…`);
      onLlamaChanged();
    } catch (e) {
      setError(String(e));
    } finally {
      setLaunching(false);
    }
  };

  const handleDeleteLocal = async (model: LocalGgufModel) => {
    if (deletingPath) return;
    const ok = window.confirm(
      `Delete ${model.filename} (${model.size_gb} GB) from ~/.oalo/models/?`,
    );
    if (!ok) return;
    setDeletingPath(model.path);
    setError(null);
    try {
      await deleteLocalModel(model.path);
      setBanner(`Deleted ${model.filename} (freed ${model.size_gb} GB).`);
      await refreshLibrary();
    } catch (e) {
      setError(String(e));
    } finally {
      setDeletingPath(null);
    }
  };

  const handleImportOllama = async (cand: OllamaModelCandidate, moveFile: boolean) => {
    if (importingName) return;
    setImportingName(cand.display_name);
    setError(null);
    setBanner(
      moveFile
        ? `Moving ${cand.display_name} (${cand.size_gb} GB) into ~/.oalo/models/…`
        : `Copying ${cand.display_name} (${cand.size_gb} GB) into ~/.oalo/models/…`,
    );
    try {
      const imported = await importOllamaModel(cand.display_name, cand.blob_path, moveFile);
      setBanner(
        moveFile
          ? `Moved ${cand.display_name} into Oalo (~/.oalo/models/${imported.filename}). You can now run it directly in Oalo and uninstall Ollama anytime.`
          : `Copied ${cand.display_name} into Oalo (~/.oalo/models/${imported.filename}).`,
      );
      await refreshLibrary();
    } catch (e) {
      setError(String(e));
    } finally {
      setImportingName(null);
    }
  };

  const handleStop = async () => {
    await stopLlama();
    onLlamaChanged();
  };

  const unimportedOllama = ollamaModels.filter((o) => !o.already_in_oalo);

  return (
    <div className="h-full overflow-y-auto bg-canvas oalo-horizon">
      <div className="max-w-[1040px] mx-auto px-7 py-7 space-y-6 relative z-10 oalo-fade-in">
        {/* Editorial View Header */}
        <div className="flex flex-wrap items-end justify-between gap-4 pb-5 border-b border-hairline">
          <div>
            <div className="font-mono text-[10.5px] uppercase tracking-[0.1em] text-teal-eyebrow mb-1">
              Oalo Standalone Engine · Zero Ollama Required
            </div>
            <h1 className="font-serif text-[26px] font-medium tracking-[-0.025em] text-ink leading-tight">
              Weights &amp; Native Runtime
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {hardware && (
              <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-card border border-hairline text-[11px] font-mono tabular-nums text-ink-secondary">
                <Cpu className="w-3.5 h-3.5 text-teal-bright" />
                <span className="text-ink">{hardware.accelerator}</span>
                <span className="text-ink-faint">·</span>
                <span>{hardware.total_ram_gb} GB RAM</span>
                <span className="text-ink-faint">·</span>
                <span className="text-teal-eyebrow">fit {hardware.recommended_quant}</span>
              </div>
            )}

            {llama?.running && (
              <div className="flex items-center gap-2">
                <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-mono bg-[var(--teal-soft)] border border-[var(--teal-border)] text-teal-eyebrow">
                  <span className="w-1.5 h-1.5 rounded-full bg-teal-bright animate-pulse" />
                  {llama.ready ? "Ready" : "Loading…"} · {(llama.repo || "").split("/").pop()}
                  {llama.quant ? `:${llama.quant}` : ""}
                </span>
                {llama.ready && (
                  <button
                    onClick={onSwitchToChat}
                    className="px-3.5 py-1.5 rounded-full bg-mint hover:bg-[var(--mint-btn-hover)] text-mint-ink text-xs font-semibold transition-all"
                  >
                    Open Chat
                  </button>
                )}
                <button
                  onClick={handleStop}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-[var(--status-err-bg)] border border-[var(--status-err-border)] text-err text-xs font-medium hover:opacity-90"
                >
                  <Square className="w-2.5 h-2.5 fill-current" />
                  Stop
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Oalo Native Runtime Status Card */}
        <div className="rounded-2xl border border-hairline bg-card/90 p-4 space-y-3 shadow-[inset_0_1px_0_var(--border-specular)]">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink">
                  <Sparkles className="w-3.5 h-3.5 text-teal-bright" />
                  Oalo Native Runtime (llama.cpp)
                </span>
                {runtime?.source === "oalo_managed" ? (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--status-ok-bg)] border border-[var(--status-ok-border)] text-ok font-mono text-[10px]">
                    <CheckCircle2 className="w-2.5 h-2.5" />
                    Self-contained (~/.oalo/runtime)
                  </span>
                ) : runtime?.source === "system_path" ? (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--teal-soft)] border border-[var(--teal-border)] text-teal-eyebrow font-mono text-[10px]">
                    <CheckCircle2 className="w-2.5 h-2.5" />
                    System PATH ({runtime.binary_path})
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--status-warn-bg)] border border-[var(--status-warn-border)] text-warn font-mono text-[10px]">
                    <AlertTriangle className="w-2.5 h-2.5" />
                    Not installed yet
                  </span>
                )}
                {runtime?.version && (
                  <span className="font-mono text-[10px] text-ink-muted truncate max-w-[260px]">
                    {runtime.version}
                  </span>
                )}
              </div>
              <p className="text-[11.5px] text-ink-secondary">
                {runtime?.source === "oalo_managed"
                  ? "Oalo owns its own Metal/GPU llama-server binary and stores weights in ~/.oalo/models — no Ollama or Homebrew needed."
                  : runtime?.source === "system_path"
                    ? "Currently using system llama-server on PATH. Install Oalo's self-managed runtime anytime to remove Homebrew/external dependencies."
                    : "Download the official prebuilt llama-server binary straight into ~/.oalo/runtime so you can run GGUFs natively with zero Ollama or Homebrew."}
              </p>
              <div className="flex flex-wrap items-center gap-4 pt-0.5">
                <label className="inline-flex items-center gap-2 text-[11px] text-ink-secondary hover:text-ink cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoStartLast}
                    onChange={async (e) => {
                      const next = e.target.checked;
                      setAutoStartLast(next);
                      try {
                        await setRuntimeAutoStart(next);
                      } catch {}
                    }}
                    className="accent-teal-brand"
                  />
                  <span>Auto-start last local model on app launch</span>
                </label>

                <label className="inline-flex items-center gap-1.5 text-[11px] text-ink-secondary">
                  <span>Context window:</span>
                  <select
                    value={ctxSize}
                    onChange={async (e) => {
                      const next = Number(e.target.value);
                      setCtxSize(next);
                      try {
                        await setRuntimeCtxSize(next);
                      } catch {}
                    }}
                    className="bg-code border border-hairline rounded-md px-2 py-0.5 text-[11px] font-mono text-ink focus:outline-none focus:border-teal-bright"
                    title="0 loads the model's full native context window (with q8_0 KV cache quantization)"
                  >
                    <option value={0}>Model Native Max (q8 KV)</option>
                    <option value={16384}>16K</option>
                    <option value={32768}>32K</option>
                    <option value={65536}>64K</option>
                    <option value={131072}>128K</option>
                  </select>
                </label>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                onClick={refreshLibrary}
                className="p-1.5 rounded-lg bg-surface-2 hover:bg-surface-3 border border-hairline text-ink-muted hover:text-ink"
                title="Refresh runtime & local library"
              >
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={handleInstallRuntime}
                disabled={installingRuntime || runtime?.platform_supported === false}
                className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold transition-all disabled:opacity-50 ${
                  runtime?.source === "oalo_managed"
                    ? "bg-surface-2 hover:bg-surface-3 border border-hairline text-ink"
                    : "bg-mint hover:bg-[var(--mint-btn-hover)] text-mint-ink shadow-[0_4px_14px_rgba(68,216,185,0.25)]"
                }`}
              >
                {installingRuntime ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Download className="w-3.5 h-3.5" />
                )}
                {installingRuntime
                  ? "Installing…"
                  : runtime?.source === "oalo_managed"
                    ? "Update Runtime"
                    : runtime?.source === "system_path"
                      ? "Switch to Managed Runtime"
                      : "Install Oalo Runtime"}
              </button>
            </div>
          </div>

          {installProgress && !installProgress.done && (
            <div className="space-y-1.5 pt-1">
              <div className="flex items-center justify-between text-[11px] font-mono text-teal-eyebrow">
                <span>{installProgress.message}</span>
                {installProgress.total_bytes > 0 && <span>{installProgress.percent}%</span>}
              </div>
              <div className="h-1.5 rounded-full bg-code overflow-hidden border border-hairline">
                <div
                  className="h-full bg-teal-bright transition-all duration-150"
                  style={{
                    width:
                      installProgress.total_bytes > 0
                        ? `${Math.max(4, installProgress.percent)}%`
                        : "35%",
                  }}
                />
              </div>
            </div>
          )}
        </div>

        {banner && (
          <div className="px-3.5 py-2.5 rounded-xl bg-[var(--teal-soft)] border border-[var(--teal-border)] text-xs text-teal-eyebrow">
            {banner}
          </div>
        )}
        {error && (
          <div className="px-3.5 py-2.5 rounded-xl bg-[var(--status-err-bg)] border border-[var(--status-err-border)] text-xs text-err">
            {error}
          </div>
        )}

        {/* Your Oalo Local Model Library (~/.oalo/models) + Ollama Importer */}
        <div className="rounded-2xl border border-hairline bg-card overflow-hidden">
          <div className="px-4 py-3 border-b border-hairline bg-code/50 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <FolderOpen className="w-3.5 h-3.5 text-teal-eyebrow shrink-0" />
              <span className="text-xs font-semibold text-ink">
                Your Oalo Models ({localModels.length})
              </span>
              <span className="font-mono text-[10.5px] text-ink-muted truncate">
                {runtime?.models_dir || "~/.oalo/models"} · {runtime?.total_models_gb ?? 0} GB on disk
              </span>
            </div>
            {unimportedOllama.length > 0 && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--status-warn-bg)] border border-[var(--status-warn-border)] text-warn font-mono text-[10px]">
                <ArrowRightLeft className="w-2.5 h-2.5" />
                {unimportedOllama.length} Ollama model{unimportedOllama.length === 1 ? "" : "s"} ready to migrate
              </span>
            )}
          </div>

          {localModels.length === 0 ? (
            <div className="px-4 py-5 text-xs text-ink-muted">
              No GGUF weights in <code className="font-mono text-ink">~/.oalo/models/</code> yet.
              {unimportedOllama.length > 0
                ? " Move your existing Ollama model below (0 extra GB) or click Run on any HuggingFace model."
                : " Click Run on any featured or HuggingFace model below — Oalo caches weights here automatically."}
            </div>
          ) : (
            <div className="divide-y divide-hairline">
              {localModels.map((m) => (
                <div
                  key={m.path}
                  className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 hover:bg-surface-2/40"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-mono font-medium text-ink truncate">
                        {m.name}
                      </span>
                      {m.quant && (
                        <span className="px-1.5 py-0.2 rounded-full bg-surface-2 border border-hairline font-mono text-[9.5px] text-teal-eyebrow">
                          {m.quant}
                        </span>
                      )}
                      <span className="inline-flex items-center gap-1 font-mono text-[10.5px] tabular-nums text-ink-muted">
                        <HardDrive className="w-2.5 h-2.5" />
                        {m.size_gb} GB
                      </span>
                    </div>
                    <div className="text-[10.5px] font-mono text-ink-faint truncate">
                      {m.filename}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      onClick={() => handleLaunchLocal(m)}
                      disabled={launching}
                      className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-mint hover:bg-[var(--mint-btn-hover)] text-mint-ink text-[11px] font-semibold transition-all disabled:opacity-50"
                    >
                      <Play className="w-2.5 h-2.5 fill-current" />
                      Run in Oalo
                    </button>
                    <button
                      onClick={() => handleDeleteLocal(m)}
                      disabled={deletingPath === m.path}
                      className="p-1.5 rounded-lg bg-surface-2 hover:bg-[var(--status-err-bg)] border border-hairline hover:border-[var(--status-err-border)] text-ink-muted hover:text-err transition-colors"
                      title={`Delete ${m.filename} (${m.size_gb} GB)`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Ollama Migration Strip (auto-detected from ~/.ollama/models) */}
          {ollamaModels.length > 0 && (
            <div className="border-t border-hairline bg-window/45 px-4 py-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-[0.06em] text-teal-eyebrow">
                  <ArrowRightLeft className="w-3 h-3" />
                  Migrate Existing Ollama Weights (Zero Re-Download)
                </div>
                <span className="text-[10.5px] text-ink-muted">
                  Move transfers instantly with 0 extra disk space so you can uninstall Ollama
                </span>
              </div>
              <div className="space-y-1.5">
                {ollamaModels.map((cand) => {
                  const busyThis = importingName === cand.display_name;
                  return (
                    <div
                      key={cand.blob_path}
                      className="rounded-xl border border-hairline bg-card/85 px-3 py-2 flex flex-wrap items-center justify-between gap-2"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-xs font-mono font-medium text-ink">
                          {cand.display_name}
                        </span>
                        <span className="inline-flex items-center gap-1 font-mono text-[10.5px] tabular-nums text-ink-muted">
                          <HardDrive className="w-2.5 h-2.5" />
                          {cand.size_gb} GB
                        </span>
                        {cand.already_in_oalo && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--status-ok-bg)] border border-[var(--status-ok-border)] text-ok font-mono text-[9.5px]">
                            <CheckCircle2 className="w-2.5 h-2.5" />
                            In Oalo
                          </span>
                        )}
                      </div>
                      {!cand.already_in_oalo && (
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            onClick={() => handleImportOllama(cand, true)}
                            disabled={Boolean(importingName)}
                            className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-mint hover:bg-[var(--mint-btn-hover)] text-mint-ink text-[11px] font-semibold disabled:opacity-50"
                            title="Atomically move GGUF blob into ~/.oalo/models/ (instant, 0 extra disk space)"
                          >
                            {busyThis ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <ArrowRightLeft className="w-3 h-3" />
                            )}
                            Move to Oalo (0 extra GB)
                          </button>
                          <button
                            onClick={() => handleImportOllama(cand, false)}
                            disabled={Boolean(importingName)}
                            className="px-2.5 py-1 rounded-full bg-surface-2 hover:bg-surface-3 border border-hairline text-[11px] text-ink-secondary hover:text-ink font-medium disabled:opacity-50"
                            title="Copy GGUF into ~/.oalo/models/ while keeping Ollama's copy"
                          >
                            Copy
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Featured Quick-Launch Cards */}
        <div className="space-y-2.5">
          <div className="font-mono text-[10px] uppercase tracking-[0.1em] text-ink-muted">
            One-Click Featured GGUFs (Cached to ~/.oalo/models)
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
            {FEATURED_REPOS.map((f) => {
              const isSelected = selectedRepo === f.id;
              return (
                <div
                  key={f.id}
                  onClick={() => inspectRepo(f.id)}
                  className={`rounded-2xl border p-4 cursor-pointer transition-all shadow-[inset_0_1px_0_var(--border-specular)] ${
                    isSelected
                      ? "border-[var(--teal-border)] bg-card shadow-[0_0_24px_rgba(12,148,144,0.12)]"
                      : "border-hairline bg-card/80 hover:border-hairline-strong hover:bg-card"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 mb-2.5">
                    <span className="font-mono text-[10px] uppercase tracking-[0.06em] px-2 py-0.5 rounded-full bg-[var(--teal-soft)] border border-[var(--teal-border)] text-teal-eyebrow">
                      {f.tag}
                    </span>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        handleLaunchHf(f.id, hardware?.recommended_quant || "Q4_K_M");
                      }}
                      disabled={launching}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-mint hover:bg-[var(--mint-btn-hover)] text-mint-ink text-[11px] font-semibold transition-all active:scale-95"
                    >
                      <Play className="w-2.5 h-2.5 fill-current" />
                      {hardware?.recommended_quant || "Q4_K_M"}
                    </button>
                  </div>
                  <div
                    className="text-[12.5px] font-mono font-medium text-ink truncate"
                    title={f.id}
                  >
                    {f.id}
                  </div>
                  <div className="text-[11.5px] text-ink-muted mt-1.5 leading-relaxed">
                    {f.blurb}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* HuggingFace Search + Quant Fit Inspector */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Left: HF GGUF Search */}
          <div className="rounded-2xl border border-hairline bg-card overflow-hidden flex flex-col">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                runSearch(query);
              }}
              className="px-3.5 py-2.5 border-b border-hairline flex items-center gap-2 bg-code/50"
            >
              <Search className="w-3.5 h-3.5 text-ink-muted shrink-0" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search HuggingFace GGUF repos (AtomicChat, Qwen4, Llama)…"
                className="flex-1 bg-transparent text-xs text-ink placeholder:text-ink-faint focus:outline-none"
              />
              <button
                type="submit"
                disabled={searching}
                className="px-3 py-1 rounded-full bg-surface-2 hover:bg-surface-3 border border-hairline text-[11px] text-ink font-medium"
              >
                {searching ? "Searching…" : "Search"}
              </button>
            </form>
            <div className="max-h-80 overflow-y-auto divide-y divide-hairline">
              {results.map((m) => (
                <div
                  key={m.id}
                  onClick={() => inspectRepo(m.id)}
                  className={`px-4 py-2.5 cursor-pointer transition-colors flex items-center justify-between gap-2 ${
                    selectedRepo === m.id ? "bg-[var(--teal-soft)]" : "hover:bg-surface-2/50"
                  }`}
                >
                  <div className="min-w-0">
                    <div className="text-xs font-mono text-ink truncate">{m.id}</div>
                    <div className="text-[10.5px] font-mono tabular-nums text-ink-muted flex items-center gap-2.5 mt-0.5">
                      <span className="inline-flex items-center gap-1">
                        <Download className="w-2.5 h-2.5" />
                        {m.downloads.toLocaleString()}
                      </span>
                      <span>★ {m.likes}</span>
                    </div>
                  </div>
                  <span className="text-[11px] text-teal-eyebrow shrink-0">Inspect →</span>
                </div>
              ))}
            </div>
          </div>

          {/* Right: Quantizations & RAM Fit */}
          <div className="rounded-2xl border border-hairline bg-card overflow-hidden flex flex-col">
            <div className="px-4 py-2.5 border-b border-hairline flex items-center justify-between gap-2 bg-code/50">
              <div className="min-w-0">
                <div className="text-xs font-mono font-medium text-ink truncate">
                  {selectedRepo}
                </div>
                <div className="text-[10.5px] text-ink-muted">
                  Fits checked against your {hardware?.max_recommended_model_gb || "—"} GB safe ceiling
                </div>
              </div>
              <button
                onClick={() => setShowLogs((v) => !v)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-surface-2 hover:bg-surface-3 border border-hairline text-[11px] text-ink-secondary hover:text-ink"
              >
                <Terminal className="w-3 h-3" />
                Logs
              </button>
            </div>
            <div className="max-h-80 overflow-y-auto divide-y divide-hairline">
              {loadingFiles ? (
                <div className="p-8 text-center text-xs text-ink-muted">Fetching GGUF files…</div>
              ) : files.length === 0 ? (
                <div className="p-8 text-center text-xs text-ink-muted">
                  No `.gguf` files listed directly (you can still launch by repo + quant).
                </div>
              ) : (
                files.map((f) => {
                  const fitMeta =
                    f.fit === "fits"
                      ? {
                          cls: "bg-[var(--status-ok-bg)] text-ok border-[var(--status-ok-border)]",
                          label: "Fits RAM",
                          Icon: CheckCircle2,
                        }
                      : f.fit === "tight"
                        ? {
                            cls: "bg-[var(--status-warn-bg)] text-warn border-[var(--status-warn-border)]",
                            label: "Tight fit",
                            Icon: AlertTriangle,
                          }
                        : {
                            cls: "bg-[var(--status-err-bg)] text-err border-[var(--status-err-border)]",
                            label: "Exceeds RAM",
                            Icon: AlertTriangle,
                          };
                  return (
                    <div
                      key={f.filename}
                      className="px-4 py-2.5 flex items-center justify-between gap-2 hover:bg-surface-2/40"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-mono text-ink truncate" title={f.filename}>
                          {f.quant}
                        </div>
                        <div className="text-[10.5px] text-ink-muted flex items-center gap-2 mt-0.5">
                          <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                            <HardDrive className="w-2.5 h-2.5" />
                            {f.size_gb > 0 ? `${f.size_gb} GB` : "size n/a"}
                          </span>
                          <span
                            className={`inline-flex items-center gap-1 px-1.5 py-0.2 rounded-full border text-[9.5px] font-mono ${fitMeta.cls}`}
                          >
                            <fitMeta.Icon className="w-2.5 h-2.5" />
                            {fitMeta.label}
                          </span>
                        </div>
                      </div>
                      <button
                        onClick={() => handleLaunchHf(selectedRepo, f.quant)}
                        disabled={launching}
                        className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-surface-2 hover:bg-mint hover:text-mint-ink border border-hairline hover:border-transparent text-ink text-[11px] font-medium shrink-0 transition-all"
                      >
                        <Zap className="w-3 h-3" />
                        Run
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>

        {/* Live Telemetry Log Well */}
        {showLogs && (
          <div className="rounded-2xl border border-hairline bg-code p-4">
            <div className="flex items-center justify-between mb-2">
              <span className="text-[11px] font-mono text-teal-eyebrow">
                Oalo Runtime telemetry · {llama?.log_path || "~/.oalo/desktop/llama-server.log"}
              </span>
              <button
                onClick={() => setShowLogs(false)}
                className="text-[11px] text-ink-muted hover:text-ink"
              >
                Hide
              </button>
            </div>
            <pre className="text-[11px] font-mono text-ink-muted max-h-48 overflow-y-auto whitespace-pre-wrap leading-relaxed">
              {logs || "No logs yet — click Run on any local or HuggingFace GGUF above."}
            </pre>
          </div>
        )}
      </div>
    </div>
  );
}
