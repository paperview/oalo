import { useCallback, useEffect, useState } from "react";
import {
  ArrowUpRight,
  Box,
  CheckCircle2,
  Cloud,
  Cpu,
  FolderGit2,
  GitBranch,
  Layers,
  MessageSquare,
  Palette,
  RefreshCw,
  Sparkles,
  Wand2,
} from "lucide-react";
import {
  listDesignSessions,
  listProjects,
  listSessions,
  listThreads,
  scanAllProjects,
  type AppFingerprint,
  type ConnectedBaseInfo,
  type DesignSessionSummary,
  type LocalCliTool,
  type LocalServerInfo,
  type ManagedLlamaStatus,
  type ProjectRecord,
  type SessionSummary,
  type WorktreeThread,
} from "../lib/tauri";

interface HomeViewProps {
  servers: LocalServerInfo[];
  llama: ManagedLlamaStatus | null;
  clis: LocalCliTool[];
  connectedBase: ConnectedBaseInfo | null;
  onOpenWizard: () => void;
  onGoToTab: (tab: "chat" | "models" | "design" | "workbench") => void;
  onOpenDesignSession: (opts: {
    sessionId?: string;
    projectId?: string | null;
    kind?: "ui" | "scene3d";
  }) => void;
  onOpenHarmonyProject: (projectId: string) => void;
  onOpenBaseModal: () => void;
}

export function HomeView({
  servers,
  llama,
  clis,
  connectedBase,
  onOpenWizard,
  onGoToTab,
  onOpenDesignSession,
  onOpenHarmonyProject,
  onOpenBaseModal,
}: HomeViewProps) {
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [fingerprints, setFingerprints] = useState<Record<string, AppFingerprint>>({});
  const [designs, setDesigns] = useState<DesignSessionSummary[]>([]);
  const [chats, setChats] = useState<SessionSummary[]>([]);
  const [threads, setThreads] = useState<WorktreeThread[]>([]);
  const [loading, setLoading] = useState(true);

  const loadSummary = useCallback(async () => {
    setLoading(true);
    try {
      const [projs, fps, ds, cs, ths] = await Promise.all([
        listProjects().catch(() => [] as ProjectRecord[]),
        scanAllProjects().catch(() => [] as AppFingerprint[]),
        listDesignSessions().catch(() => [] as DesignSessionSummary[]),
        listSessions().catch(() => [] as SessionSummary[]),
        listThreads().catch(() => [] as WorktreeThread[]),
      ]);
      setProjects(projs);
      const fpMap: Record<string, AppFingerprint> = {};
      for (const fp of fps) fpMap[fp.project_id] = fp;
      setFingerprints(fpMap);
      setDesigns(ds);
      setChats(cs);
      setThreads(ths);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadSummary();
  }, [loadSummary]);

  const reachableModels =
    servers.filter((s) => s.reachable).reduce((acc, s) => acc + s.models.length, 0) +
    (llama?.running ? 1 : 0);
  const installedClis = clis.filter((c) => c.category === "agent" && c.installed);
  const hasActivity = projects.length > 0 || designs.length > 0 || chats.length > 0 || threads.length > 0;
  const lockedLanguageEntry = projects
    .map((p) => ({ project: p, fp: fingerprints[p.id] }))
    .find((x) => x.fp?.has_design_system);
  const lockedLanguageDesign = lockedLanguageEntry
    ? designs.find((d) => d.project_id === lockedLanguageEntry.project.id)
    : undefined;

  return (
    <div className="h-full overflow-y-auto oalo-horizon">
      <div className="max-w-5xl mx-auto px-6 py-8 space-y-7 oalo-fade-in">
        {/* Hero / Guided Entry */}
        <div className="rounded-3xl border border-[var(--teal-border)] bg-card/90 p-6 sm:p-7 shadow-[inset_0_1px_0_var(--border-specular)] space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1.5 max-w-2xl">
              <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[var(--teal-soft)] border border-[var(--teal-border)] font-mono text-[10px] uppercase tracking-[0.08em] text-teal-eyebrow">
                <Sparkles className="w-3 h-3" />
                {hasActivity ? "Workspace Activity & Quick Start" : "Welcome to Oalo Desktop"}
              </div>
              <h1 className="font-serif text-[26px] sm:text-[30px] leading-tight font-medium tracking-[-0.02em] text-ink">
                {hasActivity
                  ? "Pick up where you left off, or launch a new build."
                  : "Design visually, build in parallel, stay 100% local."}
              </h1>
              <p className="text-[13px] text-ink-secondary leading-relaxed">
                Start with the guided wizard to pair a Harmony multi-squad run with 2D/3D Design
                Studio (review variations on the infinite canvas, or let Oalo auto-pick and log
                every design decision so you can refine it anytime).
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={onOpenWizard}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-full bg-mint hover:bg-[var(--mint-btn-hover)] text-mint-ink text-xs font-semibold shadow-[0_4px_18px_rgba(68,216,185,0.28)] transition-all"
              >
                <Wand2 className="w-3.5 h-3.5" />
                Start Building Wizard
              </button>
              <button
                type="button"
                onClick={loadSummary}
                disabled={loading}
                className="p-2 rounded-full bg-surface-2 hover:bg-surface-3 border border-hairline text-ink-muted hover:text-ink transition-colors"
                title="Refresh activity summary"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              </button>
            </div>
          </div>

          {/* Guided 2-Step Path: Step 1 Design Language -> Step 2 Start Building */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 pt-1">
            <button
              type="button"
              onClick={() =>
                onOpenDesignSession({
                  sessionId: lockedLanguageDesign?.id,
                  projectId: lockedLanguageEntry?.project.id ?? projects[0]?.id ?? null,
                  kind: "ui",
                })
              }
              className={`text-left rounded-2xl border p-3.5 flex items-center justify-between gap-3 transition-all group ${
                lockedLanguageEntry
                  ? "border-[var(--status-ok-border)] bg-[var(--status-ok-bg)]/40 hover:border-ok"
                  : "border-[var(--teal-border)] bg-[var(--teal-soft)]/45 hover:bg-[var(--teal-soft)]"
              }`}
            >
              <div className="min-w-0 space-y-0.5">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-teal-eyebrow">
                    Step 1 · Optional
                  </span>
                  {lockedLanguageEntry ? (
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded-full bg-card border border-[var(--status-ok-border)] font-mono text-[9.5px] text-ok">
                      <CheckCircle2 className="w-2.5 h-2.5" />
                      Locked: {lockedLanguageEntry.fp?.design_system_name || "Design Language"}
                    </span>
                  ) : (
                    <span className="px-1.5 py-0.2 rounded-full bg-card border border-hairline font-mono text-[9.5px] text-ink-muted">
                      Not set yet
                    </span>
                  )}
                </div>
                <div className="text-xs font-semibold text-ink">
                  {lockedLanguageEntry ? "Edit Workspace Design Language" : "Establish a Design Language"}
                </div>
                <div className="text-[11px] text-ink-muted leading-snug">
                  {lockedLanguageEntry
                    ? "Auto builds stay on-brand automatically — open Design Studio to remix tokens anytime."
                    : "Lock colors, type, and visual feel once so Auto & Harmony builds stay cohesive."}
                </div>
              </div>
              <ArrowUpRight className="w-4 h-4 text-teal-bright shrink-0 group-hover:translate-x-0.5 transition-transform" />
            </button>

            <button
              type="button"
              onClick={onOpenWizard}
              className="text-left rounded-2xl border border-hairline bg-surface-2/60 hover:bg-surface-2 hover:border-[var(--teal-border)] p-3.5 flex items-center justify-between gap-3 transition-all group"
            >
              <div className="min-w-0 space-y-0.5">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-teal-eyebrow">
                    Step 2 · Build
                  </span>
                  <span className="px-1.5 py-0.2 rounded-full bg-card border border-hairline font-mono text-[9.5px] text-ink-muted">
                    Guided or Auto
                  </span>
                </div>
                <div className="text-xs font-semibold text-ink">
                  Start Building with Harmony Squads
                </div>
                <div className="text-[11px] text-ink-muted leading-snug">
                  Pair parallel git worktrees with Canvas Design Gate, Auto On-Brand, or Fresh Direction.
                </div>
              </div>
              <ArrowUpRight className="w-4 h-4 text-teal-bright shrink-0 group-hover:translate-x-0.5 transition-transform" />
            </button>
          </div>

          {/* Starter Flow Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => onGoToTab("chat")}
              className="text-left rounded-2xl border border-hairline bg-surface-2/50 hover:bg-surface-2 hover:border-[var(--teal-border)] p-3.5 space-y-1.5 transition-all group"
            >
              <div className="flex items-center justify-between">
                <MessageSquare className="w-4 h-4 text-teal-bright" />
                <ArrowUpRight className="w-3.5 h-3.5 text-ink-faint group-hover:text-teal-bright transition-colors" />
              </div>
              <div className="text-xs font-semibold text-ink">Local AI Chat</div>
              <div className="text-[11px] text-ink-muted leading-snug">
                {reachableModels > 0
                  ? `${reachableModels} local model endpoint${reachableModels === 1 ? "" : "s"} ready`
                  : "Private chat with Design Canvas handoff"}
              </div>
            </button>

            <button
              type="button"
              onClick={() => onOpenDesignSession({ kind: "ui" })}
              className="text-left rounded-2xl border border-hairline bg-surface-2/50 hover:bg-surface-2 hover:border-[var(--teal-border)] p-3.5 space-y-1.5 transition-all group"
            >
              <div className="flex items-center justify-between">
                <Palette className="w-4 h-4 text-teal-bright" />
                <ArrowUpRight className="w-3.5 h-3.5 text-ink-faint group-hover:text-teal-bright transition-colors" />
              </div>
              <div className="text-xs font-semibold text-ink">2D &amp; 3D Design Studio</div>
              <div className="text-[11px] text-ink-muted leading-snug">
                Infinite canvas for UI layouts &amp; Three.js scenes
              </div>
            </button>

            <button
              type="button"
              onClick={() => onGoToTab("models")}
              className="text-left rounded-2xl border border-hairline bg-surface-2/50 hover:bg-surface-2 hover:border-[var(--teal-border)] p-3.5 space-y-1.5 transition-all group"
            >
              <div className="flex items-center justify-between">
                <Cpu className="w-4 h-4 text-teal-bright" />
                <ArrowUpRight className="w-3.5 h-3.5 text-ink-faint group-hover:text-teal-bright transition-colors" />
              </div>
              <div className="text-xs font-semibold text-ink">Local Models &amp; Runtime</div>
              <div className="text-[11px] text-ink-muted leading-snug">
                {llama?.running
                  ? `Running ${llama.repo || "local GGUF"}`
                  : "1-click llama.cpp runtime & GGUF library"}
              </div>
            </button>

            <button
              type="button"
              onClick={onOpenBaseModal}
              className="text-left rounded-2xl border border-hairline bg-surface-2/50 hover:bg-surface-2 hover:border-[var(--teal-border)] p-3.5 space-y-1.5 transition-all group"
            >
              <div className="flex items-center justify-between">
                <Cloud className="w-4 h-4 text-teal-bright" />
                <ArrowUpRight className="w-3.5 h-3.5 text-ink-faint group-hover:text-teal-bright transition-colors" />
              </div>
              <div className="text-xs font-semibold text-ink">
                {connectedBase ? `Base · ${connectedBase.workspace}` : "Optional Oalo Base"}
              </div>
              <div className="text-[11px] text-ink-muted leading-snug">
                {connectedBase
                  ? "Hosted models, Knowledge Graphs & live deploy"
                  : "Optional cloud hosting, Sync DB & bots"}
              </div>
            </button>
          </div>
        </div>

        {/* Tracked Apps & Locked Designs */}
        <div className="grid grid-cols-1 lg:grid-cols-[1.25fr_1fr] gap-5">
          <section className="rounded-2xl border border-hairline bg-card/80 p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FolderGit2 className="w-4 h-4 text-teal-eyebrow" />
                <h2 className="text-xs font-mono uppercase tracking-[0.08em] text-ink-secondary">
                  Apps &amp; Harmony Workspaces
                </h2>
              </div>
              <button
                type="button"
                onClick={() => onGoToTab("workbench")}
                className="text-[11px] font-mono text-teal-eyebrow hover:underline"
              >
                Open Workbench →
              </button>
            </div>

            {projects.length === 0 ? (
              <div className="rounded-xl border border-dashed border-hairline p-5 text-center space-y-2">
                <div className="text-xs text-ink-secondary">No local repositories tracked yet.</div>
                <p className="text-[11px] text-ink-muted">
                  Launch the Start Building Wizard to pick a folder, attach a Design Studio
                  contract, and run parallel Harmony squads.
                </p>
                <button
                  type="button"
                  onClick={onOpenWizard}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[var(--teal-soft)] border border-[var(--teal-border)] text-[11px] font-medium text-teal-eyebrow hover:bg-surface-2"
                >
                  <Wand2 className="w-3 h-3" />
                  Launch Wizard
                </button>
              </div>
            ) : (
              <div className="space-y-2">
                {projects.slice(0, 6).map((p) => {
                  const fp = fingerprints[p.id];
                  const appDesign = designs.find((d) => d.project_id === p.id);
                  const appThreads = threads.filter((t) => t.project_id === p.id).length;
                  return (
                    <div
                      key={p.id}
                      className="rounded-xl border border-hairline bg-surface-2/40 hover:border-hairline-strong p-3 flex flex-wrap items-center justify-between gap-2.5 transition-colors"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-semibold text-ink truncate">{p.name}</span>
                          {fp?.has_design_system && (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded bg-[var(--status-ok-bg)] border border-[var(--status-ok-border)] font-mono text-[9.5px] text-ok">
                              <CheckCircle2 className="w-2.5 h-2.5" />
                              {fp.design_system_name || "Design locked"}
                            </span>
                          )}
                        </div>
                        <div className="text-[10.5px] font-mono text-ink-muted truncate mt-0.5">
                          {fp?.branch || p.default_branch} · {appThreads} thread
                          {appThreads === 1 ? "" : "s"}
                          {fp?.has_harmony ? " · Harmony ready" : ""}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() =>
                            onOpenDesignSession({
                              sessionId: appDesign?.id,
                              projectId: p.id,
                              kind: appDesign?.canvas_kind === "scene3d" ? "scene3d" : "ui",
                            })
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-card hover:bg-surface-2 border border-hairline text-[11px] text-ink-secondary hover:text-ink"
                          title={
                            appDesign
                              ? `Open logged canvas "${appDesign.title}" in Design Studio`
                              : `Explore designs for ${p.name}`
                          }
                        >
                          <Palette className="w-3 h-3 text-teal-eyebrow" />
                          {appDesign ? "Design Canvas" : "Design"}
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenHarmonyProject(p.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[var(--teal-soft)] hover:bg-mint border border-[var(--teal-border)] text-[11px] font-medium text-teal-eyebrow hover:text-mint-ink transition-colors"
                        >
                          <Layers className="w-3 h-3" />
                          Harmony
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Recent Design Canvases & Chats */}
          <div className="space-y-5">
            <section className="rounded-2xl border border-hairline bg-card/80 p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Palette className="w-4 h-4 text-teal-eyebrow" />
                  <h2 className="text-xs font-mono uppercase tracking-[0.08em] text-ink-secondary">
                    Recent Design Canvases
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => onOpenDesignSession({ kind: "scene3d" })}
                  className="inline-flex items-center gap-1 text-[11px] font-mono text-teal-eyebrow hover:underline"
                >
                  <Box className="w-3 h-3" />
                  + 3D Scene
                </button>
              </div>

              {designs.length === 0 ? (
                <div className="text-[11.5px] text-ink-muted leading-relaxed">
                  Canvases you explore — plus any design decisions auto-logged by Harmony — appear
                  here so you can fork variations anytime.
                </div>
              ) : (
                <div className="space-y-1.5">
                  {designs.slice(0, 4).map((d) => (
                    <button
                      key={d.id}
                      type="button"
                      onClick={() =>
                        onOpenDesignSession({
                          sessionId: d.id,
                          projectId: d.project_id,
                          kind: d.canvas_kind === "scene3d" ? "scene3d" : "ui",
                        })
                      }
                      className="w-full text-left rounded-xl border border-hairline bg-surface-2/40 hover:bg-surface-2 hover:border-[var(--teal-border)] px-3 py-2 flex items-center justify-between gap-2 transition-colors"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-ink truncate">{d.title}</div>
                        <div className="text-[10px] font-mono text-ink-muted">
                          {d.canvas_kind === "scene3d" ? "3D Scene" : "2D UI"} · {d.artboard_count}{" "}
                          variation{d.artboard_count === 1 ? "" : "s"}
                          {d.locked_artboard_id ? " · locked" : ""}
                        </div>
                      </div>
                      <ArrowUpRight className="w-3.5 h-3.5 text-ink-faint shrink-0" />
                    </button>
                  ))}
                </div>
              )}
            </section>

            <section className="rounded-2xl border border-hairline bg-card/80 p-5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <GitBranch className="w-4 h-4 text-teal-eyebrow" />
                  <h2 className="text-xs font-mono uppercase tracking-[0.08em] text-ink-secondary">
                    Local Environment
                  </h2>
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5 text-[10.5px] font-mono">
                <span className="px-2 py-0.5 rounded-full bg-code border border-hairline text-ink-secondary">
                  {chats.length} saved chat{chats.length === 1 ? "" : "s"}
                </span>
                <span className="px-2 py-0.5 rounded-full bg-code border border-hairline text-ink-secondary">
                  {threads.length} worktree thread{threads.length === 1 ? "" : "s"}
                </span>
                <span className="px-2 py-0.5 rounded-full bg-code border border-hairline text-ink-secondary">
                  {installedClis.length > 0
                    ? `CLIs: ${installedClis.map((c) => c.id).join(", ")}`
                    : "Local runtime mode"}
                </span>
              </div>
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}
