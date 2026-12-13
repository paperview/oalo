import {
  lockDesignToRepo,
  saveDesignSession,
  type DesignArtboardRecord,
  type DesignCanvasSession,
  type ProjectRecord,
} from "./tauri";
import { analyzeVisualDesignGoal } from "./assistantActions";
import {
  compileDesignLockBundle,
  makeStarter3dArtboards,
  makeStarterUiArtboards,
} from "./designEngine";

export type AutoDesignLanguageMode = "follow" | "fresh";

export interface AutoDesignOptions {
  preferredKind?: "ui" | "scene3d";
  languageMode?: AutoDesignLanguageMode;
  existingDesignSystemName?: string | null;
}

export interface AutoDesignResult {
  session: DesignCanvasSession;
  winner: DesignArtboardRecord;
  writtenFiles: string[];
  kind: "ui" | "scene3d";
  languageMode: AutoDesignLanguageMode;
  usedExistingLanguage: boolean;
  createdStarterLanguage: boolean;
  promptDirective: string;
}

function makeAutoId(prefix: string) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * Automatically selects a visual design direction for a goal and logs ALL candidate
 * variations + rationales as a real selectable Design Studio canvas (`DesignCanvasSession`)
 * bound to `project.id`.
 *
 * Design Language awareness:
 * - `languageMode === "follow"` (default) with an existing locked Design Language:
 *   Strictly follows the existing Design Language without overwriting `.oalo/design/`,
 *   while still logging the feature's screen/layout choices as an editable canvas.
 * - `languageMode === "follow"` with NO Design Language yet:
 *   Generates & locks a starter Design Language into `<repo>/.oalo/design/` + `CLAUDE.md`
 *   and logs the full variation set in Design Studio so the user can remix it later.
 * - `languageMode === "fresh"` (ignore existing Design Language):
 *   Explores a fresh aesthetic direction and logs it as a standalone canvas without
 *   overwriting the repo's global Design Language (unless the user explicitly locks it later).
 */
export async function autoPickAndLogDesign(
  project: ProjectRecord,
  goalPrompt: string,
  optionsOrKind?: "ui" | "scene3d" | AutoDesignOptions,
): Promise<AutoDesignResult> {
  const opts: AutoDesignOptions =
    typeof optionsOrKind === "string"
      ? { preferredKind: optionsOrKind }
      : optionsOrKind || {};
  const languageMode: AutoDesignLanguageMode = opts.languageMode ?? "follow";
  const existingName = opts.existingDesignSystemName?.trim() || null;

  const analysis = analyzeVisualDesignGoal(goalPrompt);
  const kind: "ui" | "scene3d" = opts.preferredKind ?? (analysis.isVisual ? analysis.kind : "ui");
  const cleanGoal = goalPrompt.trim() || `Visual system for ${project.name}`;
  const shortTitle = cleanGoal.length > 42 ? `${cleanGoal.slice(0, 39).trim()}...` : cleanGoal;

  const baseArtboards = kind === "scene3d" ? makeStarter3dArtboards() : makeStarterUiArtboards();
  const suggestions =
    analysis.suggestions.length > 0
      ? analysis.suggestions
      : kind === "scene3d"
        ? [
            `Atmospheric twilight lighting for ${project.name}`,
            `High-contrast studio rim-lit showcase for ${project.name}`,
            `Clean architectural materials for ${project.name}`,
          ]
        : [
            `Obsidian instrument dark UI with teal accents for ${project.name}`,
            `Editorial minimal light canvas for ${project.name}`,
            `Warm tactile studio layout for ${project.name}`,
          ];

  const isFollowingExisting = languageMode === "follow" && Boolean(existingName);
  const isFresh = languageMode === "fresh";
  // When exploring a fresh direction, pick a distinct candidate variant (index 1 if available)
  // so it intentionally contrasts with the default starter template.
  const orderedBase =
    isFresh && baseArtboards.length > 1
      ? [baseArtboards[1], baseArtboards[0], ...baseArtboards.slice(2)]
      : baseArtboards;

  const artboards: DesignArtboardRecord[] = orderedBase.map((ab, idx) => ({
    ...ab,
    id: makeAutoId(kind === "scene3d" ? "auto3d" : "autoui"),
    title:
      idx === 0 && isFollowingExisting
        ? `${existingName} · ${shortTitle}`
        : idx === 0 && isFresh
          ? `Fresh · ${ab.title}`
          : ab.title,
    model_label:
      idx === 0
        ? isFollowingExisting
          ? "auto-on-brand"
          : isFresh
            ? "auto-fresh"
            : "auto-starter"
        : "auto-alternative",
    rationale:
      idx === 0
        ? isFollowingExisting
          ? `Auto-selected on-brand for "${shortTitle}" using active Design Language "${existingName}". ${suggestions[0] || ab.rationale} (Open in Design Studio anytime to fork or iterate.)`
          : isFresh
            ? `Auto-selected Fresh Direction (ignoring existing Design Language) for "${shortTitle}". ${suggestions[1] || suggestions[0] || ab.rationale} (Standalone canvas — global Design Language untouched.)`
            : `Auto-generated Starter Design Language for "${shortTitle}". ${suggestions[0] || ab.rationale} (Open in Design Studio anytime to fork or re-lock.)`
        : `Logged alternative #${idx + 1}: ${suggestions[idx] || ab.rationale}`,
    created_at: new Date().toISOString(),
  }));

  const winner = artboards[0];
  const sessionPrefix = isFollowingExisting
    ? "Auto (On-Brand)"
    : isFresh
      ? "Auto (Fresh)"
      : "Auto (Starter)";

  const session: DesignCanvasSession = {
    id: makeAutoId("dsess"),
    title: `${sessionPrefix} · ${project.name} (${kind === "scene3d" ? "3D" : "UI"})`,
    canvas_kind: kind,
    project_id: project.id,
    prompt: cleanGoal,
    locked_artboard_id: isFresh ? null : winner.id,
    artboards,
    pins: [],
    updated_at: new Date().toISOString(),
  };

  const savedSession = await saveDesignSession(session);

  let writtenFiles: string[] = [];
  let createdStarterLanguage = false;

  // Only write/lock `.oalo/design/` when establishing a brand-new starter Design Language.
  // - If following an existing Design Language, preserve the repo's locked tokens intact.
  // - If running in Fresh mode, keep the standalone exploration in Design Studio without clobbering global tokens.
  if (!isFollowingExisting && !isFresh) {
    const bundle = compileDesignLockBundle(winner, winner.title);
    const lockRes = await lockDesignToRepo({
      repo_path: project.path,
      ...bundle,
    });
    writtenFiles = lockRes.written_files;
    createdStarterLanguage = true;
  }

  const promptDirective = isFollowingExisting
    ? `[Auto-Logged On-Brand Design: follows active Design Language "${existingName}" in .oalo/design/DESIGN.md + theme.css; screen decision logged in Design Studio ("${savedSession.title}")]`
    : isFresh
      ? `[Auto-Logged Fresh Design Direction (Ignoring Existing Design Language): "${winner.title}" — ${winner.rationale}; standalone canvas logged in Design Studio ("${savedSession.title}"). Do not modify global .oalo/design/ tokens unless explicitly asked.]`
      : `[Auto-Logged Starter Design Language: "${winner.title}" saved in Design Studio ("${savedSession.title}") & locked in .oalo/design/DESIGN.md + theme.css — follow its tokens strictly]`;

  return {
    session: savedSession,
    winner,
    writtenFiles,
    kind,
    languageMode,
    usedExistingLanguage: isFollowingExisting,
    createdStarterLanguage,
    promptDirective,
  };
}
