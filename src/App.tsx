import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  Cloud,
  Cpu,
  GitBranch,
  Home,
  MessageSquare,
  Moon,
  Palette,
  PanelLeft,
  Power,
  Radio,
  RefreshCw,
  Sun,
} from "lucide-react";
import {
  getBaseBridgeStatus,
  getHardwareInfo,
  getKeepInTray,
  getLlamaStatus,
  getLocalEnvironment,
  installOaloCli,
  listBaseModels,
  listProjects,
  scanAllProjects,
  setKeepInTray,
  syncPlatformDocs,
  type BaseBridgeStatus,
  type BaseModelCatalog,
  type HardwareInfo,
  type LocalEnvironment,
  type ManagedLlamaStatus,
  type ProjectRecord,
} from "./lib/tauri";
import {
  analyzeVisualDesignGoal,
  type AssistantActionCard,
} from "./lib/assistantActions";
import { autoPickAndLogDesign } from "./lib/autoDesign";
import { HomeView } from "./views/HomeView";
import { LocalChatView } from "./views/LocalChatView";
import { ModelsView } from "./views/ModelsView";
import { DesignStudioView } from "./views/DesignStudioView";
import { WorkbenchView } from "./views/WorkbenchView";
import { BaseUpgradeModal } from "./components/BaseUpgradeModal";
import { BaseDataImportModal } from "./components/BaseDataImportModal";
import { StartBuildingWizard, type WizardLaunchAction } from "./components/StartBuildingWizard";

type NavTab = "home" | "chat" | "models" | "design" | "workbench";
type ThemeMode = "dark" | "light";

export function App() {
  const [tab, setTab] = useState<NavTab>("home");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [theme, setTheme] = useState<ThemeMode>(() => {
    const saved = localStorage.getItem("oalo-theme");
    return saved === "light" ? "light" : "dark";
  });
  const [hardware, setHardware] = useState<HardwareInfo | null>(null);
  const [env, setEnv] = useState<LocalEnvironment | null>(null);
  const [llama, setLlama] = useState<ManagedLlamaStatus | null>(null);
  const [bridge, setBridge] = useState<BaseBridgeStatus | null>(null);
  const [keepInTray, setKeepInTrayState] = useState(true);
  const [baseModalOpen, setBaseModalOpen] = useState(false);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardProjects, setWizardProjects] = useState<ProjectRecord[]>([]);
  const [activeBaseUrl, setActiveBaseUrl] = useState<string | null>(() => {
    try {
      return localStorage.getItem("oalo-active-base-url");
    } catch {
      return null;
    }
  });
  const [baseModels, setBaseModels] = useState<BaseModelCatalog | null>(null);
  const [designSeed, setDesignSeed] = useState<{
    sessionId?: string;
    projectId?: string | null;
    kind?: "ui" | "scene3d";
    prompt?: string;
    layer?: "all" | "lighting" | "environment" | "materials" | "entities";
    suggestions?: string[];
    source?: "chat" | "harmony";
    returnPrompt?: string;
  } | null>(null);
  const [workbenchIntent, setWorkbenchIntent] = useState<{
    projectId?: string | null;
    mode: "thread" | "harmony";
    title?: string;
    prompt?: string;
  } | null>(null);
  const [installingCli, setInstallingCli] = useState(false);
  const [cliInstallMsg, setCliInstallMsg] = useState<string | null>(null);
  const [enginePopoverOpen, setEnginePopoverOpen] = useState(false);
  const enginePopoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.remove("dark", "light");
    root.classList.add(theme);
    localStorage.setItem("oalo-theme", theme);
  }, [theme]);

  const refreshAll = useCallback(async () => {
    try {
      const [e, l, b] = await Promise.all([
        getLocalEnvironment(),
        getLlamaStatus(),
        getBaseBridgeStatus(),
      ]);
      setEnv(e);
      setLlama(l);
      setBridge(b);
    } catch {}
  }, []);

  useEffect(() => {
    getHardwareInfo().then(setHardware).catch(() => {});
    getKeepInTray().then(setKeepInTrayState).catch(() => {});
    refreshAll();
    const id = setInterval(refreshAll, 4000);
    return () => clearInterval(id);
  }, [refreshAll]);

  // Global macOS-native keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      if (e.key === "b" || e.key === "B") {
        e.preventDefault();
        setSidebarOpen((v) => !v);
      } else if (e.key === "0") {
        e.preventDefault();
        setTab("home");
      } else if (e.key === "1") {
        e.preventDefault();
        setTab("chat");
      } else if (e.key === "2") {
        e.preventDefault();
        setTab("models");
      } else if (e.key === "3") {
        e.preventDefault();
        setTab("design");
      } else if (e.key === "4") {
        e.preventDefault();
        setTab("workbench");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Close engine popover on outside click
  useEffect(() => {
    if (!enginePopoverOpen) return;
    const onClick = (e: MouseEvent) => {
      if (enginePopoverRef.current && !enginePopoverRef.current.contains(e.target as Node)) {
        setEnginePopoverOpen(false);
      }
    };
    window.addEventListener("mousedown", onClick);
    return () => window.removeEventListener("mousedown", onClick);
  }, [enginePopoverOpen]);

  const toggleTray = async () => {
    const next = !keepInTray;
    setKeepInTrayState(next);
    try {
      await setKeepInTray(next);
    } catch {}
  };

  const handleInstallOaloCli = async () => {
    setInstallingCli(true);
    setCliInstallMsg(null);
    try {
      await installOaloCli();
      setCliInstallMsg("Installed @oalo-ai/cli");
      await refreshAll();
    } catch (e) {
      setCliInstallMsg(String(e).slice(0, 120));
    } finally {
      setInstallingCli(false);
    }
  };

  const handleAssistantAction = useCallback(
    (action: AssistantActionCard, projectId: string | null) => {
      if (action.type === "open_design") {
        setDesignSeed({
          projectId,
          kind: action.kind || "ui",
          prompt: action.prompt || action.title,
          suggestions: action.suggestions,
          source: "chat",
        });
        setTab("design");
      } else if (action.type === "branch_3d") {
        setDesignSeed({
          projectId,
          kind: "scene3d",
          prompt: action.prompt || action.title,
          layer: action.layer || "all",
          suggestions: action.suggestions,
          source: "chat",
        });
        setTab("design");
      } else if (action.type === "start_thread") {
        setWorkbenchIntent({
          projectId,
          mode: "thread",
          title: action.title,
          prompt: action.prompt || action.title,
        });
        setTab("workbench");
      } else if (action.type === "plan_harmony") {
        const basePrompt = action.prompt || action.title;
        if (action.designMode === "canvas") {
          const analysis = analyzeVisualDesignGoal(basePrompt);
          setDesignSeed({
            projectId,
            kind: analysis.isVisual ? analysis.kind : "ui",
            prompt: basePrompt,
            suggestions: analysis.suggestions.length > 0 ? analysis.suggestions : action.suggestions,
            source: "harmony",
            returnPrompt: basePrompt,
          });
          setTab("design");
          return;
        }
        if (action.designMode === "auto_on_brand" || action.designMode === "auto_fresh") {
          void (async () => {
            try {
              const [projs, fps] = await Promise.all([
                listProjects().catch(() => [] as ProjectRecord[]),
                scanAllProjects().catch(() => []),
              ]);
              const target =
                projs.find((p) => p.id === projectId) || projs[0] || null;
              if (target) {
                const fp = fps.find((f) => f.project_id === target.id);
                const existingName = fp?.has_design_system
                  ? fp.design_system_name || "Locked Design Language"
                  : null;
                const autoRes = await autoPickAndLogDesign(target, basePrompt, {
                  languageMode: action.designMode === "auto_fresh" ? "fresh" : "follow",
                  existingDesignSystemName: existingName,
                });
                setWorkbenchIntent({
                  projectId: target.id,
                  mode: "harmony",
                  title: action.title,
                  prompt: `${basePrompt}\n\n${autoRes.promptDirective}`,
                });
                setTab("workbench");
                return;
              }
            } catch {
              // Fall through to opening Harmony directly
            }
            setWorkbenchIntent({
              projectId,
              mode: "harmony",
              title: action.title,
              prompt: basePrompt,
            });
            setTab("workbench");
          })();
          return;
        }
        setWorkbenchIntent({
          projectId,
          mode: "harmony",
          title: action.title,
          prompt: basePrompt,
        });
        setTab("workbench");
      } else if (action.type === "open_base") {
        setBaseModalOpen(true);
      }
    },
    [],
  );

  const openStartWizard = useCallback(() => {
    listProjects()
      .then(setWizardProjects)
      .catch(() => {});
    setWizardOpen(true);
  }, []);

  const handleWizardLaunch = useCallback((action: WizardLaunchAction) => {
    if (action.mode === "design_handoff") {
      setDesignSeed({
        projectId: action.projectId,
        kind: action.designKind || "ui",
        prompt: action.prompt,
        suggestions: action.suggestions,
        source: "harmony",
        returnPrompt: action.prompt,
      });
      setTab("design");
    } else {
      setWorkbenchIntent({
        projectId: action.projectId,
        mode: "harmony",
        prompt: action.prompt,
      });
      setTab("workbench");
    }
  }, []);

  const oaloCli = (env?.clis || []).find((c) => c.id === "oalo") || null;

  const connectedBases = env?.connected_bases || [];
  const connectedBase =
    connectedBases.find((b) => b.server_url === activeBaseUrl) || connectedBases[0] || null;
  const handleSelectBase = (serverUrl: string) => {
    setActiveBaseUrl(serverUrl);
    try {
      localStorage.setItem("oalo-active-base-url", serverUrl);
    } catch {}
  };

  useEffect(() => {
    if (!connectedBase?.reachable || !connectedBase.has_cli_token) {
      setBaseModels(null);
      return;
    }
    let cancelled = false;
    listBaseModels(connectedBase.server_url)
      .then((cat) => {
        if (!cancelled) setBaseModels(cat);
      })
      .catch(() => {
        if (!cancelled) setBaseModels(null);
      });
    // Quietly refresh version-matched platform docs cache (~/.oalo/desktop/platform-docs.json)
    syncPlatformDocs(connectedBase.server_url).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [connectedBase?.server_url, connectedBase?.reachable, connectedBase?.has_cli_token]);

  const reachableServers = (env?.servers || []).filter((s) => s.reachable);
  const activeServersCount = reachableServers.length;
  const hasBaseModels = Boolean(baseModels && baseModels.models.length > 0);
  const engineReady = activeServersCount > 0 || Boolean(llama?.ready) || hasBaseModels;

  const defaultBaseModelLabel =
    baseModels?.models.find((m) => m.is_default)?.short_label ||
    baseModels?.models[0]?.short_label ||
    "Base AI";

  const engineLabel = llama?.running
    ? llama.ready
      ? `${(llama.repo || "GGUF").split("/").pop()?.slice(0, 18)} · Ready`
      : "Loading GGUF…"
    : activeServersCount > 0
      ? `${reachableServers[0].name} · ${reachableServers[0].models.length} model${reachableServers[0].models.length === 1 ? "" : "s"}`
      : hasBaseModels
        ? `Base · ${defaultBaseModelLabel}`
        : "Local offline";

  const handleTitlebarMouseDown = (e: ReactMouseEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, a, input, select, textarea, nav, [role='button']")) return;
    try {
      if (e.detail === 2) {
        void getCurrentWindow().toggleMaximize();
      } else {
        void getCurrentWindow().startDragging();
      }
    } catch {
      // Running in browser preview outside Tauri
    }
  };

  return (
    <div className="h-screen w-screen flex flex-col bg-window text-ink-body overflow-hidden">
      {/* Unified 44px Translucent Native Titlebar */}
      <header
        data-tauri-drag-region
        onMouseDown={handleTitlebarMouseDown}
        className="h-11 shrink-0 border-b border-hairline bg-[var(--bg-chrome-glass)] backdrop-blur-xl px-4 flex items-center justify-between gap-3 select-none relative z-30"
      >
        {/* Left: Space for macOS Overlay Traffic Lights + Sidebar Toggle + Fraunces Brand */}
        <div className="flex items-center gap-2.5 pl-[66px]" data-tauri-drag-region>
          <button
            onClick={() => setSidebarOpen((v) => !v)}
            className="w-7 h-7 rounded-lg flex items-center justify-center text-ink-muted hover:text-ink hover:bg-surface-2 transition-colors"
            title="Toggle sidebar (⌘B)"
          >
            <PanelLeft className="w-4 h-4" />
          </button>

          <div className="h-3.5 w-px bg-hairline pointer-events-none" />

          <div className="flex items-center gap-2 pointer-events-none">
            <span className="w-4 h-4 rounded-full border-[2.5px] border-teal-bright/90 shadow-[0_0_10px_rgba(20,184,166,0.35)] shrink-0" />
            <span className="font-serif text-[16.5px] font-medium tracking-[-0.03em] text-ink">
              Oalo
            </span>
          </div>
        </div>

        {/* Center: Pill Mode Switcher */}
        <nav className="flex items-center gap-0.5 bg-code/90 p-[3px] rounded-full border border-hairline">
          {(
            [
              { id: "home", label: "Home", Icon: Home, shortcut: "⌘0" },
              { id: "chat", label: "Chat", Icon: MessageSquare, shortcut: "⌘1" },
              { id: "models", label: "Models", Icon: Cpu, shortcut: "⌘2" },
              { id: "design", label: "Design", Icon: Palette, shortcut: "⌘3" },
              { id: "workbench", label: "Harmony & Code", Icon: GitBranch, shortcut: "⌘4" },
            ] as const
          ).map(({ id, label, Icon, shortcut }) => {
            const active = tab === id;
            return (
              <button
                key={id}
                onClick={() => setTab(id)}
                title={`${label} (${shortcut})`}
                className={`inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full text-[12px] font-medium transition-all ${
                  active
                    ? "bg-surface-3 text-ink shadow-[inset_0_1px_0_var(--border-specular)]"
                    : "text-ink-muted hover:text-ink"
                }`}
              >
                <Icon
                  className={`w-3.5 h-3.5 ${active ? "text-teal-bright" : "opacity-75"}`}
                />
                <span>{label}</span>
                {id === "models" && llama?.running && (
                  <span className="w-1.5 h-1.5 rounded-full bg-teal-bright animate-pulse" />
                )}
              </button>
            );
          })}
        </nav>

        {/* Right: Engine Telemetry Pill, Theme Toggle & Oalo Base Pill */}
        <div className="flex items-center gap-2">
          <div className="relative" ref={enginePopoverRef}>
            <button
              onClick={() => setEnginePopoverOpen((v) => !v)}
              className="h-7 inline-flex items-center gap-2 px-2.5 rounded-full bg-code/85 hover:bg-surface-2 border border-hairline text-[11px] font-mono tabular-nums text-ink-secondary transition-colors"
              title="Local inference status & tray settings"
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  engineReady
                    ? "bg-teal-bright shadow-[0_0_8px_rgba(20,184,166,0.75)]"
                    : llama?.running
                      ? "bg-warn animate-pulse"
                      : "bg-ink-faint"
                }`}
              />
              <span className="max-w-[160px] truncate">{engineLabel}</span>
            </button>

            {enginePopoverOpen && (
              <div className="absolute right-0 mt-2 w-72 rounded-2xl bg-card/95 backdrop-blur-2xl border border-hairline-strong shadow-[var(--shadow-popover)] p-3.5 space-y-3 oalo-fade-in z-50">
                <div className="flex items-center justify-between">
                  <span className="text-[10.5px] font-mono uppercase tracking-[0.08em] text-teal-eyebrow">
                    Local Compute
                  </span>
                  <button
                    onClick={refreshAll}
                    className="inline-flex items-center gap-1 text-[11px] text-ink-muted hover:text-ink"
                  >
                    <RefreshCw className="w-3 h-3" />
                    Scan
                  </button>
                </div>

                {hardware && (
                  <div className="text-[11px] font-mono text-ink-secondary bg-code rounded-lg px-2.5 py-2 border border-hairline">
                    <div className="text-ink font-medium">{hardware.accelerator}</div>
                    <div className="text-ink-muted mt-0.5">
                      {hardware.total_ram_gb} GB RAM · {hardware.recommended_quant} fit
                    </div>
                  </div>
                )}

                <div className="space-y-1">
                  {(env?.servers || []).map((s) => (
                    <div
                      key={s.id}
                      className="flex items-center justify-between text-[11.5px] px-2 py-1 rounded-lg bg-surface-2/40"
                    >
                      <span className="text-ink-body">{s.name}</span>
                      <span
                        className={`font-mono text-[10.5px] ${
                          s.reachable ? "text-ok" : "text-ink-faint"
                        }`}
                      >
                        {s.reachable ? `${s.models.length} ready` : "idle"}
                      </span>
                    </div>
                  ))}
                </div>

                <div className="pt-2 border-t border-hairline flex items-center justify-between gap-2">
                  <div className="text-[11px] font-mono text-ink-secondary">
                    oalo CLI:{" "}
                    <span className={oaloCli?.installed ? "text-ok" : "text-ink-muted"}>
                      {oaloCli?.installed ? "ready" : "not installed"}
                    </span>
                  </div>
                  <button
                    onClick={handleInstallOaloCli}
                    disabled={installingCli}
                    className="px-2 py-0.5 rounded-md bg-surface-2 hover:bg-surface-3 border border-hairline text-[10.5px] text-ink font-medium disabled:opacity-50"
                  >
                    {installingCli ? "Installing…" : oaloCli?.installed ? "Update" : "Install CLI"}
                  </button>
                </div>
                {cliInstallMsg && (
                  <div className="text-[10.5px] font-mono text-teal-eyebrow break-words">
                    {cliInstallMsg}
                  </div>
                )}

                <div className="pt-2 border-t border-hairline flex items-center justify-between">
                  <div className="flex items-center gap-1.5 text-[11.5px] text-ink-secondary">
                    <Power className="w-3.5 h-3.5 text-teal-eyebrow" />
                    Keep alive in menu bar
                  </div>
                  <button
                    onClick={toggleTray}
                    className={`w-9 h-5 rounded-full transition-colors relative ${
                      keepInTray ? "bg-teal-brand" : "bg-surface-3"
                    }`}
                  >
                    <span
                      className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-transform ${
                        keepInTray ? "left-[18px]" : "left-0.5"
                      }`}
                    />
                  </button>
                </div>
              </div>
            )}
          </div>

          <button
            onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
            className="w-7 h-7 rounded-full flex items-center justify-center text-ink-muted hover:text-ink hover:bg-surface-2 border border-transparent hover:border-hairline transition-colors"
            title={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
          >
            {theme === "dark" ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
          </button>

          <button
            onClick={() => setBaseModalOpen(true)}
            title={
              connectedBase
                ? `${connectedBase.server_url} (${connectedBase.reachable ? "online" : "offline"})`
                : "Connect or create your private Oalo Base"
            }
            className={`h-7 inline-flex items-center gap-1.5 px-3 rounded-full border text-[11.5px] font-medium transition-all ${
              connectedBase
                ? "bg-[var(--teal-soft)] border-[var(--teal-border)] text-teal-eyebrow hover:border-teal-bright"
                : "bg-transparent hover:bg-surface-2 border-hairline text-ink-secondary hover:text-ink"
            }`}
          >
            {bridge?.running ? (
              <Radio className="w-3.5 h-3.5 text-teal-bright animate-pulse" />
            ) : connectedBase ? (
              <span
                className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                  connectedBase.reachable
                    ? "bg-ok shadow-[0_0_8px_rgba(34,197,94,0.7)]"
                    : "bg-ink-faint"
                }`}
              />
            ) : (
              <Cloud className="w-3.5 h-3.5" />
            )}
            <span>{connectedBase ? connectedBase.workspace : "Oalo Base"}</span>
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 min-h-0 overflow-hidden bg-canvas">
        {tab === "home" && (
          <HomeView
            servers={env?.servers || []}
            llama={llama}
            clis={env?.clis || []}
            connectedBase={connectedBase}
            onOpenWizard={openStartWizard}
            onGoToTab={(next) => setTab(next)}
            onOpenDesignSession={(opts) => {
              setDesignSeed({
                sessionId: opts.sessionId,
                projectId: opts.projectId,
                kind: opts.kind,
              });
              setTab("design");
            }}
            onOpenHarmonyProject={(projectId) => {
              setWorkbenchIntent({ projectId, mode: "harmony" });
              setTab("workbench");
            }}
            onOpenBaseModal={() => setBaseModalOpen(true)}
          />
        )}
        {tab === "chat" && (
          <LocalChatView
            sidebarOpen={sidebarOpen}
            servers={env?.servers || []}
            llama={llama}
            hardware={hardware}
            hasBase={Boolean(connectedBase)}
            connectedBases={connectedBase ? [connectedBase] : []}
            baseModels={baseModels}
            onRefreshEnv={refreshAll}
            onGoToModels={() => setTab("models")}
            onOpenBaseModal={() => setBaseModalOpen(true)}
            onOpenImportModal={() => setImportModalOpen(true)}
            onExecuteAction={handleAssistantAction}
          />
        )}
        {tab === "models" && (
          <ModelsView
            hardware={hardware}
            llama={llama}
            onLlamaChanged={refreshAll}
            onSwitchToChat={() => setTab("chat")}
          />
        )}
        {tab === "design" && (
          <DesignStudioView
            sidebarOpen={sidebarOpen}
            servers={env?.servers || []}
            llama={llama}
            clis={env?.clis || []}
            hasBase={Boolean(connectedBase)}
            baseModels={baseModels}
            initialSeed={designSeed}
            onConsumeInitialSeed={() => setDesignSeed(null)}
            onReturnFromHandoff={(ret) => {
              if (ret.source === "harmony") {
                setWorkbenchIntent({
                  projectId: ret.projectId,
                  mode: "harmony",
                  prompt: ret.prompt,
                });
                setTab("workbench");
              } else {
                setTab("chat");
              }
            }}
            onOpenBaseModal={() => setBaseModalOpen(true)}
            onGoToModels={() => setTab("models")}
          />
        )}
        {tab === "workbench" && (
          <WorkbenchView
            sidebarOpen={sidebarOpen}
            clis={env?.clis || []}
            servers={env?.servers || []}
            llama={llama}
            hasBase={Boolean(connectedBase)}
            activeBase={connectedBase}
            baseModels={baseModels}
            initialIntent={workbenchIntent}
            onConsumeInitialIntent={() => setWorkbenchIntent(null)}
            onOpenBaseModal={() => setBaseModalOpen(true)}
            onOpenDesignForProject={(projectId, handoff) => {
              setDesignSeed({
                projectId,
                sessionId: handoff?.sessionId,
                kind: handoff?.kind || "ui",
                prompt: handoff?.prompt,
                suggestions: handoff?.suggestions,
                source: handoff?.source,
                returnPrompt: handoff?.returnPrompt,
              });
              setTab("design");
            }}
          />
        )}
      </main>

      <BaseUpgradeModal
        open={baseModalOpen}
        onClose={() => setBaseModalOpen(false)}
        bases={connectedBases}
        activeBase={connectedBase}
        onSelectBase={handleSelectBase}
        bridge={bridge}
        oaloCliInstalled={Boolean(oaloCli?.installed)}
        onBridgeChanged={refreshAll}
        onOpenImportModal={() => {
          setBaseModalOpen(false);
          setImportModalOpen(true);
        }}
      />

      <BaseDataImportModal
        open={importModalOpen}
        onClose={() => setImportModalOpen(false)}
        activeBase={connectedBase}
        baseModels={baseModels}
        servers={env?.servers || []}
        llama={llama}
        onOpenBaseModal={() => setBaseModalOpen(true)}
      />

      <StartBuildingWizard
        open={wizardOpen}
        projects={wizardProjects}
        servers={env?.servers || []}
        llama={llama}
        clis={env?.clis || []}
        baseModels={baseModels}
        onClose={() => setWizardOpen(false)}
        onProjectAdded={(p) =>
          setWizardProjects((prev) => (prev.some((x) => x.id === p.id) ? prev : [p, ...prev]))
        }
        onLaunch={handleWizardLaunch}
      />
    </div>
  );
}
export default App;
