import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  FolderPlus,
  GitBranch,
  Loader2,
  Palette,
  Rocket,
  ShieldCheck,
  Sparkles,
  Users,
  Wand2,
  X,
} from "lucide-react";
import {
  addProject,
  getHarmonySquad,
  listHarmonySkills,
  pickRepositoryFolder,
  saveHarmonySquad,
  scanAllProjects,
  type AppFingerprint,
  type BaseModelCatalog,
  type HarmonySkillInfo,
  type HarmonySquadConfig,
  type LocalCliTool,
  type LocalServerInfo,
  type ManagedLlamaStatus,
  type ProjectRecord,
  type SquadMemberSpec,
} from "../lib/tauri";
import { analyzeVisualDesignGoal } from "../lib/assistantActions";
import { autoPickAndLogDesign } from "../lib/autoDesign";

export interface WizardLaunchAction {
  mode: "design_handoff" | "harmony";
  projectId: string;
  prompt: string;
  autonomy?: "guided" | "auto";
  designKind?: "ui" | "scene3d";
  suggestions?: string[];
  autoDesignedSessionId?: string;
  autoDesignedTitle?: string;
}

interface StartBuildingWizardProps {
  open: boolean;
  projects: ProjectRecord[];
  servers: LocalServerInfo[];
  llama: ManagedLlamaStatus | null;
  clis: LocalCliTool[];
  baseModels?: BaseModelCatalog | null;
  onClose: () => void;
  onProjectAdded: (p: ProjectRecord) => void;
  onLaunch: (action: WizardLaunchAction) => void;
}

type AutonomyMode = "guided" | "auto";
type DesignChoice = "review_canvas" | "auto_log" | "auto_fresh" | "skip";

interface ModelOption {
  value: string;
  label: string;
  provider: string;
  baseUrl?: string;
  model?: string;
}

function encodeSpec(spec: SquadMemberSpec): string {
  if (spec.kind === "none") return "none";
  if (spec.kind === "local" && spec.base_url && spec.model) {
    return `local|${spec.base_url}|${spec.model}`;
  }
  return `cli:${spec.provider || "claude"}`;
}

function decodeSpec(val: string, opts: ModelOption[], keepSkills?: string[]): SquadMemberSpec {
  const skills = keepSkills || [];
  if (val === "none") {
    return { kind: "none", provider: "none", base_url: null, model: null, skills: [] };
  }
  if (val.startsWith("local|")) {
    const [, baseUrl, ...rest] = val.split("|");
    const model = rest.join("|");
    const hit = opts.find((o) => o.value === val);
    return {
      kind: "local",
      provider: hit?.provider || "Local Model",
      base_url: baseUrl || "http://127.0.0.1:8080/v1",
      model,
      skills,
    };
  }
  return {
    kind: "cli",
    provider: val.replace(/^cli:/, "") || "claude",
    base_url: null,
    model: null,
    skills,
  };
}

export function StartBuildingWizard({
  open,
  projects,
  servers,
  llama,
  clis,
  baseModels,
  onClose,
  onProjectAdded,
  onLaunch,
}: StartBuildingWizardProps) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [projectId, setProjectId] = useState<string>(projects[0]?.id || "");
  const [manualPath, setManualPath] = useState("");
  const [showManualPath, setShowManualPath] = useState(false);
  const [goal, setGoal] = useState("");
  const [autonomy, setAutonomy] = useState<AutonomyMode>("guided");
  const [designChoice, setDesignChoice] = useState<DesignChoice>("review_canvas");
  const [squad, setSquad] = useState<HarmonySquadConfig>({
    architect: { kind: "cli", provider: "claude", base_url: null, model: null, skills: [] },
    executor: { kind: "cli", provider: "claude", base_url: null, model: null, skills: [] },
    reviewer: { kind: "none", provider: "none", base_url: null, model: null, skills: [] },
    pipeline_mode: "harness_pipeline",
    enforce_owned_paths: true,
    require_verify: true,
    verify_cmd: null,
  });
  const [skills, setSkills] = useState<HarmonySkillInfo[]>([]);
  const [fingerprints, setFingerprints] = useState<Record<string, AppFingerprint>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedProject = useMemo(
    () => projects.find((p) => p.id === projectId) || projects[0] || null,
    [projects, projectId],
  );
  const selectedFingerprint = selectedProject ? fingerprints[selectedProject.id] || null : null;
  const existingDesignName = selectedFingerprint?.has_design_system
    ? selectedFingerprint.design_system_name || "Locked Design Language"
    : null;

  const visualAnalysis = useMemo(() => analyzeVisualDesignGoal(goal), [goal]);

  const modelOptions = useMemo<ModelOption[]>(() => {
    const out: ModelOption[] = [];
    if (baseModels?.server_url && baseModels.models?.length) {
      const llmUrl = `${baseModels.server_url.replace(/\/+$/, "")}/api/cli/v1/llm/v1`;
      for (const m of baseModels.models) {
        out.push({
          value: `local|${llmUrl}|${m.id}`,
          label: `Oalo Base · ${m.short_label || m.label}`,
          provider: "Oalo Base",
          baseUrl: llmUrl,
          model: m.id,
        });
      }
    }
    if (llama?.running && llama.base_url) {
      const mName = llama.repo || "local-gguf";
      out.push({
        value: `local|${llama.base_url}|${mName}`,
        label: `Oalo Runtime · ${mName}`,
        provider: "Oalo Runtime",
        baseUrl: llama.base_url,
        model: mName,
      });
    }
    for (const s of servers) {
      if (!s.reachable) continue;
      for (const m of s.models) {
        const val = `local|${s.base_url}|${m}`;
        if (!out.some((o) => o.value === val)) {
          out.push({
            value: val,
            label: `${s.name} · ${m}`,
            provider: s.name,
            baseUrl: s.base_url,
            model: m,
          });
        }
      }
    }
    for (const cliId of ["claude", "codex", "opencode"]) {
      const found = clis.find((c) => c.id === cliId);
      out.push({
        value: `cli:${cliId}`,
        label: `${found?.name || cliId}${found?.installed ? "" : " (not installed)"}`,
        provider: cliId,
      });
    }
    return out;
  }, [baseModels, llama, servers, clis]);

  useEffect(() => {
    if (!open) return;
    setStep(1);
    setError(null);
    if (!projectId && projects[0]?.id) {
      setProjectId(projects[0].id);
    }
    getHarmonySquad().then(setSquad).catch(() => {});
    scanAllProjects()
      .then((fps) => {
        const map: Record<string, AppFingerprint> = {};
        for (const fp of fps) map[fp.project_id] = fp;
        setFingerprints(map);
      })
      .catch(() => {});
  }, [open, projects, projectId]);

  useEffect(() => {
    if (!open) return;
    listHarmonySkills(selectedProject?.path || undefined)
      .then(setSkills)
      .catch(() => setSkills([]));
  }, [open, selectedProject?.path]);

  // Keep design default synced to Autonomy mode until user picks explicitly
  const handleSelectAutonomy = (mode: AutonomyMode) => {
    setAutonomy(mode);
    setDesignChoice(mode === "auto" ? "auto_log" : "review_canvas");
  };

  if (!open) return null;

  const handleBrowseRepo = async () => {
    setError(null);
    try {
      const picked = await pickRepositoryFolder();
      if (!picked) return;
      const proj = await addProject(picked);
      onProjectAdded(proj);
      setProjectId(proj.id);
    } catch (e) {
      setError(String(e));
    }
  };

  const handleAddManualRepo = async () => {
    if (!manualPath.trim()) return;
    setError(null);
    try {
      const proj = await addProject(manualPath.trim());
      onProjectAdded(proj);
      setProjectId(proj.id);
      setManualPath("");
      setShowManualPath(false);
    } catch (e) {
      setError(String(e));
    }
  };

  const toggleSkillOnExecutor = (slug: string) => {
    setSquad((prev) => {
      const cur = prev.executor.skills || [];
      const next = cur.includes(slug) ? cur.filter((s) => s !== slug) : [...cur, slug];
      return { ...prev, executor: { ...prev.executor, skills: next } };
    });
  };

  const handleBegin = async () => {
    if (!selectedProject) {
      setError("Pick or add a local git repository first.");
      return;
    }
    const cleanGoal = goal.trim();
    if (!cleanGoal) {
      setError("Describe what you want to build.");
      return;
    }

    setBusy(true);
    setError(null);
    try {
      await saveHarmonySquad(squad);

      if (designChoice === "review_canvas") {
        const analysis = analyzeVisualDesignGoal(cleanGoal);
        const kind = analysis.isVisual ? analysis.kind : "ui";
        const suggestions =
          analysis.suggestions.length > 0
            ? analysis.suggestions
            : [
                `Obsidian instrument dark UI with teal accents for: ${cleanGoal}`,
                `Editorial minimal light canvas for: ${cleanGoal}`,
                `Warm tactile studio layout for: ${cleanGoal}`,
              ];
        onClose();
        onLaunch({
          mode: "design_handoff",
          projectId: selectedProject.id,
          prompt: cleanGoal,
          autonomy,
          designKind: kind,
          suggestions,
        });
        return;
      }

      if (designChoice === "auto_log" || designChoice === "auto_fresh") {
        const autoRes = await autoPickAndLogDesign(selectedProject, cleanGoal, {
          languageMode: designChoice === "auto_fresh" ? "fresh" : "follow",
          existingDesignSystemName: existingDesignName,
        });
        const enrichedPrompt = `${cleanGoal}\n\n${autoRes.promptDirective}`;
        onClose();
        onLaunch({
          mode: "harmony",
          projectId: selectedProject.id,
          prompt: enrichedPrompt,
          autonomy,
          autoDesignedSessionId: autoRes.session.id,
          autoDesignedTitle: autoRes.winner.title,
        });
        return;
      }

      onClose();
      onLaunch({
        mode: "harmony",
        projectId: selectedProject.id,
        prompt: cleanGoal,
        autonomy,
      });
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl rounded-2xl border border-hairline-strong bg-card shadow-2xl overflow-hidden oalo-fade-in"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-hairline flex items-center justify-between gap-3 bg-surface/60">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-[var(--teal-soft)] border border-[var(--teal-border)] flex items-center justify-center">
              <Wand2 className="w-4 h-4 text-teal-bright" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-ink">Start Building Wizard</h2>
              <p className="text-[11px] text-ink-muted">
                Step {step} of 3 —{" "}
                {step === 1
                  ? "Repository & Goal"
                  : step === 2
                    ? "Harmony Squad & Autonomy"
                    : "Visual Design Direction"}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-ink-muted hover:text-ink hover:bg-surface-2"
            aria-label="Close wizard"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Step Indicator */}
        <div className="px-5 py-2 border-b border-hairline bg-window/40 flex items-center gap-2 text-[11px] font-mono">
          {[
            { n: 1 as const, label: "1. Goal & Repo" },
            { n: 2 as const, label: "2. Harmony Squad" },
            { n: 3 as const, label: "3. Design Mode" },
          ].map((item) => (
            <button
              key={item.n}
              type="button"
              onClick={() => setStep(item.n)}
              className={`px-2.5 py-1 rounded-full transition-colors ${
                step === item.n
                  ? "bg-[var(--teal-soft)] border border-[var(--teal-border)] text-teal-eyebrow font-semibold"
                  : step > item.n
                    ? "text-ok"
                    : "text-ink-muted hover:text-ink"
              }`}
            >
              {step > item.n ? "✓ " : ""}
              {item.label}
            </button>
          ))}
        </div>

        {/* Body */}
        <div className="p-5 space-y-4 max-h-[68vh] overflow-y-auto">
          {error && (
            <div className="px-3.5 py-2 rounded-xl bg-[var(--status-err-bg)] border border-[var(--status-err-border)] text-xs text-err">
              {error}
            </div>
          )}

          {step === 1 && (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-[11px] font-mono uppercase tracking-[0.08em] text-ink-muted">
                    Target Local Repository
                  </label>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={handleBrowseRepo}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-surface-2 hover:bg-surface-3 border border-hairline text-[11px] text-ink"
                    >
                      <FolderPlus className="w-3 h-3 text-teal-eyebrow" />
                      Browse Folder
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowManualPath((v) => !v)}
                      className="px-2 py-1 rounded-lg text-[11px] text-ink-muted hover:text-ink"
                    >
                      Paste Path
                    </button>
                  </div>
                </div>
                {projects.length > 0 ? (
                  <select
                    value={selectedProject?.id || ""}
                    onChange={(e) => setProjectId(e.target.value)}
                    className="w-full rounded-xl bg-code border border-hairline px-3 py-2 text-xs text-ink focus:outline-none focus:border-teal-bright"
                  >
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.path})
                      </option>
                    ))}
                  </select>
                ) : (
                  <div className="rounded-xl border border-dashed border-hairline p-4 text-center text-xs text-ink-muted">
                    No git repository tracked yet — click <strong>Browse Folder</strong> or{" "}
                    <strong>Paste Path</strong> above.
                  </div>
                )}

                {showManualPath && (
                  <div className="flex items-center gap-2 pt-1">
                    <input
                      value={manualPath}
                      onChange={(e) => setManualPath(e.target.value)}
                      placeholder="/path/to/your/git-repo"
                      className="flex-1 rounded-lg bg-code border border-hairline px-3 py-1.5 text-xs font-mono text-ink focus:outline-none focus:border-teal-bright"
                    />
                    <button
                      type="button"
                      onClick={handleAddManualRepo}
                      className="px-3 py-1.5 rounded-lg bg-mint text-mint-ink text-xs font-semibold"
                    >
                      Add
                    </button>
                  </div>
                )}
              </div>

              <div className="space-y-1.5">
                <label className="text-[11px] font-mono uppercase tracking-[0.08em] text-ink-muted">
                  What do you want to build?
                </label>
                <textarea
                  rows={4}
                  value={goal}
                  onChange={(e) => setGoal(e.target.value)}
                  placeholder="e.g. Build a dark telemetry dashboard with live metrics cards, filterable activity table, and a 3D globe hero scene..."
                  className="w-full rounded-xl bg-code border border-hairline px-3.5 py-2.5 text-xs text-ink placeholder:text-ink-faint focus:outline-none focus:border-teal-bright resize-none"
                />
                {visualAnalysis.isVisual && (
                  <div className="flex items-center gap-1.5 text-[11px] text-teal-eyebrow">
                    <Palette className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      Visual{" "}
                      {visualAnalysis.kind === "scene3d" ? "3D Scene" : "2D UI"} work detected —
                      Step 3 will offer Design Studio canvas review or logged auto-design.
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <label className="text-[11px] font-mono uppercase tracking-[0.08em] text-ink-muted">
                  Control Mode
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => handleSelectAutonomy("guided")}
                    className={`text-left rounded-xl p-3 border transition-all ${
                      autonomy === "guided"
                        ? "border-[var(--teal-border)] bg-[var(--teal-soft)]/70"
                        : "border-hairline bg-surface-2/40 hover:border-hairline-strong"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-ink">Guided (Recommended)</span>
                      {autonomy === "guided" && <Check className="w-3.5 h-3.5 text-teal-bright" />}
                    </div>
                    <p className="mt-1 text-[11px] text-ink-secondary">
                      Review visual directions in Design Studio and approve the Harmony task plan
                      before code lands on main.
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSelectAutonomy("auto")}
                    className={`text-left rounded-xl p-3 border transition-all ${
                      autonomy === "auto"
                        ? "border-[var(--teal-border)] bg-[var(--teal-soft)]/70"
                        : "border-hairline bg-surface-2/40 hover:border-hairline-strong"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-ink">Auto (Hands-Off)</span>
                      {autonomy === "auto" && <Check className="w-3.5 h-3.5 text-teal-bright" />}
                    </div>
                    <p className="mt-1 text-[11px] text-ink-secondary">
                      Auto-picks &amp; logs design decisions as a selectable Design Studio canvas,
                      then goes straight into Harmony.
                    </p>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                {(
                  [
                    { key: "architect", label: "Architect" },
                    { key: "executor", label: "Executors" },
                    { key: "reviewer", label: "Reviewer" },
                  ] as const
                ).map(({ key, label }) => (
                  <div
                    key={key}
                    className="rounded-xl border border-hairline bg-surface-2/50 p-2.5 space-y-1.5"
                  >
                    <div className="text-[10px] font-mono uppercase tracking-[0.08em] text-ink-muted flex items-center gap-1">
                      <Users className="w-3 h-3 text-teal-eyebrow" />
                      {label}
                    </div>
                    <select
                      value={encodeSpec(squad[key])}
                      onChange={(e) =>
                        setSquad((prev) => ({
                          ...prev,
                          [key]: decodeSpec(e.target.value, modelOptions, prev[key].skills),
                        }))
                      }
                      className="w-full rounded-lg bg-code border border-hairline px-2 py-1.5 text-[11px] font-mono text-ink focus:outline-none focus:border-teal-bright"
                    >
                      {key === "reviewer" && <option value="none">None (Skip)</option>}
                      {modelOptions.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-4 text-[11px]">
                <label className="inline-flex items-center gap-1.5 text-ink-secondary">
                  <GitBranch className="w-3.5 h-3.5 text-teal-eyebrow" />
                  <span>Squads:</span>
                  <select
                    value={squad.pipeline_mode || "harness_pipeline"}
                    onChange={(e) =>
                      setSquad((prev) => ({ ...prev, pipeline_mode: e.target.value }))
                    }
                    className="rounded-lg bg-code border border-hairline px-2 py-1 text-[11px] font-mono text-ink"
                  >
                    <option value="harness_pipeline">Plan → Build → Verify</option>
                    <option value="standard">Parallel Disjoint Writers</option>
                    <option value="pr_review">Read-Only PR Review</option>
                  </select>
                </label>
                <label className="inline-flex items-center gap-1.5 text-ink-secondary cursor-pointer">
                  <input
                    type="checkbox"
                    checked={squad.enforce_owned_paths ?? true}
                    onChange={(e) =>
                      setSquad((prev) => ({ ...prev, enforce_owned_paths: e.target.checked }))
                    }
                    className="accent-teal-brand"
                  />
                  <ShieldCheck className="w-3.5 h-3.5 text-teal-eyebrow" />
                  <span>Owned paths lock</span>
                </label>
              </div>

              {skills.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[10.5px] font-mono uppercase tracking-[0.08em] text-ink-muted">
                    Attach Role Skills (`SKILL.md`) to Executors
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {skills.map((sk) => {
                      const active = (squad.executor.skills || []).includes(sk.slug);
                      return (
                        <button
                          key={sk.slug}
                          type="button"
                          onClick={() => toggleSkillOnExecutor(sk.slug)}
                          className={`px-2.5 py-1 rounded-full text-[11px] font-mono border transition-colors ${
                            active
                              ? "bg-[var(--teal-soft)] border-[var(--teal-border)] text-teal-eyebrow font-semibold"
                              : "bg-code border-hairline text-ink-muted hover:text-ink"
                          }`}
                        >
                          {active ? "✓ " : "+ "}
                          {sk.slug}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {step === 3 && (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="text-[11px] font-mono uppercase tracking-[0.08em] text-ink-muted">
                  How should visual design decisions be handled?
                </div>
                {existingDesignName ? (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--status-ok-bg)] border border-[var(--status-ok-border)] font-mono text-[10px] text-ok">
                    <Check className="w-3 h-3" />
                    Design Language: {existingDesignName}
                  </span>
                ) : (
                  <span className="px-2 py-0.5 rounded-full bg-surface-2 border border-hairline font-mono text-[10px] text-ink-muted">
                    No Design Language locked yet
                  </span>
                )}
              </div>

              {!existingDesignName && selectedProject && (
                <div className="rounded-xl border border-[var(--teal-border)] bg-[var(--teal-soft)]/40 px-3.5 py-2.5 flex items-center justify-between gap-3 flex-wrap">
                  <div className="text-[11px] text-ink-secondary">
                    No Design Language is locked for <strong>{selectedProject.name}</strong> yet.
                    Set one in Design Studio first, or let Auto-Log generate &amp; lock a starter
                    language for you.
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onLaunch({
                        mode: "design_handoff",
                        projectId: selectedProject.id,
                        prompt: goal.trim() || `Design language for ${selectedProject.name}`,
                        autonomy,
                        designKind: visualAnalysis.kind,
                        suggestions: visualAnalysis.suggestions,
                      });
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-card hover:bg-surface-2 border border-[var(--teal-border)] text-[11px] font-medium text-teal-eyebrow shrink-0"
                  >
                    <Palette className="w-3 h-3" />
                    Create Design Language first
                  </button>
                </div>
              )}

              <div className="space-y-2.5">
                <button
                  type="button"
                  onClick={() => setDesignChoice("review_canvas")}
                  className={`w-full text-left rounded-xl p-3.5 border transition-all ${
                    designChoice === "review_canvas"
                      ? "border-[var(--teal-border)] bg-[var(--teal-soft)]/70"
                      : "border-hairline bg-surface-2/40 hover:border-hairline-strong"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-2 text-xs font-semibold text-ink">
                      <Palette className="w-4 h-4 text-teal-bright" />
                      Review &amp; iterate in Design Studio first
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-card border border-hairline font-mono text-[10px] text-teal-eyebrow">
                      Pauses · {visualAnalysis.kind === "scene3d" ? "3D Scene" : "2D UI"}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-ink-secondary">
                    Opens the infinite canvas pre-seeded with suggested directions
                    {existingDesignName ? ` aligned to "${existingDesignName}"` : ""}. Fork
                    variations, lock the winner, and bounce straight back into Harmony.
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setDesignChoice("auto_log")}
                  className={`w-full text-left rounded-xl p-3.5 border transition-all ${
                    designChoice === "auto_log"
                      ? "border-[var(--teal-border)] bg-[var(--teal-soft)]/70"
                      : "border-hairline bg-surface-2/40 hover:border-hairline-strong"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-2 text-xs font-semibold text-ink">
                      <Sparkles className="w-4 h-4 text-teal-bright" />
                      {existingDesignName
                        ? `Auto-Log (Follow "${existingDesignName}")`
                        : "Auto-Log (Create & Lock Starter Language)"}
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-card border border-hairline font-mono text-[10px] text-ok">
                      No pause · Editable later
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-ink-secondary">
                    {existingDesignName ? (
                      <>
                        Stays strictly on-brand with your locked{" "}
                        <code className="font-mono text-teal-eyebrow">.oalo/design/</code> tokens
                        AND logs the screen decisions as an editable Design Studio canvas.
                      </>
                    ) : (
                      <>
                        Auto-generates and locks a starter Design Language into{" "}
                        <code className="font-mono text-teal-eyebrow">.oalo/design/</code> AND logs
                        all variations as a real Design Studio canvas for{" "}
                        <strong>{selectedProject?.name || "this app"}</strong>.
                      </>
                    )}
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setDesignChoice("auto_fresh")}
                  className={`w-full text-left rounded-xl p-3.5 border transition-all ${
                    designChoice === "auto_fresh"
                      ? "border-[var(--teal-border)] bg-[var(--teal-soft)]/70"
                      : "border-hairline bg-surface-2/40 hover:border-hairline-strong"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-2 text-xs font-semibold text-ink">
                      <Wand2 className="w-4 h-4 text-teal-bright" />
                      Auto-Log (Fresh Direction · Ignore Design Language)
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-card border border-hairline font-mono text-[10px] text-ink-muted">
                      Standalone canvas
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-ink-secondary">
                    Explores a fresh aesthetic unconstrained by your current Design Language and
                    logs it in Design Studio without overwriting global{" "}
                    <code className="font-mono text-teal-eyebrow">.oalo/design/</code> tokens.
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setDesignChoice("skip")}
                  className={`w-full text-left rounded-xl p-3 border transition-all ${
                    designChoice === "skip"
                      ? "border-[var(--teal-border)] bg-[var(--teal-soft)]/70"
                      : "border-hairline bg-surface-2/40 hover:border-hairline-strong"
                  }`}
                >
                  <div className="text-xs font-semibold text-ink">
                    Skip design step (Backend / CLI / Refactor)
                  </div>
                  <p className="mt-0.5 text-[11px] text-ink-muted">
                    Go straight into Harmony planning with your current repository styling.
                  </p>
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-hairline bg-surface/60 flex items-center justify-between gap-3">
          {step > 1 ? (
            <button
              type="button"
              onClick={() => setStep((s) => (s === 3 ? 2 : 1))}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-card hover:bg-surface-2 border border-hairline text-xs text-ink-secondary hover:text-ink"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back
            </button>
          ) : (
            <span className="text-[11px] text-ink-muted">100% local — no cloud account needed</span>
          )}

          {step < 3 ? (
            <button
              type="button"
              disabled={step === 1 && (!selectedProject || !goal.trim())}
              onClick={() => setStep((s) => (s === 1 ? 2 : 3))}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-mint hover:bg-[var(--mint-btn-hover)] disabled:opacity-35 text-mint-ink text-xs font-semibold"
            >
              Next
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          ) : (
            <button
              type="button"
              disabled={busy || !selectedProject || !goal.trim()}
              onClick={handleBegin}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-mint hover:bg-[var(--mint-btn-hover)] disabled:opacity-35 text-mint-ink text-xs font-semibold"
            >
              {busy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Rocket className="w-3.5 h-3.5" />
              )}
              {designChoice === "review_canvas"
                ? "Begin in Design Studio"
                : designChoice === "auto_log"
                  ? existingDesignName
                    ? "Log On-Brand & Launch Harmony"
                    : "Auto-Log Starter & Launch Harmony"
                  : designChoice === "auto_fresh"
                    ? "Log Fresh Direction & Launch"
                    : "Begin in Harmony"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
