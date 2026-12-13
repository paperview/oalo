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

export interface AutoDesignResult {
  session: DesignCanvasSession;
  winner: DesignArtboardRecord;
  writtenFiles: string[];
  kind: "ui" | "scene3d";
}

function makeAutoId(prefix: string) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * Automatically selects a visual design direction for a goal, logs ALL candidate
 * variations + rationales as a real selectable Design Studio canvas (`DesignCanvasSession`)
 * bound to `project.id`, and locks the winning direction into `<repo>/.oalo/design/` + `CLAUDE.md`.
 *
 * Even in hands-off Auto mode, users can open Design Studio later, inspect why the direction
 * was chosen, fork any alternative variation, nudge palettes/lighting, and re-lock.
 */
export async function autoPickAndLogDesign(
  project: ProjectRecord,
  goalPrompt: string,
  preferredKind?: "ui" | "scene3d",
): Promise<AutoDesignResult> {
  const analysis = analyzeVisualDesignGoal(goalPrompt);
  const kind: "ui" | "scene3d" = preferredKind ?? (analysis.isVisual ? analysis.kind : "ui");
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

  const artboards: DesignArtboardRecord[] = baseArtboards.map((ab, idx) => ({
    ...ab,
    id: makeAutoId(kind === "scene3d" ? "auto3d" : "autoui"),
    model_label: idx === 0 ? "auto-selected" : "auto-alternative",
    rationale:
      idx === 0
        ? `Auto-selected for "${shortTitle}". ${suggestions[0] || ab.rationale} (Open in Design Studio anytime to fork or iterate.)`
        : `Logged alternative #${idx + 1}: ${suggestions[idx] || ab.rationale}`,
    created_at: new Date().toISOString(),
  }));

  const winner = artboards[0];
  const session: DesignCanvasSession = {
    id: makeAutoId("dsess"),
    title: `Auto · ${project.name} (${kind === "scene3d" ? "3D" : "UI"})`,
    canvas_kind: kind,
    project_id: project.id,
    prompt: cleanGoal,
    locked_artboard_id: winner.id,
    artboards,
    pins: [],
    updated_at: new Date().toISOString(),
  };

  const savedSession = await saveDesignSession(session);
  const bundle = compileDesignLockBundle(winner, winner.title);
  const lockRes = await lockDesignToRepo({
    repo_path: project.path,
    ...bundle,
  });

  return {
    session: savedSession,
    winner,
    writtenFiles: lockRes.written_files,
    kind,
  };
}
