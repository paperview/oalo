import { useCallback, useEffect, useState } from "react";
import {
  Box,
  CheckCircle2,
  Cloud,
  Database,
  FolderGit2,
  FolderPlus,
  GitBranch,
  Globe,
  HardDrive,
  Layers,
  LayoutGrid,
  Palette,
  Plus,
  RefreshCw,
  Rocket,
  Terminal,
  Trash2,
  XCircle,
} from "lucide-react";
import {
  addProject,
  createThread,
  deleteThread,
  deployRepoToBase,
  listProjects,
  listThreads,
  pickRepositoryFolder,
  removeProject,
  scanAllProjects,
  type AppFingerprint,
  type BaseModelCatalog,
  type ConnectedBaseInfo,
  type LocalCliTool,
  type LocalServerInfo,
  type ManagedLlamaStatus,
  type ProjectRecord,
  type WorktreeThread,
} from "../lib/tauri";
import { ThreadPane } from "../components/ThreadPane";
import { HarmonyPane } from "../components/HarmonyPane";

interface WorkbenchViewProps {
  sidebarOpen: boolean;
  clis: LocalCliTool[];
  servers: LocalServerInfo[];
  llama: ManagedLlamaStatus | null;
  hasBase: boolean;
  activeBase?: ConnectedBaseInfo | null;
  baseModels?: BaseModelCatalog | null;
  initialIntent?: {
    projectId?: string | null;
    mode: "thread" | "harmony";
    title?: string;
    prompt?: string;
  } | null;
  onConsumeInitialIntent?: () => void;
  onOpenBaseModal: () => void;
  onOpenDesignForProject?: (
    projectId: string,
    handoff?: {
      sessionId?: string;
      kind?: "ui" | "scene3d";
      prompt?: string;
      suggestions?: string[];
      source?: "chat" | "harmony";
      returnPrompt?: string;
    },
  ) => void;
}

function remoteBadgeMeta(kind?: string): { label: string; cls: string } {
  switch (kind) {
    case "oalo-forgejo":
      return {
        label: "Oalo Git",
        cls: "bg-[var(--teal-soft)] border-[var(--teal-border)] text-teal-eyebrow",
      };
    case "github":
      return {
        label: "GitHub",
        cls: "bg-surface-2 border-hairline text-ink-secondary",
      };
    case "gitlab":
      return {
        label: "GitLab",
        cls: "bg-surface-2 border-hairline text-ink-secondary",
      };
    case "local-only":
      return {
        label: "Local only",
        cls: "bg-code border-hairline text-ink-muted",
      };
    default:
      return {
        label: "Git remote",
        cls: "bg-surface-2 border-hairline text-ink-secondary",
      };
  }
}

export function WorkbenchView({
  sidebarOpen,
  clis,
  servers,
  llama,
  hasBase,
  activeBase,
  baseModels,
  initialIntent,
  onConsumeInitialIntent,
  onOpenBaseModal,
  onOpenDesignForProject,
}: WorkbenchViewProps) {
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [fingerprints, setFingerprints] = useState<Record<string, AppFingerprint>>({});
  const [threads, setThreads] = useState<WorktreeThread[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [mode, setMode] = useState<"overview" | "thread" | "harmony">("overview");
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [manualPath, setManualPath] = useState("");
  const [showAddInput, setShowAddInput] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [deploying, setDeploying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [harmonySeedPrompt, setHarmonySeedPrompt] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setScanning(true);
    try {
      const [projs, ths, scans] = await Promise.all([
        listProjects(),
        listThreads(),
        scanAllProjects().catch(() => [] as AppFingerprint[]),
      ]);
      setProjects(projs);
      setThreads(ths);
      const fpMap: Record<string, AppFingerprint> = {};
      for (const fp of scans) fpMap[fp.project_id] = fp;
      setFingerprints(fpMap);
      if (!selectedProjectId && projs.length > 0) {
        setSelectedProjectId(projs[0].id);
        const firstThread = ths.find((t) => t.project_id === projs[0].id);
        if (firstThread) {
          setSelectedThreadId(firstThread.id);
        }
      }
    } catch {
      // ignore initial load error in browser preview
    } finally {
      setScanning(false);
    }
  }, [selectedProjectId]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const hasBaseModels = Boolean(baseModels && baseModels.models.length > 0);
  const defaultProvider =
    (hasBaseModels ? "oalo-base" : null) ||
    clis.find((c) => c.id === "claude" && c.installed)?.id ||
    clis.find((c) => c.id === "codex" && c.installed)?.id ||
    clis.find((c) => c.id === "opencode" && c.installed)?.id ||
    (hasBase ? "oalo-base" : "claude");
  const defaultThreadModel =
    defaultProvider === "oalo-base"
      ? baseModels?.default_model || "google/gemini-4-argon"
      : "";

  // Consume deep-link handoff intents from Unified Desktop Assistant Chat
  useEffect(() => {
    if (!initialIntent || projects.length === 0) return;
    onConsumeInitialIntent?.();
    const targetProj =
      (initialIntent.projectId && projects.find((p) => p.id === initialIntent.projectId)) ||
      projects[0];
    if (!targetProj) return;
    setSelectedProjectId(targetProj.id);
    if (initialIntent.mode === "harmony") {
      if (initialIntent.prompt) setHarmonySeedPrompt(initialIntent.prompt);
      setMode("harmony");
    } else if (initialIntent.mode === "thread") {
      void (async () => {
        try {
          const th = await createThread(
            targetProj.id,
            (initialIntent.title || "Chat Task").slice(0, 48),
            defaultProvider,
            defaultThreadModel,
            true,
          );
          await loadAll();
          setSelectedProjectId(targetProj.id);
          setSelectedThreadId(th.id);
          setMode("thread");
        } catch (e) {
          setError(String(e));
        }
      })();
    }
  }, [initialIntent, projects, onConsumeInitialIntent, defaultProvider, loadAll]);

  const selectedProject = projects.find((p) => p.id === selectedProjectId) || null;
  const selectedFp = selectedProject ? fingerprints[selectedProject.id] || null : null;
  const projectThreads = threads.filter((t) => t.project_id === selectedProjectId);
  const selectedThread = projectThreads.find((t) => t.id === selectedThreadId) || null;

  const handleAddRepo = async (path?: string) => {
    setError(null);
    const target = path || (await pickRepositoryFolder());
    if (!target) {
      setShowAddInput(true);
      return;
    }
    try {
      const proj = await addProject(target);
      setManualPath("");
      setShowAddInput(false);
      await loadAll();
      setSelectedProjectId(proj.id);
      setMode("overview");
    } catch (e) {
      setError(String(e));
    }
  };

  const handleCreateThread = async (projectId: string, useWorktree = true) => {
    setError(null);
    try {
      const th = await createThread(
        projectId,
        "New Thread",
        defaultProvider,
        defaultThreadModel,
        useWorktree,
      );
      await loadAll();
      setSelectedProjectId(projectId);
      setSelectedThreadId(th.id);
      setMode("thread");
    } catch (e) {
      setError(String(e));
    }
  };

  const handleDeleteThread = async (threadId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    await deleteThread(threadId, true).catch(() => {});
    if (selectedThreadId === threadId) {
      setSelectedThreadId(null);
      setMode("overview");
    }
    loadAll();
  };

  const handleRemoveProject = async (projectId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    await removeProject(projectId).catch(() => {});
    if (selectedProjectId === projectId) {
      setSelectedProjectId(null);
      setSelectedThreadId(null);
      setMode("overview");
    }
    loadAll();
  };

  const handleDeployToBase = async () => {
    if (!selectedProject) return;
    if (!hasBase) {
      onOpenBaseModal();
      return;
    }
    setDeploying(true);
    setError(null);
    try {
      await deployRepoToBase(selectedProject.path);
      setMode("harmony");
    } catch (e) {
      setError(String(e));
    } finally {
      setDeploying(false);
    }
  };

  const handleThreadUpdated = useCallback((updated: WorktreeThread) => {
    setThreads((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
  }, []);

  const agentClis = clis.filter((c) => c.category === "agent" || c.category === "oalo");

  return (
    <div className="flex h-full min-h-0 bg-canvas">
      {/* Collapsible Apps & Worktrees Sidebar */}
      {sidebarOpen && (
        <aside className="w-[260px] shrink-0 border-r border-hairline bg-window flex flex-col">
          <div className="px-3 pt-3 pb-2.5 flex items-center justify-between gap-2">
            <span className="text-[10px] font-mono uppercase tracking-[0.1em] text-ink-muted px-1">
              Apps
            </span>
            <div className="flex items-center gap-1">
              <button
                onClick={loadAll}
                className="w-7 h-7 rounded-lg flex items-center justify-center text-ink-muted hover:text-ink hover:bg-surface-2 transition-colors"
                title="Rescan local apps"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${scanning ? "animate-spin text-teal-bright" : ""}`} />
              </button>
              <button
                onClick={() => handleAddRepo()}
                className="h-7 px-2.5 rounded-lg bg-card hover:bg-surface-2 border border-hairline hover:border-hairline-strong text-ink text-[11.5px] font-medium inline-flex items-center gap-1 transition-colors"
                title="Open a local git repository"
              >
                <FolderPlus className="w-3.5 h-3.5 text-teal-bright" />
                Add
              </button>
            </div>
          </div>

          {showAddInput && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleAddRepo(manualPath);
              }}
              className="mx-2.5 mb-2 p-2.5 rounded-xl border border-hairline bg-card space-y-2"
            >
              <input
                value={manualPath}
                onChange={(e) => setManualPath(e.target.value)}
                placeholder="/Users/you/projects/my-app"
                className="w-full rounded-lg bg-code border border-hairline px-2.5 py-1.5 text-xs font-mono text-ink placeholder:text-ink-faint focus:outline-none focus:border-teal-bright"
              />
              <div className="flex justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => setShowAddInput(false)}
                  className="px-2 py-1 text-[11px] text-ink-muted hover:text-ink"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-3 py-1 rounded-full bg-mint text-mint-ink text-[11px] font-semibold"
                >
                  Add
                </button>
              </div>
            </form>
          )}

          {error && (
            <div className="mx-2.5 mb-2 px-2.5 py-1.5 rounded-lg bg-[var(--status-err-bg)] border border-[var(--status-err-border)] text-[11px] text-err">
              {error}
            </div>
          )}

          <div className="flex-1 overflow-y-auto px-2 pb-3 space-y-2">
            {projects.length === 0 ? (
              <div className="px-3 py-8 text-center space-y-2">
                <FolderGit2 className="w-6 h-6 text-ink-faint mx-auto" />
                <div className="text-[11.5px] text-ink-muted leading-relaxed">
                  Add any local git repo to track it as an App with isolated worktree threads and
                  Local Harmony squads.
                </div>
                <button
                  onClick={() => setShowAddInput(true)}
                  className="text-[11px] text-teal-eyebrow hover:text-mint font-medium"
                >
                  Enter path manually
                </button>
              </div>
            ) : (
              projects.map((p) => {
                const isSelected = p.id === selectedProjectId;
                const fp = fingerprints[p.id];
                const pThreads = threads.filter((t) => t.project_id === p.id);
                const rem = remoteBadgeMeta(fp?.remote_kind);

                return (
                  <div
                    key={p.id}
                    className={`rounded-xl border transition-colors ${
                      isSelected
                        ? "border-hairline-strong bg-card/85 shadow-[inset_0_1px_0_var(--border-specular)]"
                        : "border-transparent hover:border-hairline hover:bg-card/45"
                    }`}
                  >
                    <div
                      onClick={() => {
                        setSelectedProjectId(p.id);
                        if (!isSelected) setMode("overview");
                      }}
                      className="group px-2.5 py-2 cursor-pointer space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <div className="min-w-0 flex items-center gap-2">
                          <span
                            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                              isSelected ? "bg-teal-bright" : "bg-ink-faint"
                            }`}
                          />
                          <span className="text-[12.5px] font-medium text-ink truncate">
                            {p.name}
                          </span>
                          {fp?.is_3d && (
                            <span className="px-1 py-0.2 rounded bg-[var(--teal-soft)] border border-[var(--teal-border)] text-teal-eyebrow font-mono text-[9px] shrink-0">
                              3D
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-0.5 shrink-0">
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              handleCreateThread(p.id, true);
                            }}
                            className="p-1 rounded-md hover:bg-surface-2 text-ink-muted hover:text-ink"
                            title="New isolated worktree thread"
                          >
                            <Plus className="w-3 h-3" />
                          </button>
                          <button
                            onClick={(e) => handleRemoveProject(p.id, e)}
                            className="opacity-0 group-hover:opacity-100 p-1 rounded-md hover:bg-[var(--status-err-bg)] text-ink-faint hover:text-err"
                            title="Remove app from Oalo"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>

                      {/* Compact App Fingerprint Meta Line */}
                      {fp && (
                        <div className="flex items-center justify-between gap-1.5 pl-3.5 text-[10px] font-mono text-ink-muted">
                          <span className="truncate">
                            {fp.runtime} · {fp.branch}
                            {fp.dirty_files > 0 ? ` (${fp.dirty_files}*)` : ""}
                          </span>
                          <div className="flex items-center gap-1 shrink-0">
                            {fp.has_design_system && fp.design_swatches.length > 0 && (
                              <span
                                className="flex items-center -space-x-1"
                                title={`Design: ${fp.design_system_name || "Locked"}`}
                              >
                                {fp.design_swatches.slice(0, 3).map((hex, i) => (
                                  <span
                                    key={i}
                                    style={{ backgroundColor: hex }}
                                    className="w-2.5 h-2.5 rounded-full border border-black/30"
                                  />
                                ))}
                              </span>
                            )}
                            <span className={`px-1.5 py-0.2 rounded border text-[9px] ${rem.cls}`}>
                              {rem.label}
                            </span>
                          </div>
                        </div>
                      )}
                    </div>

                    {isSelected && (
                      <div className="px-2 pb-2 space-y-0.5 border-t border-hairline/60 pt-1.5">
                        <button
                          onClick={() => setMode("overview")}
                          className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[12px] font-medium transition-colors ${
                            mode === "overview"
                              ? "bg-surface-2 text-ink border border-hairline"
                              : "text-ink-secondary hover:bg-surface-2/60 hover:text-ink border border-transparent"
                          }`}
                        >
                          <span className="inline-flex items-center gap-2">
                            <LayoutGrid
                              className={`w-3.5 h-3.5 ${
                                mode === "overview" ? "text-teal-bright" : "text-ink-muted"
                              }`}
                            />
                            App Overview
                          </span>
                        </button>

                        <button
                          onClick={() => setMode("harmony")}
                          className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[12px] font-medium transition-colors ${
                            mode === "harmony"
                              ? "bg-[var(--teal-soft)] text-ink border border-[var(--teal-border)]"
                              : "text-ink-secondary hover:bg-surface-2/60 hover:text-ink border border-transparent"
                          }`}
                        >
                          <span className="inline-flex items-center gap-2">
                            <Layers
                              className={`w-3.5 h-3.5 ${
                                mode === "harmony" ? "text-teal-bright" : "text-ink-muted"
                              }`}
                            />
                            Harmony Squad
                          </span>
                          {fp?.has_harmony && (
                            <span className="w-1.5 h-1.5 rounded-full bg-teal-bright" />
                          )}
                        </button>

                        {pThreads.map((t) => {
                          const active = mode === "thread" && selectedThreadId === t.id;
                          return (
                            <div
                              key={t.id}
                              onClick={() => {
                                setSelectedThreadId(t.id);
                                setMode("thread");
                              }}
                              className={`group flex items-center justify-between gap-1.5 px-2.5 py-1.5 rounded-lg cursor-pointer text-[12px] border transition-colors ${
                                active
                                  ? "bg-surface-2 border-hairline text-ink"
                                  : "border-transparent text-ink-secondary hover:bg-surface-2/60 hover:text-ink"
                              }`}
                            >
                              <div className="min-w-0 flex items-center gap-2">
                                <GitBranch
                                  className={`w-3 h-3 shrink-0 ${
                                    active ? "text-teal-bright" : "text-ink-muted"
                                  }`}
                                />
                                <span className="truncate">{t.title}</span>
                              </div>
                              <button
                                onClick={(e) => handleDeleteThread(t.id, e)}
                                className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-[var(--status-err-bg)] text-ink-faint hover:text-err"
                                title="Delete thread & clean up worktree"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            </div>
                          );
                        })}

                        <button
                          onClick={() => handleCreateThread(p.id, true)}
                          className="w-full flex items-center gap-2 px-2.5 py-1 rounded-lg text-[11px] text-ink-muted hover:text-ink hover:bg-surface-2/50"
                        >
                          <Plus className="w-3 h-3" />
                          New Worktree Thread
                        </button>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {/* Local CLI Readiness Footer */}
          <div className="p-3 border-t border-hairline space-y-1.5">
            <div className="text-[10px] font-mono uppercase tracking-[0.1em] text-ink-muted">
              Local CLIs
            </div>
            <div className="flex flex-wrap gap-1">
              {agentClis.map((c) => (
                <span
                  key={c.id}
                  title={c.path || "Not found on PATH"}
                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md font-mono text-[10px] border ${
                    c.installed
                      ? "bg-[var(--status-ok-bg)] border-[var(--status-ok-border)] text-ok"
                      : "bg-card border-hairline text-ink-faint"
                  }`}
                >
                  {c.installed ? (
                    <CheckCircle2 className="w-2.5 h-2.5" />
                  ) : (
                    <XCircle className="w-2.5 h-2.5" />
                  )}
                  {c.id}
                </span>
              ))}
            </div>
          </div>
        </aside>
      )}

      {/* Main Workspace Area */}
      <div className="flex-1 min-w-0 overflow-hidden">
        {!selectedProject ? (
          <div className="h-full oalo-horizon flex flex-col items-center justify-center text-center max-w-md mx-auto p-6 space-y-3 oalo-fade-in">
            <div className="w-11 h-11 rounded-2xl bg-[var(--teal-soft)] border border-[var(--teal-border)] flex items-center justify-center">
              <Layers className="w-5 h-5 text-teal-bright" />
            </div>
            <h2 className="font-serif text-[24px] font-medium tracking-[-0.02em] text-ink">
              Apps, Worktrees &amp; Local Harmony
            </h2>
            <p className="text-[13px] text-ink-secondary leading-relaxed">
              Open any local git repository to track its stack, design system, and isolated coding
              threads (Claude Code, Codex, OpenCode) — or run a multi-agent Local Harmony squad.
            </p>
            <div className="flex items-center gap-2.5 pt-2">
              <button
                onClick={() => handleAddRepo()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-mint hover:bg-[var(--mint-btn-hover)] text-mint-ink text-xs font-semibold shadow-[0_4px_16px_rgba(68,216,185,0.28)]"
              >
                <FolderPlus className="w-3.5 h-3.5" />
                Open Git Repository
              </button>
              <button
                onClick={() => setShowAddInput(true)}
                className="px-3.5 py-2 rounded-full bg-card hover:bg-surface-2 border border-hairline text-ink-secondary hover:text-ink text-xs font-medium"
              >
                Paste Path
              </button>
            </div>
          </div>
        ) : mode === "harmony" ? (
          <HarmonyPane
            project={selectedProject}
            servers={servers}
            llama={llama}
            clis={clis}
            baseModels={baseModels}
            defaultVerifyCmd={selectedFp?.test_command || null}
            hasDesignSystem={Boolean(selectedFp?.has_design_system)}
            designSystemName={selectedFp?.design_system_name || null}
            designSwatches={selectedFp?.design_swatches || []}
            seedPrompt={harmonySeedPrompt}
            onConsumeSeedPrompt={() => setHarmonySeedPrompt(null)}
            hasBase={hasBase}
            onOpenBaseModal={onOpenBaseModal}
            onOpenDesignHandoff={
              onOpenDesignForProject
                ? (handoff) => onOpenDesignForProject(selectedProject.id, handoff)
                : undefined
            }
          />
        ) : mode === "thread" && selectedThread ? (
          <ThreadPane
            project={selectedProject}
            thread={selectedThread}
            clis={clis}
            activeBase={activeBase}
            baseModels={baseModels}
            onThreadUpdated={handleThreadUpdated}
            onEscalateToHarmony={(seed) => {
              setHarmonySeedPrompt(seed);
              setMode("harmony");
            }}
            onOpenBaseModal={onOpenBaseModal}
            hasBase={hasBase}
          />
        ) : (
          /* Rich App Overview & Capabilities Strip */
          <div className="h-full overflow-y-auto oalo-horizon">
            <div className="max-w-[920px] mx-auto px-7 py-7 space-y-6 relative z-10 oalo-fade-in">
              {/* Header */}
              <div className="flex flex-wrap items-start justify-between gap-4 pb-5 border-b border-hairline">
                <div className="space-y-1.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="px-2 py-0.5 rounded-full bg-[var(--teal-soft)] border border-[var(--teal-border)] text-teal-eyebrow font-mono text-[10.5px]">
                      {selectedFp?.runtime || "Git App"}
                    </span>
                    {selectedFp?.is_3d && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-surface-2 border border-hairline text-ink font-mono text-[10.5px]">
                        <Box className="w-3 h-3 text-teal-bright" />
                        3D Scene / WebGL
                      </span>
                    )}
                    {selectedFp?.has_dockerfile && (
                      <span className="px-2 py-0.5 rounded-full bg-card border border-hairline text-ink-secondary font-mono text-[10.5px]">
                        Dockerfile
                      </span>
                    )}
                  </div>
                  <h1 className="font-serif text-[26px] font-medium tracking-[-0.025em] text-ink leading-tight">
                    {selectedProject.name}
                  </h1>
                  <div className="text-[11.5px] font-mono text-ink-muted truncate">
                    {selectedProject.path}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    onClick={() => handleCreateThread(selectedProject.id, true)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-mint hover:bg-[var(--mint-btn-hover)] text-mint-ink text-xs font-semibold shadow-[0_4px_16px_rgba(68,216,185,0.28)]"
                  >
                    <GitBranch className="w-3.5 h-3.5" />
                    New Worktree Thread
                  </button>
                  <button
                    onClick={() => setMode("harmony")}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-card hover:bg-surface-2 border border-hairline text-ink text-xs font-medium"
                  >
                    <Layers className="w-3.5 h-3.5 text-teal-bright" />
                    Harmony Squad
                  </button>
                  <button
                    onClick={handleDeployToBase}
                    disabled={deploying}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-card hover:bg-surface-2 border border-hairline text-ink-secondary hover:text-ink text-xs font-medium disabled:opacity-50"
                    title={
                      hasBase
                        ? "Deploy this app live to your Oalo Base"
                        : "Connect an Oalo Base to deploy live"
                    }
                  >
                    <Rocket className="w-3.5 h-3.5 text-teal-eyebrow" />
                    {deploying ? "Deploying…" : "Deploy Live"}
                  </button>
                </div>
              </div>

              {/* Capabilities Strip (Git · Design · Backend · Runtime) */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                {/* 1. Git & Remote */}
                <div className="rounded-2xl border border-hairline bg-card/85 p-4 space-y-2.5 shadow-[inset_0_1px_0_var(--border-specular)]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-[0.08em] text-ink-muted">
                      <GitBranch className="w-3.5 h-3.5 text-teal-eyebrow" />
                      Git &amp; Remote
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full border font-mono text-[10px] ${
                        remoteBadgeMeta(selectedFp?.remote_kind).cls
                      }`}
                    >
                      {remoteBadgeMeta(selectedFp?.remote_kind).label}
                    </span>
                  </div>
                  <div className="text-xs text-ink font-mono">
                    Branch <span className="text-teal-eyebrow">{selectedFp?.branch || selectedProject.default_branch}</span>
                    {selectedFp && selectedFp.dirty_files > 0 ? (
                      <span className="text-warn ml-2">
                        · {selectedFp.dirty_files} uncommitted file
                        {selectedFp.dirty_files === 1 ? "" : "s"}
                      </span>
                    ) : (
                      <span className="text-ink-muted ml-2">· clean</span>
                    )}
                  </div>
                  {selectedFp?.remote_url ? (
                    <div className="text-[11px] font-mono text-ink-muted truncate">
                      {selectedFp.remote_url}
                    </div>
                  ) : (
                    <div className="text-[11.5px] text-ink-secondary leading-relaxed">
                      Local repository only — no remote origin configured yet.
                    </div>
                  )}
                  <div className="pt-1 flex flex-wrap items-center gap-2">
                    {selectedFp?.remote_kind === "local-only" && (
                      <button
                        onClick={hasBase ? handleDeployToBase : onOpenBaseModal}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-surface-2 hover:bg-surface-3 border border-hairline text-[11px] text-ink font-medium transition-colors"
                      >
                        <Cloud className="w-3 h-3 text-teal-bright" />
                        Back up to Oalo Private Git (Forgejo)
                      </button>
                    )}
                    {(selectedFp?.remote_kind === "github" ||
                      selectedFp?.remote_kind === "gitlab") && (
                      <button
                        onClick={hasBase ? handleDeployToBase : onOpenBaseModal}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-surface-2 hover:bg-surface-3 border border-hairline text-[11px] text-ink-secondary hover:text-ink font-medium transition-colors"
                      >
                        <Globe className="w-3 h-3 text-teal-eyebrow" />
                        Mirror &amp; deploy via Oalo Base
                      </button>
                    )}
                  </div>
                </div>

                {/* 2. Design System */}
                <div className="rounded-2xl border border-hairline bg-card/85 p-4 space-y-2.5 shadow-[inset_0_1px_0_var(--border-specular)]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-[0.08em] text-ink-muted">
                      <Palette className="w-3.5 h-3.5 text-teal-eyebrow" />
                      Design System
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full border font-mono text-[10px] ${
                        selectedFp?.has_design_system
                          ? "bg-[var(--status-ok-bg)] border-[var(--status-ok-border)] text-ok"
                          : "bg-code border-hairline text-ink-muted"
                      }`}
                    >
                      {selectedFp?.has_design_system ? "Locked" : "Not locked"}
                    </span>
                  </div>
                  {selectedFp?.has_design_system ? (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-ink">
                          {selectedFp.design_system_name || "Oalo Design System"}
                        </span>
                        {selectedFp.design_swatches.length > 0 && (
                          <div className="flex items-center gap-1">
                            {selectedFp.design_swatches.map((hex, idx) => (
                              <span
                                key={idx}
                                title={hex}
                                style={{ backgroundColor: hex }}
                                className="w-4 h-4 rounded-full border border-black/25"
                              />
                            ))}
                          </div>
                        )}
                      </div>
                      <div className="text-[11px] font-mono text-ink-muted">
                        .oalo/design/DESIGN.md · inherited by Threads &amp; Harmony
                      </div>
                    </div>
                  ) : (
                    <div className="text-[11.5px] text-ink-secondary leading-relaxed">
                      No <code className="font-mono text-ink">.oalo/design/</code> tokens locked
                      yet. Lock a Design Studio direction to keep all agents visually consistent.
                    </div>
                  )}
                  {onOpenDesignForProject && (
                    <div className="pt-1">
                      <button
                        onClick={() => onOpenDesignForProject(selectedProject.id)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-surface-2 hover:bg-surface-3 border border-hairline text-[11px] text-ink font-medium transition-colors"
                      >
                        <Palette className="w-3 h-3 text-teal-bright" />
                        Open in Design Studio
                      </button>
                    </div>
                  )}
                </div>

                {/* 3. Backend & Data */}
                <div className="rounded-2xl border border-hairline bg-card/85 p-4 space-y-2.5 shadow-[inset_0_1px_0_var(--border-specular)]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-[0.08em] text-ink-muted">
                      <Database className="w-3.5 h-3.5 text-teal-eyebrow" />
                      Backend &amp; Data
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-code border border-hairline font-mono text-[10px] text-ink-secondary">
                      {selectedFp?.detected_backends.length
                        ? `${selectedFp.detected_backends.length} detected`
                        : selectedFp?.frontend_only
                          ? "Frontend-only"
                          : "Local"}
                    </span>
                  </div>
                  {selectedFp && selectedFp.detected_backends.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {selectedFp.detected_backends.map((b) => (
                        <span
                          key={b}
                          className="px-2 py-0.5 rounded-md bg-surface-2 border border-hairline text-[11px] font-mono text-ink"
                        >
                          {b}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <div className="text-[11.5px] text-ink-secondary leading-relaxed">
                      Runs completely locally with no database or auth layer detected yet.
                    </div>
                  )}
                </div>

                {/* 4. Runtime, Worktrees & Commands */}
                <div className="rounded-2xl border border-hairline bg-card/85 p-4 space-y-2.5 shadow-[inset_0_1px_0_var(--border-specular)]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-[0.08em] text-ink-muted">
                      <Terminal className="w-3.5 h-3.5 text-teal-eyebrow" />
                      Runtime &amp; Worktrees
                    </span>
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-code border border-hairline font-mono text-[10px] text-ink-secondary">
                      <HardDrive className="w-2.5 h-2.5" />
                      {projectThreads.length} thread{projectThreads.length === 1 ? "" : "s"}
                    </span>
                  </div>
                  <div className="space-y-1 text-[11px] font-mono text-ink-secondary">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-ink-muted">Dev</span>
                      <span className="text-ink truncate">{selectedFp?.dev_command || "—"}</span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-ink-muted">Test</span>
                      <span className="text-ink truncate">{selectedFp?.test_command || "—"}</span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-ink-muted">Harmony</span>
                      <span className={selectedFp?.has_harmony ? "text-ok" : "text-ink-muted"}>
                        {selectedFp?.has_harmony ? "Initialized (.coord)" : "Not initialized"}
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Active Worktree Threads List */}
              {projectThreads.length > 0 && (
                <div className="space-y-2">
                  <div className="text-[10.5px] font-mono uppercase tracking-[0.08em] text-ink-muted">
                    Isolated Worktree Threads
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {projectThreads.map((t) => (
                      <button
                        key={t.id}
                        onClick={() => {
                          setSelectedThreadId(t.id);
                          setMode("thread");
                        }}
                        className="text-left rounded-xl border border-hairline bg-card/80 hover:bg-surface-2 hover:border-hairline-strong px-3.5 py-2.5 transition-colors"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-medium text-ink truncate">{t.title}</span>
                          <span className="text-[10px] font-mono text-teal-eyebrow shrink-0">
                            {t.provider}
                          </span>
                        </div>
                        <div className="text-[10.5px] font-mono text-ink-muted truncate mt-0.5">
                          {t.branch} · {t.messages.length} msg{t.messages.length === 1 ? "" : "s"}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
