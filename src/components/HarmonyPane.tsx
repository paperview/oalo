import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowUpRight,
  BookOpenCheck,
  CheckCircle2,
  Cpu,
  Eye,
  FilePenLine,
  GitBranch,
  GitCommitHorizontal,
  GitMerge,
  Layers,
  ListTree,
  Lock,
  Palette,
  Play,
  RefreshCw,
  Rocket,
  RotateCcw,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Square,
  Terminal,
  Users,
  Workflow,
} from "lucide-react";
import {
  approveHarmony,
  createListenerScope,
  deployRepoToBase,
  distillHarmonyHarness,
  getHarmonyBoard,
  getHarmonySquad,
  initHarmonyRepo,
  listDesignSessions,
  loadDesignSession,
  listHarmonySkills,
  onHarmonyExit,
  onHarmonyLog,
  planHarmony,
  retryHarmony,
  saveHarmonySquad,
  setHarmonyTaskModel,
  startHarmonyWorkers,
  stopHarmony,
  type BaseModelCatalog,
  type DesignCanvasSession,
  type DesignSessionSummary,
  type HarmonyBoardState,
  type HarmonySkillInfo,
  type HarmonySquadConfig,
  type HarmonyTaskRow,
  type LocalCliTool,
  type LocalServerInfo,
  type ManagedLlamaStatus,
  type ProjectRecord,
  type SquadMemberSpec,
} from "../lib/tauri";
import { analyzeVisualDesignGoal, type VisualDesignAnalysis } from "../lib/assistantActions";
import { autoPickAndLogDesign } from "../lib/autoDesign";

interface HarmonyPaneProps {
  project: ProjectRecord;
  servers: LocalServerInfo[];
  llama: ManagedLlamaStatus | null;
  clis: LocalCliTool[];
  baseModels?: BaseModelCatalog | null;
  defaultVerifyCmd?: string | null;
  hasDesignSystem?: boolean;
  designSystemName?: string | null;
  designSwatches?: string[];
  seedPrompt?: string | null;
  onConsumeSeedPrompt?: () => void;
  hasBase: boolean;
  onOpenBaseModal: () => void;
  onOpenDesignHandoff?: (handoff: {
    sessionId?: string;
    kind: "ui" | "scene3d";
    prompt: string;
    suggestions: string[];
    source: "harmony";
    returnPrompt: string;
  }) => void;
}

interface LocalModelOption {
  value: string;
  label: string;
  serverName: string;
  baseUrl: string;
  model: string;
}

function encodeSquadValue(spec: SquadMemberSpec): string {
  if (spec.kind === "none") return "none";
  if (spec.kind === "local" && spec.base_url && spec.model) {
    return `local|${spec.base_url}|${spec.model}`;
  }
  return `cli:${spec.provider || "claude"}`;
}

function decodeSquadValue(val: string, localOpts: LocalModelOption[]): SquadMemberSpec {
  if (val === "none") {
    return { kind: "none", provider: "none", base_url: null, model: null };
  }
  if (val.startsWith("local|")) {
    const [, baseUrl, ...rest] = val.split("|");
    const model = rest.join("|");
    const match = localOpts.find((o) => o.value === val);
    return {
      kind: "local",
      provider: match?.serverName || "Local Model",
      base_url: baseUrl || "http://127.0.0.1:8080/v1",
      model,
    };
  }
  const prov = val.replace(/^cli:/, "") || "claude";
  return { kind: "cli", provider: prov, base_url: null, model: null };
}

function shortTaskModelLabel(raw: string | null | undefined): string | null {
  if (!raw) return null;
  if (raw.startsWith("local|")) {
    const parts = raw.split("|");
    return parts[2] || "local";
  }
  if (raw.startsWith("cli:")) {
    return raw.slice(4);
  }
  return raw.split("/").pop() || raw;
}

function computeWaveDepths(tasks: HarmonyTaskRow[]): Map<number, number> {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const memo = new Map<number, number>();
  const visiting = new Set<number>();

  const depth = (id: number): number => {
    if (memo.has(id)) return memo.get(id)!;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const t = byId.get(id);
    if (!t || t.waits_on.length === 0) {
      memo.set(id, 0);
      return 0;
    }
    const maxParent = Math.max(...t.waits_on.map((p) => (byId.has(p) ? depth(p) + 1 : 0)));
    memo.set(id, maxParent);
    return maxParent;
  };
  for (const t of tasks) depth(t.id);
  return memo;
}

export function HarmonyPane({
  project,
  servers,
  llama,
  clis,
  baseModels,
  defaultVerifyCmd,
  hasDesignSystem = false,
  designSystemName = null,
  designSwatches = [],
  seedPrompt,
  onConsumeSeedPrompt,
  hasBase,
  onOpenBaseModal,
  onOpenDesignHandoff,
}: HarmonyPaneProps) {
  const [board, setBoard] = useState<HarmonyBoardState | null>(null);
  const [linkedDesigns, setLinkedDesigns] = useState<DesignSessionSummary[]>([]);
  const [primarySessionDetail, setPrimarySessionDetail] = useState<DesignCanvasSession | null>(null);
  const [squad, setSquad] = useState<HarmonySquadConfig>({
    architect: { kind: "cli", provider: "claude", base_url: null, model: null },
    executor: { kind: "cli", provider: "claude", base_url: null, model: null },
    reviewer: { kind: "none", provider: "none", base_url: null, model: null },
    pipeline_mode: "harness_pipeline",
    enforce_owned_paths: true,
    require_verify: true,
    verify_cmd: null,
  });
  const [verifyDraft, setVerifyDraft] = useState("");
  const [availableSkills, setAvailableSkills] = useState<HarmonySkillInfo[]>([]);
  const [distilling, setDistilling] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [workers, setWorkers] = useState(3);
  const [publishToBase, setPublishToBase] = useState(false);
  const [subTab, setSubTab] = useState<"dag" | "events" | "logs">("dag");
  const [logs, setLogs] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [designGate, setDesignGate] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem("oalo-harmony-design-gate");
      return saved === null ? true : saved === "true";
    } catch {
      return true;
    }
  });
  const [pendingDesignGate, setPendingDesignGate] = useState<{
    prompt: string;
    analysis: VisualDesignAnalysis;
  } | null>(null);

  const toggleDesignGate = (checked: boolean) => {
    setDesignGate(checked);
    if (!checked) setPendingDesignGate(null);
    try {
      localStorage.setItem("oalo-harmony-design-gate", String(checked));
    } catch {}
  };

  useEffect(() => {
    let alive = true;
    listDesignSessions()
      .then((sessions) => {
        if (!alive) return;
        const matched = sessions.filter((s) => s.project_id === project.id);
        setLinkedDesigns(matched);
        if (matched[0]?.id) {
          loadDesignSession(matched[0].id)
            .then((full) => {
              if (alive) setPrimarySessionDetail(full);
            })
            .catch(() => {
              if (alive) setPrimarySessionDetail(null);
            });
        } else {
          setPrimarySessionDetail(null);
        }
      })
      .catch(() => {
        if (alive) {
          setLinkedDesigns([]);
          setPrimarySessionDetail(null);
        }
      });
    return () => {
      alive = false;
    };
  }, [project.id, board?.tasks.length, hasDesignSystem]);

  const primaryDesignSession = linkedDesigns[0] || null;
  const resolvedSwatches = useMemo(() => {
    if (designSwatches.length > 0) return designSwatches.slice(0, 5);
    const firstTokens = primarySessionDetail?.artboards?.[0]?.tokens;
    const colors = firstTokens?.colors;
    if (!colors || typeof colors !== "object") return [];
    const hexes: string[] = [];
    for (const v of Object.values(colors)) {
      if (typeof v === "string" && /^#[0-9a-fA-F]{3,8}$/.test(v.trim()) && !hexes.includes(v.trim())) {
        hexes.push(v.trim());
        if (hexes.length >= 5) break;
      }
    }
    return hexes;
  }, [designSwatches, primarySessionDetail]);

  const showDesignOriginNode = hasDesignSystem || linkedDesigns.length > 0;

  const baseModelOptions = useMemo<LocalModelOption[]>(() => {
    if (!baseModels || !baseModels.models?.length || !baseModels.server_url) return [];
    const baseLlmUrl = `${baseModels.server_url.replace(/\/+$/, "")}/api/cli/v1/llm/v1`;
    return baseModels.models.map((m) => ({
      value: `local|${baseLlmUrl}|${m.id}`,
      label: `${m.label}${m.is_default ? " · default" : ""}`,
      serverName: "Oalo Base",
      baseUrl: baseLlmUrl,
      model: m.id,
    }));
  }, [baseModels]);

  const localModels = useMemo<LocalModelOption[]>(() => {
    const out: LocalModelOption[] = [];
    for (const s of servers) {
      if (!s.reachable) continue;
      for (const m of s.models) {
        out.push({
          value: `local|${s.base_url}|${m}`,
          label: `${m} (${s.name})`,
          serverName: s.name,
          baseUrl: s.base_url,
          model: m,
        });
      }
    }
    if (llama?.running && llama.base_url) {
      const m = llama.repo || "local-gguf";
      const val = `local|${llama.base_url}|${m}`;
      if (!out.some((o) => o.baseUrl === llama.base_url)) {
        out.unshift({
          value: val,
          label: `${m} (llama-server)`,
          serverName: "llama-server",
          baseUrl: llama.base_url,
          model: m,
        });
      }
    }
    return out;
  }, [servers, llama]);

  const allModelOptions = useMemo(
    () => [...baseModelOptions, ...localModels],
    [baseModelOptions, localModels],
  );

  const installedCliIds = useMemo(
    () => new Set(clis.filter((c) => c.installed).map((c) => c.id)),
    [clis],
  );

  useEffect(() => {
    getHarmonySquad()
      .then((cfg) => {
        setSquad(cfg);
        setVerifyDraft(cfg.verify_cmd || "");
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (seedPrompt && seedPrompt.trim()) {
      setPrompt(seedPrompt);
      onConsumeSeedPrompt?.();
    }
  }, [seedPrompt, onConsumeSeedPrompt]);

  const refreshBoard = useCallback(async () => {
    try {
      const b = await getHarmonyBoard(project.path);
      setBoard(b);
    } catch {}
  }, [project.path]);

  useEffect(() => {
    refreshBoard();
    const id = setInterval(refreshBoard, 2000);
    return () => clearInterval(id);
  }, [refreshBoard]);

  useEffect(() => {
    const scope = createListenerScope();
    scope.add(
      onHarmonyLog((ev) => {
        if (ev.repo_path !== project.path) return;
        setLogs((prev) => [...prev.slice(-240), ev.line]);
      }),
    );
    scope.add(
      onHarmonyExit((ev) => {
        if (ev.repo_path !== project.path) return;
        setLogs((prev) => [...prev, `[harmony exited ${ev.exit_code}]`]);
        refreshBoard();
      }),
    );
    return () => scope.dispose();
  }, [project.path, refreshBoard]);

  useEffect(() => {
    listHarmonySkills(project.path)
      .then(setAvailableSkills)
      .catch(() => setAvailableSkills([]));
  }, [project.path]);

  const updateSquadRole = async (
    role: "architect" | "executor" | "reviewer",
    encodedVal: string,
  ) => {
    const existingSkills = squad[role].skills || [];
    const next: HarmonySquadConfig = {
      ...squad,
      [role]: {
        ...decodeSquadValue(encodedVal, allModelOptions),
        skills: existingSkills,
      },
    };
    setSquad(next);
    try {
      await saveHarmonySquad(next);
    } catch (e) {
      setError(String(e));
    }
  };

  const addRoleSkill = async (
    role: "architect" | "executor" | "reviewer",
    slug: string,
  ) => {
    const clean = slug.trim();
    if (!clean) return;
    const prev = squad[role].skills || [];
    if (prev.includes(clean)) return;
    const next: HarmonySquadConfig = {
      ...squad,
      [role]: { ...squad[role], skills: [...prev, clean] },
    };
    setSquad(next);
    try {
      await saveHarmonySquad(next);
    } catch (e) {
      setError(String(e));
    }
  };

  const removeRoleSkill = async (
    role: "architect" | "executor" | "reviewer",
    slug: string,
  ) => {
    const prev = squad[role].skills || [];
    const next: HarmonySquadConfig = {
      ...squad,
      [role]: { ...squad[role], skills: prev.filter((s) => s !== slug) },
    };
    setSquad(next);
    try {
      await saveHarmonySquad(next);
    } catch (e) {
      setError(String(e));
    }
  };

  const updateSquadHarness = async (patch: Partial<HarmonySquadConfig>) => {
    const next: HarmonySquadConfig = {
      ...squad,
      ...patch,
    };
    setSquad(next);
    try {
      await saveHarmonySquad(next);
    } catch (e) {
      setError(String(e));
    }
  };

  const handleDistillHarness = async () => {
    if (distilling) return;
    setDistilling(true);
    setError(null);
    try {
      const res = await distillHarmonyHarness(project.path);
      if (res.rules_added.length > 0) {
        setBanner(
          `Distilled ${res.rules_added.length} new guardrail${res.rules_added.length === 1 ? "" : "s"} into .oalo/harness/rules.md (${res.total_rules} total)${res.claude_md_updated ? " & mirrored to CLAUDE.md" : ""}.`,
        );
      } else {
        setBanner(
          `Harness up to date — ${res.total_rules} rule${res.total_rules === 1 ? "" : "s"} in .oalo/harness/rules.md (no new failure signals to add).`,
        );
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setDistilling(false);
    }
  };

  const handleTaskModelChange = async (taskId: number, val: string) => {
    setError(null);
    try {
      await setHarmonyTaskModel(project.path, taskId, val || null);
      refreshBoard();
    } catch (e) {
      setError(String(e));
    }
  };

  const waves = useMemo(() => {
    const tasks = board?.tasks || [];
    const depths = computeWaveDepths(tasks);
    const groups = new Map<number, HarmonyTaskRow[]>();
    for (const t of tasks) {
      const d = depths.get(t.id) || 0;
      const arr = groups.get(d) || [];
      arr.push(t);
      groups.set(d, arr);
    }
    return [...groups.entries()].sort((a, b) => a[0] - b[0]);
  }, [board?.tasks]);

  const tasks = board?.tasks || [];
  const draftCount = tasks.filter((t) => t.state === "draft").length;
  const mergedCount = tasks.filter((t) => t.merge_state === "merged" || t.state === "done").length;
  const problemCount = tasks.filter((t) =>
    ["failed", "needs_human", "blocked"].includes(t.state),
  ).length;
  const hasDistillSignals = tasks.some(
    (t) =>
      t.reopen_count > 0 ||
      Boolean(t.feedback && t.feedback.trim()) ||
      ["failed", "needs_human", "blocked"].includes(t.state),
  );

  const runPlanNow = async (planPrompt: string) => {
    if (!planPrompt.trim() || busy) return;
    setPendingDesignGate(null);
    setBusy(true);
    setError(null);
    const archName =
      squad.architect.kind === "local"
        ? `${squad.architect.model} (local)`
        : squad.architect.provider;
    setBanner(`Drafting multi-agent Harmony DAG via ${archName}…`);
    setSubTab("logs");
    try {
      await planHarmony(project.path, planPrompt.trim());
      setPrompt("");
      refreshBoard();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const handlePlan = async () => {
    const trimmed = prompt.trim();
    if (!trimmed || busy) return;
    if (designGate && onOpenDesignHandoff && !hasDesignSystem) {
      const analysis = analyzeVisualDesignGoal(trimmed);
      if (analysis.isVisual) {
        setPendingDesignGate({ prompt: trimmed, analysis });
        return;
      }
    }
    await runPlanNow(trimmed);
  };

  const handleAutoDesignAndPlan = async (
    goalPrompt: string,
    languageMode: "follow" | "fresh" = "follow",
  ) => {
    if (!goalPrompt.trim() || busy) return;
    setBusy(true);
    setError(null);
    setBanner(
      languageMode === "fresh"
        ? "Auto-selecting fresh visual direction & logging standalone canvas to Design Studio…"
        : hasDesignSystem
          ? `Logging on-brand screen decisions ("${designSystemName || "Locked Design Language"}") to Design Studio…`
          : "Auto-selecting starter Design Language & logging canvas to Design Studio…",
    );
    try {
      const autoRes = await autoPickAndLogDesign(project, goalPrompt.trim(), {
        languageMode,
        existingDesignSystemName: hasDesignSystem
          ? designSystemName || "Locked Design Language"
          : null,
      });
      setPendingDesignGate(null);
      const enriched = `${goalPrompt.trim()}\n\n${autoRes.promptDirective}`;
      setBanner(
        autoRes.createdStarterLanguage
          ? `Logged starter Design Language "${autoRes.winner.title}" (${autoRes.writtenFiles.length} files locked) — drafting Harmony DAG…`
          : `Logged "${autoRes.session.title}" to Design Studio — drafting Harmony DAG…`,
      );
      setSubTab("logs");
      await planHarmony(project.path, enriched);
      setPrompt("");
      refreshBoard();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const triggerDesignFirst = (overridePrompt?: string) => {
    if (!onOpenDesignHandoff) return;
    const basePrompt = (overridePrompt ?? prompt).trim() || `Design visual direction for ${project.name}`;
    const analysis = analyzeVisualDesignGoal(basePrompt);
    const suggestions =
      analysis.suggestions.length > 0
        ? analysis.suggestions
        : [
            `Clean minimal light UI for ${project.name}`,
            `Obsidian dark instrument UI with teal accents for ${project.name}`,
            `Warm editorial canvas layout for ${project.name}`,
          ];
    setPendingDesignGate(null);
    onOpenDesignHandoff({
      kind: analysis.kind,
      prompt: overridePrompt?.trim() || basePrompt,
      suggestions,
      source: "harmony",
      returnPrompt: prompt.trim() || basePrompt,
    });
  };

  const handleApprove = async () => {
    setError(null);
    try {
      const msg = await approveHarmony(project.path);
      setBanner(msg);
      refreshBoard();
    } catch (e) {
      setError(String(e));
    }
  };

  const handleStartWorkers = async () => {
    if (publishToBase && !hasBase) {
      onOpenBaseModal();
      return;
    }
    setError(null);
    const execName =
      squad.executor.kind === "local"
        ? `${squad.executor.model} (local)`
        : squad.executor.provider;
    setBanner(
      publishToBase
        ? `Launching ${workers} local Harmony workers (${execName}) + streaming to Oalo Base…`
        : `Launching ${workers} local Harmony workers (${execName})…`,
    );
    try {
      await startHarmonyWorkers(project.path, workers, publishToBase);
      refreshBoard();
    } catch (e) {
      setError(String(e));
    }
  };

  const handleStop = async () => {
    await stopHarmony(project.path);
    setBanner("Stopped local Harmony workers.");
    refreshBoard();
  };

  const handleRetry = async (taskId?: number | null) => {
    setError(null);
    try {
      const msg = await retryHarmony(project.path, taskId);
      setBanner(`${msg} — restarting squad workers…`);
      await startHarmonyWorkers(project.path, workers, publishToBase);
      refreshBoard();
    } catch (e) {
      setError(String(e));
    }
  };

  const handleInit = async () => {
    setError(null);
    try {
      await initHarmonyRepo(project.path);
      setBanner("Initialized local Harmony board (.oalo/coord.db)");
      refreshBoard();
    } catch (e) {
      setError(String(e));
    }
  };

  const handleDeploy = async () => {
    if (!hasBase) {
      onOpenBaseModal();
      return;
    }
    setError(null);
    setSubTab("logs");
    setBanner("Deploying to Oalo Base via `oalo deploy`…");
    try {
      await deployRepoToBase(project.path);
    } catch (e) {
      setError(String(e));
    }
  };

  const renderRouteOptions = (includeNone = false, includeSquadDefault = false) => (
    <>
      {includeSquadDefault && <option value="">Squad default</option>}
      {includeNone && <option value="none">Disabled (no critic)</option>}
      {baseModelOptions.length > 0 && (
        <optgroup label="Oalo Base Hosted Models (Base Wallet)">
          {baseModelOptions.map((m) => (
            <option key={m.value} value={m.value}>
              {m.label}
            </option>
          ))}
        </optgroup>
      )}
      <optgroup label="Local Models (Free &amp; Offline)">
        {localModels.length === 0 ? (
          <option disabled value="__no_local">
            No local server running (start Ollama or GGUF in Models tab)
          </option>
        ) : (
          localModels.map((m) => (
            <option key={m.value} value={m.value}>
              {m.label}
            </option>
          ))
        )}
      </optgroup>
      <optgroup label="Local Coding CLIs">
        <option value="cli:claude">
          Claude Code {installedCliIds.has("claude") ? "✓" : "(not installed)"}
        </option>
        <option value="cli:codex">
          OpenAI Codex {installedCliIds.has("codex") ? "✓" : "(not installed)"}
        </option>
        <option value="cli:opencode">
          OpenCode {installedCliIds.has("opencode") ? "✓" : "(not installed)"}
        </option>
      </optgroup>
    </>
  );

  return (
    <div className="h-full flex flex-col bg-canvas oalo-horizon min-h-0">
      {/* Top Harmony Action Bar */}
      <div className="px-5 py-3 border-b border-hairline bg-window/80 flex flex-wrap items-center justify-between gap-2 relative z-10">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-teal-bright" />
            <span className="font-serif text-[17px] font-medium tracking-[-0.02em] text-ink">
              Harmony · {project.name}
            </span>
          </div>
          <span className="text-[11px] font-mono tabular-nums text-ok inline-flex items-center gap-1">
            <GitMerge className="w-3 h-3" />
            {mergedCount}/{tasks.length} merged
          </span>
          {board?.running && (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[var(--teal-soft)] border border-[var(--teal-border)] text-teal-eyebrow text-[10.5px] font-mono">
              <span className="w-1.5 h-1.5 rounded-full bg-teal-bright animate-pulse" />
              Running locally
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {draftCount > 0 && (
            <button
              onClick={handleApprove}
              className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-[var(--status-warn-bg)] border border-[var(--status-warn-border)] text-warn text-xs font-semibold"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              Approve Plan ({draftCount})
            </button>
          )}
          {problemCount > 0 && !board?.running && (
            <button
              onClick={() => handleRetry(null)}
              className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-[var(--status-err-bg)] border border-[var(--status-err-border)] text-err text-xs font-medium"
            >
              <RotateCcw className="w-3 h-3" />
              Retry Failed ({problemCount})
            </button>
          )}
          {board?.running ? (
            <button
              onClick={handleStop}
              className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-[var(--status-err-bg)] border border-[var(--status-err-border)] text-err text-xs font-medium"
            >
              <Square className="w-2.5 h-2.5 fill-current" />
              Stop
            </button>
          ) : (
            <button
              onClick={handleStartWorkers}
              disabled={!board?.initialized || tasks.length === 0}
              className="inline-flex items-center gap-1 px-3.5 py-1 rounded-full bg-mint hover:bg-[var(--mint-btn-hover)] disabled:opacity-35 text-mint-ink text-xs font-semibold shadow-[0_4px_14px_rgba(68,216,185,0.25)] transition-all"
            >
              <Play className="w-2.5 h-2.5 fill-current" />
              Start Squad
            </button>
          )}
          {tasks.length > 0 && (
            <button
              onClick={handleDistillHarness}
              disabled={distilling}
              title="Extract failure & review lessons from this board into .oalo/harness/rules.md and CLAUDE.md"
              className={`inline-flex items-center gap-1 px-3 py-1 rounded-full border text-xs font-medium disabled:opacity-50 transition-colors ${
                hasDistillSignals
                  ? "bg-[var(--status-warn-bg)] border-[var(--status-warn-border)] text-warn"
                  : "bg-card hover:bg-surface-2 border-hairline text-ink-secondary hover:text-ink"
              }`}
            >
              <BookOpenCheck className="w-3 h-3" />
              {distilling ? "Distilling…" : "Distill Harness"}
            </button>
          )}
          <button
            onClick={handleDeploy}
            className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-card hover:bg-surface-2 border border-hairline text-ink text-xs font-medium"
            title="Deploy this repo to your Oalo Base"
          >
            <Rocket className="w-3 h-3 text-teal-eyebrow" />
            Deploy to Base
          </button>
          <button
            onClick={refreshBoard}
            className="p-1.5 rounded-lg text-ink-muted hover:text-ink hover:bg-surface-2"
            title="Refresh Harmony board"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Harmony Squad Role Strip */}
      <div className="px-5 py-2.5 border-b border-hairline bg-window/50 grid grid-cols-1 md:grid-cols-3 gap-2.5 relative z-10">
        {[
          {
            role: "architect" as const,
            label: "Architect",
            Icon: Users,
            value: encodeSquadValue(squad.architect),
            includeNone: false,
            title: "Model/CLI that inspects the repo and drafts the multi-agent DAG",
          },
          {
            role: "executor" as const,
            label: "Executors",
            Icon: Cpu,
            value: encodeSquadValue(squad.executor),
            includeNone: false,
            title: "Default local model or CLI for parallel worker tasks",
          },
          {
            role: "reviewer" as const,
            label: "Reviewer",
            Icon: ShieldCheck,
            value: encodeSquadValue(squad.reviewer),
            includeNone: true,
            title: "Optional independent pre-merge critic model/CLI",
          },
        ].map(({ role, label, Icon, value, includeNone, title }) => {
          const roleSkills = squad[role].skills || [];
          const pickable = availableSkills.filter((s) => !roleSkills.includes(s.slug));
          return (
            <div
              key={role}
              className="rounded-xl border border-hairline bg-card px-3 py-2 space-y-1.5"
            >
              <div className="flex items-center justify-between gap-2.5">
                <div className="flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-[0.06em] text-teal-eyebrow shrink-0">
                  <Icon className="w-3.5 h-3.5" />
                  {label}
                </div>
                <select
                  value={value}
                  onChange={(e) => updateSquadRole(role, e.target.value)}
                  className="flex-1 min-w-0 bg-code border border-hairline rounded-lg px-2 py-1 text-[11px] font-mono text-ink focus:outline-none focus:border-teal-bright truncate"
                  title={title}
                >
                  {renderRouteOptions(includeNone, false)}
                </select>
              </div>
              <div className="flex flex-wrap items-center gap-1">
                {roleSkills.map((slug) => (
                  <span
                    key={slug}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-[var(--teal-soft)] border border-[var(--teal-border)] text-[10px] font-mono text-teal-eyebrow"
                  >
                    {slug}
                    <button
                      type="button"
                      onClick={() => removeRoleSkill(role, slug)}
                      className="text-ink-muted hover:text-ink leading-none"
                      title={`Remove skill ${slug}`}
                    >
                      ×
                    </button>
                  </span>
                ))}
                <select
                  value=""
                  onChange={(e) => {
                    if (e.target.value) addRoleSkill(role, e.target.value);
                  }}
                  className="bg-transparent border border-dashed border-hairline hover:border-teal-bright rounded-md px-1.5 py-0.5 text-[10px] font-mono text-ink-muted hover:text-ink focus:outline-none cursor-pointer"
                  title="Attach a repo or global SKILL.md to this role"
                >
                  <option value="">
                    {availableSkills.length > 0 ? "+ skill" : "no skills found"}
                  </option>
                  {pickable.map((sk) => (
                    <option key={sk.slug} value={sk.slug}>
                      {sk.slug} ({sk.scope})
                    </option>
                  ))}
                </select>
              </div>
            </div>
          );
        })}
      </div>

      {/* Harness Engineering Controls Strip */}
      <div className="px-5 py-2 border-b border-hairline bg-window/35 flex flex-wrap items-center gap-3 text-[11px] relative z-10">
        <label className="inline-flex items-center gap-1.5 text-ink-secondary">
          <Workflow className="w-3.5 h-3.5 text-teal-eyebrow shrink-0" />
          <span className="font-mono uppercase tracking-[0.06em] text-[10px] text-ink-muted">
            Squads
          </span>
          <select
            value={squad.pipeline_mode || "harness_pipeline"}
            onChange={(e) => updateSquadHarness({ pipeline_mode: e.target.value })}
            className="bg-code border border-hairline rounded-lg px-2 py-1 text-[11px] font-mono text-ink focus:outline-none focus:border-teal-bright"
            title="Multi-squad topology used by your Architect when planning waves"
          >
            <option value="harness_pipeline">
              Multi-Squad Pipeline (Plan → Build → Verify)
            </option>
            <option value="standard">Single Parallel Squad (Disjoint Writers)</option>
            <option value="pr_review">PR Review Squads (Read-Only CI)</option>
          </select>
        </label>

        <label
          className="inline-flex items-center gap-1.5 text-ink-secondary hover:text-ink cursor-pointer"
          title="Mechanically block writer tasks from modifying files outside their declared owned paths"
        >
          <input
            type="checkbox"
            checked={squad.enforce_owned_paths ?? true}
            onChange={(e) => updateSquadHarness({ enforce_owned_paths: e.target.checked })}
            className="accent-teal-brand"
          />
          <Lock className="w-3 h-3 text-teal-eyebrow" />
          <span>Owned paths lock</span>
        </label>

        <label
          className="inline-flex items-center gap-1.5 text-ink-secondary hover:text-ink cursor-pointer"
          title="Defer visual UI & 3D scene goals to Design Studio before drafting a Harmony build DAG"
        >
          <input
            type="checkbox"
            checked={designGate}
            onChange={(e) => toggleDesignGate(e.target.checked)}
            className="accent-teal-brand"
          />
          <Palette className="w-3 h-3 text-teal-eyebrow" />
          <span>Design gate</span>
          {hasDesignSystem && (
            <span className="px-1.5 py-0.2 rounded bg-[var(--status-ok-bg)] border border-[var(--status-ok-border)] font-mono text-[9.5px] text-ok">
              locked{designSystemName ? `: ${designSystemName}` : ""}
            </span>
          )}
        </label>

        <div className="flex items-center gap-2 flex-1 min-w-[240px]">
          <label
            className="inline-flex items-center gap-1.5 text-ink-secondary hover:text-ink cursor-pointer shrink-0"
            title="Require verify command to exit 0 and record .oalo/harness/evidence/task-<id>.log before completing"
          >
            <input
              type="checkbox"
              checked={squad.require_verify ?? true}
              onChange={(e) => updateSquadHarness({ require_verify: e.target.checked })}
              className="accent-teal-brand"
            />
            <ShieldCheck className="w-3 h-3 text-teal-eyebrow" />
            <span>Verify gate</span>
          </label>
          <input
            value={verifyDraft}
            onChange={(e) => setVerifyDraft(e.target.value)}
            onBlur={() => {
              const trimmed = verifyDraft.trim();
              const nextCmd = trimmed ? trimmed : null;
              if ((squad.verify_cmd ?? null) !== nextCmd) {
                updateSquadHarness({ verify_cmd: nextCmd });
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                (e.target as HTMLInputElement).blur();
              }
            }}
            placeholder={
              defaultVerifyCmd
                ? `Default verify cmd (e.g. ${defaultVerifyCmd})`
                : "Verify command (e.g. npm run check or cargo test)"
            }
            disabled={!(squad.require_verify ?? true)}
            className="flex-1 min-w-[160px] rounded-lg bg-code border border-hairline px-2.5 py-1 text-[11px] font-mono text-ink placeholder:text-ink-faint focus:outline-none focus:border-teal-bright disabled:opacity-45"
          />
          {!verifyDraft.trim() && defaultVerifyCmd && (squad.require_verify ?? true) && (
            <button
              type="button"
              onClick={() => {
                setVerifyDraft(defaultVerifyCmd);
                updateSquadHarness({ verify_cmd: defaultVerifyCmd });
              }}
              className="px-2 py-1 rounded-lg bg-card hover:bg-surface-2 border border-hairline text-[10px] font-mono text-teal-eyebrow shrink-0"
              title={`Use detected project test command: ${defaultVerifyCmd}`}
            >
              Use `{defaultVerifyCmd}`
            </button>
          )}
        </div>
      </div>

      {/* Planner & Execution Controls */}
      <div className="px-5 py-2.5 border-b border-hairline bg-card/50 space-y-2 relative z-10">
        <div className="flex flex-wrap items-center gap-2">
          <input
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handlePlan();
            }}
            placeholder="Describe a feature or refactor — your Architect drafts a parallel DAG for your local squad…"
            className="flex-1 min-w-[260px] rounded-xl bg-code border border-hairline px-3.5 py-2 text-xs text-ink placeholder:text-ink-faint focus:outline-none focus:border-teal-bright"
          />
          <button
            onClick={handlePlan}
            disabled={!prompt.trim() || busy}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-mint hover:bg-[var(--mint-btn-hover)] disabled:opacity-35 text-mint-ink text-xs font-semibold transition-all"
          >
            <Sparkles className="w-3.5 h-3.5" />
            Plan Wave
          </button>
          {onOpenDesignHandoff && (
            <button
              type="button"
              onClick={() => triggerDesignFirst()}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-full bg-card hover:bg-surface-2 border border-hairline text-ink-secondary hover:text-ink text-xs font-medium transition-colors"
              title="Explore 2D UI or 3D scene variations in Design Studio first, then return to Harmony"
            >
              <Palette className="w-3.5 h-3.5 text-teal-eyebrow" />
              Design First
            </button>
          )}
        </div>

        {pendingDesignGate && onOpenDesignHandoff && (
          <div className="rounded-xl border border-[var(--teal-border)] bg-[var(--teal-soft)]/70 p-3 space-y-2 oalo-fade-in">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Palette className="w-4 h-4 text-teal-bright shrink-0" />
                <span className="text-xs font-semibold text-ink">
                  Design Gate: Lock a{" "}
                  {pendingDesignGate.analysis.kind === "scene3d" ? "3D Scene" : "2D UI"} direction
                  first?
                </span>
                <span className="px-1.5 py-0.2 rounded bg-card border border-hairline font-mono text-[9.5px] text-teal-eyebrow">
                  {pendingDesignGate.analysis.kind === "scene3d"
                    ? "3D Scene Canvas"
                    : "2D UI Canvas"}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => triggerDesignFirst(pendingDesignGate.prompt)}
                  className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-mint hover:bg-[var(--mint-btn-hover)] text-mint-ink text-[11px] font-semibold"
                >
                  Open in Design Studio
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleAutoDesignAndPlan(pendingDesignGate.prompt, "follow")}
                  className="px-2.5 py-1 rounded-full bg-card hover:bg-surface-2 border border-[var(--teal-border)] text-[11px] font-medium text-teal-eyebrow hover:text-ink disabled:opacity-40"
                  title="Automatically follow your locked Design Language (or lock a starter one) and log a selectable Design Studio canvas"
                >
                  {hasDesignSystem ? "Auto-Log (On-Brand)" : "Auto-Pick & Log Design"}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleAutoDesignAndPlan(pendingDesignGate.prompt, "fresh")}
                  className="px-2.5 py-1 rounded-full bg-card hover:bg-surface-2 border border-hairline text-[11px] text-ink-secondary hover:text-ink disabled:opacity-40"
                  title="Ignore existing Design Language and log a fresh standalone canvas in Design Studio"
                >
                  Auto-Log (Fresh)
                </button>
                <button
                  type="button"
                  onClick={() => runPlanNow(pendingDesignGate.prompt)}
                  className="px-2.5 py-1 rounded-full bg-card hover:bg-surface-2 border border-hairline text-[11px] text-ink-secondary hover:text-ink"
                >
                  Skip Gate &amp; Plan Now
                </button>
              </div>
            </div>
            <p className="text-[11px] text-ink-secondary">
              Pick a suggested direction to iterate variations on the infinite canvas, then lock the
              winner into <code className="font-mono text-teal-eyebrow">.oalo/design/</code> so
              every Harmony writer builds from the same visual contract:
            </p>
            <div className="flex flex-wrap gap-1.5">
              {pendingDesignGate.analysis.suggestions.map((sugg, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => triggerDesignFirst(sugg)}
                  className="text-left px-2.5 py-1 rounded-lg bg-card hover:bg-surface-2 border border-hairline hover:border-[var(--teal-border)] text-[11px] text-ink-secondary hover:text-ink transition-colors"
                >
                  {sugg}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 text-[11px]">
          <div className="flex flex-wrap items-center gap-3.5">
            <label className="inline-flex items-center gap-1.5 text-ink-secondary">
              <span>Parallel workers:</span>
              <select
                value={workers}
                onChange={(e) => setWorkers(Number(e.target.value))}
                className="bg-code border border-hairline rounded-md px-2 py-0.5 text-ink font-mono"
              >
                {[1, 2, 3, 4, 6].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
            <label
              className="inline-flex items-center gap-1.5 text-ink-secondary hover:text-ink cursor-pointer"
              title="Stream live snapshots to your Oalo Base so you can watch and approve merges from your phone"
            >
              <input
                type="checkbox"
                checked={publishToBase}
                onChange={(e) => setPublishToBase(e.target.checked)}
                className="accent-teal-brand"
              />
              <Smartphone className="w-3 h-3 text-teal-eyebrow" />
              <span>Phone Approvals (Oalo Base)</span>
            </label>
          </div>

          <div className="flex items-center gap-0.5 bg-code p-0.5 rounded-full border border-hairline">
            {(
              [
                { id: "dag", label: "Graph", Icon: Layers },
                { id: "events", label: `Events (${board?.events.length || 0})`, Icon: ListTree },
                { id: "logs", label: "Live Logs", Icon: Terminal },
              ] as const
            ).map(({ id, label, Icon }) => (
              <button
                key={id}
                onClick={() => setSubTab(id)}
                className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] transition-colors ${
                  subTab === id
                    ? "bg-surface-3 text-ink font-medium"
                    : "text-ink-muted hover:text-ink"
                }`}
              >
                <Icon className={`w-3 h-3 ${subTab === id ? "text-teal-bright" : ""}`} />
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {banner && (
        <div className="px-5 py-1.5 bg-[var(--teal-soft)] border-b border-[var(--teal-border)] text-xs text-teal-eyebrow relative z-10">
          {banner}
        </div>
      )}
      {error && (
        <div className="px-5 py-1.5 bg-[var(--status-err-bg)] border-b border-[var(--status-err-border)] text-xs text-err relative z-10">
          {error}
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 overflow-y-auto p-6 min-h-0 relative z-10">
        {subTab === "dag" && (
          <>
            {!board?.initialized ? (
              <div className="h-full flex flex-col items-center justify-center text-center max-w-md mx-auto space-y-3 oalo-fade-in">
                <Layers className="w-9 h-9 text-teal-eyebrow/75" />
                <div className="font-serif text-[20px] font-medium text-ink">
                  No Harmony Board in {project.name} Yet
                </div>
                <p className="text-xs text-ink-secondary leading-relaxed">
                  Pick your <strong>Architect</strong>, <strong>Executors</strong>, and optional{" "}
                  <strong>Reviewer</strong> above (mix local GGUF/Ollama models and CLIs freely),
                  then enter a goal and click <strong>Plan Wave</strong>.
                </p>
                <button
                  onClick={handleInit}
                  className="px-4 py-2 rounded-full bg-card hover:bg-surface-2 border border-hairline text-xs text-ink font-medium"
                >
                  Initialize Harmony Board
                </button>
              </div>
            ) : waves.length === 0 ? (
              <div className="text-center text-xs text-ink-muted py-12">
                Harmony board initialized (`.oalo/coord.db`). Enter a goal above and click{" "}
                <strong>Plan Wave</strong> to draft tasks.
              </div>
            ) : (
              <div className="max-w-[1040px] mx-auto space-y-5">
                {showDesignOriginNode && (
                  <div className="flex flex-col items-center">
                    <div
                      data-testid="harmony-design-origin-node"
                      className="w-full max-w-[540px] rounded-2xl border border-[var(--teal-border)] bg-gradient-to-b from-[var(--teal-soft)] via-card to-card p-4 shadow-[0_8px_28px_rgba(12,148,144,0.14),inset_0_1px_0_var(--border-specular)] space-y-2.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="inline-flex items-center justify-center w-6 h-6 rounded-lg bg-[var(--teal-soft)] border border-[var(--teal-border)] text-teal-eyebrow shrink-0">
                            {hasDesignSystem ? <Lock className="w-3.5 h-3.5" /> : <Palette className="w-3.5 h-3.5" />}
                          </span>
                          <span className="font-mono text-[10px] uppercase tracking-[0.08em] px-2 py-0.5 rounded-full bg-[var(--teal-soft)] border border-[var(--teal-border)] text-teal-eyebrow">
                            {hasDesignSystem
                              ? "Locked Design Language"
                              : primaryDesignSession?.title?.startsWith("Auto")
                                ? "Auto-Logged Design"
                                : "Design Studio Handoff"}
                          </span>
                        </div>
                        <span className="font-mono text-[9.5px] uppercase tracking-[0.08em] text-ink-muted shrink-0">
                          design origin
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="min-w-0">
                          <div className="text-[14px] font-semibold text-ink truncate">
                            {designSystemName || primaryDesignSession?.title || "Project Design Language"}
                          </div>
                          <div className="text-[11px] text-ink-secondary truncate mt-0.5">
                            {primaryDesignSession && designSystemName
                              ? `Canvas logged as "${primaryDesignSession.title}"`
                              : hasDesignSystem
                                ? "Locked into .oalo/design/ — every parallel task inherits these tokens"
                                : "Linked Design Studio canvas feeding this Harmony plan"}
                          </div>
                        </div>
                        {onOpenDesignHandoff && (
                          <button
                            type="button"
                            onClick={() =>
                              onOpenDesignHandoff({
                                sessionId: primaryDesignSession?.id,
                                kind: primaryDesignSession?.canvas_kind === "scene3d" ? "scene3d" : "ui",
                                prompt: primarySessionDetail?.prompt || `Refine design for ${project.name}`,
                                suggestions: [],
                                source: "harmony",
                                returnPrompt: prompt.trim(),
                              })
                            }
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-surface-2 hover:bg-surface-3 border border-[var(--teal-border)] text-[11px] font-medium text-teal-eyebrow transition-colors shrink-0"
                          >
                            <span>Open in Design Studio</span>
                            <ArrowUpRight className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>

                      {(resolvedSwatches.length > 0 || linkedDesigns.length > 1) && (
                        <div className="pt-2 border-t border-hairline flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            {resolvedSwatches.map((hex, i) => (
                              <span
                                key={`${hex}-${i}`}
                                className="w-4 h-4 rounded-full border border-white/25 shadow-xs"
                                style={{ backgroundColor: hex }}
                                title={hex}
                              />
                            ))}
                            {resolvedSwatches.length > 0 && (
                              <span className="font-mono text-[10px] text-ink-muted ml-1">
                                {resolvedSwatches.length} locked tokens
                              </span>
                            )}
                          </div>
                          {linkedDesigns.length > 1 && onOpenDesignHandoff && (
                            <div className="flex flex-wrap items-center gap-1.5">
                              {linkedDesigns.slice(1, 3).map((sess) => (
                                <button
                                  key={sess.id}
                                  type="button"
                                  onClick={() =>
                                    onOpenDesignHandoff({
                                      sessionId: sess.id,
                                      kind: sess.canvas_kind === "scene3d" ? "scene3d" : "ui",
                                      prompt: `Refine ${sess.title}`,
                                      suggestions: [],
                                      source: "harmony",
                                      returnPrompt: prompt.trim(),
                                    })
                                  }
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-code border border-hairline hover:border-teal-bright text-[10px] font-mono text-ink-secondary hover:text-ink transition-colors max-w-[175px] truncate"
                                  title={`Open logged canvas "${sess.title}"`}
                                >
                                  <Palette className="w-2.5 h-2.5 text-teal-eyebrow shrink-0" />
                                  <span className="truncate">{sess.title}</span>
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                    {/* Dashed vertical rail connecting Design Origin into Wave 1 */}
                    <div className="flex flex-col items-center py-0.5">
                      <div className="w-px h-4 border-l-2 border-dashed border-[var(--teal-border)]" />
                      <span className="font-mono text-[9.5px] px-2 py-0.5 rounded-full bg-code border border-[var(--teal-border)] text-teal-eyebrow">
                        design tokens → wave 1
                      </span>
                      <div className="w-px h-4 border-l-2 border-dashed border-[var(--teal-border)]" />
                    </div>
                  </div>
                )}

                {waves.map(([waveIdx, waveTasks]) => (
                  <div key={waveIdx} className="space-y-2.5">
                    <div className="font-mono text-[10px] uppercase tracking-[0.1em] text-ink-muted">
                      Wave {waveIdx + 1} {waveIdx === 0 ? "· Parallel Roots" : "· Dependent Tasks"}
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
                      {waveTasks.map((t) => {
                        const isMerged = t.merge_state === "merged" || t.state === "done";
                        const isFailed = ["failed", "needs_human", "blocked"].includes(t.state);
                        const isInterrupted = !board.running && t.state === "claimed";
                        const isLive = board.running && t.state === "claimed";
                        const pill = isMerged
                          ? "bg-[var(--status-ok-bg)] text-ok border-[var(--status-ok-border)]"
                          : isFailed
                            ? "bg-[var(--status-err-bg)] text-err border-[var(--status-err-border)]"
                            : isLive
                              ? "bg-[var(--teal-soft)] text-teal-eyebrow border-[var(--teal-border)]"
                              : isInterrupted
                                ? "bg-[var(--status-warn-bg)] text-warn border-[var(--status-warn-border)]"
                                : "bg-surface-2 text-ink-muted border-hairline";
                        const label = isMerged
                          ? "merged"
                          : isLive
                            ? "live"
                            : isInterrupted
                              ? "interrupted"
                              : t.state;
                        const modelChip = shortTaskModelLabel(t.model);
                        return (
                          <div
                            key={t.id}
                            className={`rounded-2xl border p-4 space-y-2.5 transition-all bg-card shadow-[inset_0_1px_0_var(--border-specular)] ${
                              isLive
                                ? "border-teal-brand shadow-[0_0_24px_rgba(12,148,144,0.16)]"
                                : "border-hairline hover:border-hairline-strong"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span className="font-mono text-xs font-semibold text-ink">
                                  #{t.id}
                                </span>
                                {modelChip && (
                                  <span
                                    className="font-mono text-[9.5px] px-2 py-0.5 rounded-full bg-surface-2 text-ink-secondary border border-hairline truncate max-w-[120px]"
                                    title={t.model || ""}
                                  >
                                    {modelChip}
                                  </span>
                                )}
                                {t.merge_commit && (
                                  <span className="inline-flex items-center gap-0.5 font-mono text-[9.5px] px-1.5 py-0.5 rounded-full bg-code text-teal-eyebrow border border-hairline">
                                    <GitCommitHorizontal className="w-2.5 h-2.5" />
                                    {t.merge_commit.slice(0, 7)}
                                  </span>
                                )}
                              </div>
                              <span
                                className={`inline-flex items-center gap-1 text-[10px] font-mono px-2 py-0.5 rounded-full border ${pill}`}
                              >
                                {isLive && (
                                  <span className="w-1.5 h-1.5 rounded-full bg-teal-bright animate-pulse" />
                                )}
                                {label}
                              </span>
                            </div>

                            <div className="text-[13px] font-medium text-ink leading-snug">
                              {t.title}
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5">
                              {t.read_only ? (
                                <span
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--teal-soft)] border border-[var(--teal-border)] text-teal-eyebrow font-mono text-[9.5px] uppercase tracking-[0.04em]"
                                  title="Mechanically read-only seat: edits blocked, findings written to .oalo/harness/notes/"
                                >
                                  <Eye className="w-2.5 h-2.5" />
                                  READ-ONLY
                                </span>
                              ) : t.writes && t.writes.length > 0 ? (
                                <span
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-surface-2 border border-hairline text-ink-secondary font-mono text-[9.5px]"
                                  title={`Owned write paths:\n${t.writes.join("\n")}`}
                                >
                                  <FilePenLine className="w-2.5 h-2.5 text-teal-eyebrow" />
                                  WRITE · {t.writes.length}{" "}
                                  {t.writes.length === 1 ? "path" : "paths"}
                                </span>
                              ) : null}
                              {t.reopen_count > 0 && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--status-warn-bg)] border border-[var(--status-warn-border)] text-warn font-mono text-[9.5px]">
                                  reopened ×{t.reopen_count}
                                </span>
                              )}
                            </div>

                            {!isMerged && (
                              <div className="flex items-center gap-1.5">
                                <Cpu className="w-3 h-3 text-ink-faint shrink-0" />
                                <select
                                  value={t.model || ""}
                                  onChange={(e) => handleTaskModelChange(t.id, e.target.value)}
                                  className="flex-1 min-w-0 bg-code border border-hairline rounded-lg px-2 py-1 text-[10.5px] font-mono text-ink-secondary focus:outline-none focus:border-teal-bright truncate"
                                  title="Override which local model or CLI runs this specific task"
                                >
                                  {renderRouteOptions(false, true)}
                                </select>
                              </div>
                            )}

                            {t.waits_on.length > 0 && (
                              <div className="text-[10.5px] font-mono text-ink-muted">
                                waits on: {t.waits_on.map((id) => `#${id}`).join(", ")}
                              </div>
                            )}

                            {t.feedback && (
                              <div className="text-[10.5px] text-err bg-[var(--status-err-bg)] border border-[var(--status-err-border)] rounded-lg px-2.5 py-1.5 line-clamp-2">
                                {t.feedback}
                              </div>
                            )}

                            {(isFailed || isInterrupted) && (
                              <button
                                onClick={() => handleRetry(t.id)}
                                className="w-full inline-flex items-center justify-center gap-1 py-1.5 rounded-full bg-[var(--status-err-bg)] hover:opacity-90 border border-[var(--status-err-border)] text-err text-[11px] font-medium"
                              >
                                <RotateCcw className="w-3 h-3" />
                                Retry Task #{t.id}
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}

                {/* Bottom main convergence node */}
                <div className="flex flex-col items-center pt-1">
                  <div className="w-px h-4 border-l-2 border-dashed border-[var(--status-ok-border)]" />
                  <div className="inline-flex items-center gap-2.5 px-4 py-2 rounded-2xl border border-[var(--status-ok-border)] bg-[var(--status-ok-bg)] text-xs font-mono">
                    <GitBranch className="w-3.5 h-3.5 text-ok" />
                    <span className="font-semibold text-ink">main</span>
                    <span className="text-ink-muted">·</span>
                    <span className="text-ok font-semibold">
                      {mergedCount}/{tasks.length} merged
                    </span>
                    <span className="text-ink-muted">·</span>
                    <span className="text-ink-secondary">{project.name}</span>
                  </div>
                </div>
              </div>
            )}
          </>
        )}

        {subTab === "events" && (
          <div className="max-w-[900px] mx-auto space-y-1.5">
            {(board?.events || []).length === 0 ? (
              <div className="text-center text-xs text-ink-muted py-12">No Harmony events yet.</div>
            ) : (
              board!.events.map((ev) => (
                <div
                  key={ev.id}
                  className="px-3.5 py-2.5 rounded-xl bg-card border border-hairline flex items-center justify-between gap-3 text-xs"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-mono text-[10px] px-2 py-0.5 rounded-full bg-[var(--teal-soft)] border border-[var(--teal-border)] text-teal-eyebrow shrink-0">
                      {ev.kind}
                    </span>
                    {ev.task_id != null && (
                      <span className="font-mono text-[11px] text-ink shrink-0">
                        #{ev.task_id}
                      </span>
                    )}
                    <span className="text-ink-secondary truncate">{ev.detail || "—"}</span>
                  </div>
                  <span className="text-[10px] font-mono tabular-nums text-ink-muted shrink-0">
                    {ev.at ? new Date(ev.at).toLocaleTimeString() : ""}
                  </span>
                </div>
              ))
            )}
          </div>
        )}

        {subTab === "logs" && (
          <pre className="h-full rounded-2xl border border-hairline bg-code p-4 text-[11px] font-mono text-ink-body overflow-auto whitespace-pre-wrap leading-relaxed">
            {logs.length > 0
              ? logs.join("\n")
              : "Live logs from `oalo-coord`, squad workers, local architect, and `oalo deploy` appear here."}
          </pre>
        )}
      </div>
    </div>
  );
}
