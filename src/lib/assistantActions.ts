export type AssistantActionKind =
  | "open_design"
  | "branch_3d"
  | "start_thread"
  | "plan_harmony"
  | "open_base";

export type HarmonyCardRunMode = "guided" | "auto";
export type HarmonyCardDesignMode = "canvas" | "auto_on_brand" | "auto_fresh" | "skip";

export interface AssistantActionCard {
  type: AssistantActionKind;
  title: string;
  prompt?: string;
  layer?: "all" | "lighting" | "environment" | "materials" | "entities";
  reason?: string;
  suggestions?: string[];
  kind?: "ui" | "scene3d";
  runMode?: HarmonyCardRunMode;
  designMode?: HarmonyCardDesignMode;
}

export interface VisualDesignAnalysis {
  isVisual: boolean;
  kind: "ui" | "scene3d";
  suggestions: string[];
}

const SCENE_3D_RE =
  /\b(3d|three\.?js|webgl|shader|scene|arena|world|terrain|lighting|environment|skybox|camera|mesh|material|particle|volumetric)\b/i;
const VISUAL_UI_RE =
  /\b(ui|ux|design|layout|landing page|homepage|dashboard|screen|interface|theme|palette|typography|branding|style|redesign|hero|sidebar|navbar|modal|card|onboarding|pricing page|visual|aesthetic|dark mode|light mode)\b/i;

export function analyzeVisualDesignGoal(prompt: string): VisualDesignAnalysis {
  const clean = prompt.trim();
  if (!clean) {
    return { isVisual: false, kind: "ui", suggestions: [] };
  }
  const is3d = SCENE_3D_RE.test(clean);
  const isUi = VISUAL_UI_RE.test(clean);
  if (!is3d && !isUi) {
    return { isVisual: false, kind: "ui", suggestions: [] };
  }

  const subject = clean.length > 90 ? `${clean.slice(0, 87).trim()}...` : clean;
  if (is3d) {
    return {
      isVisual: true,
      kind: "scene3d",
      suggestions: [
        `Atmospheric twilight lighting & volumetric fog for: ${subject}`,
        `High-contrast studio rim-lit showcase for: ${subject}`,
        `Stylized low-poly / clean architectural materials for: ${subject}`,
      ],
    };
  }
  return {
    isVisual: true,
    kind: "ui",
    suggestions: [
      `Editorial minimal light canvas with sharp typography for: ${subject}`,
      `Obsidian instrument-grade dark UI with teal accents for: ${subject}`,
      `Warm tactile studio layout with generous whitespace for: ${subject}`,
    ],
  };
}

export function buildUnifiedAssistantSystemPrompt(opts: {
  baseSystemPrompt: string;
  workspacePreamble?: string | null;
  activeAppName?: string | null;
  designHandoffMode?: boolean;
}): string {
  const sections: string[] = [opts.baseSystemPrompt.trim()];

  if (opts.workspacePreamble?.trim()) {
    sections.push(opts.workspacePreamble.trim());
  }

  const deferDesign = opts.designHandoffMode ?? true;
  const designGuidance = deferDesign
    ? `\n- DESIGN CANVAS HANDOFF MODE (ACTIVE): Whenever the user asks a visual, UI, layout, branding, palette, or 3D scene design question, do NOT write long CSS/HTML walls or guess aesthetics only in text. Instead:
  1. Propose 2-3 crisp, opinionated visual direction suggestions (briefly explaining palette, hierarchy, or lighting/mood).
  2. ALWAYS end with an <oalo-action> block using "open_design" (for 2D UI) or "branch_3d" (for 3D scenes) including a "suggestions" array of 2-3 short clickable direction strings so the user can open Design Studio immediately and iterate variations on the infinite canvas.`
    : "";

  sections.push(
    `[Oalo Desktop Orchestrator Actions]
You run inside Oalo Desktop alongside Design Studio (2D UI + 3D Scene Builder), isolated Worktree Threads, and Local Harmony multi-agent squads.${
      opts.activeAppName ? ` Active App: "${opts.activeAppName}".` : " No active App is currently selected."
    }${designGuidance}
- For normal non-visual Q&A, explanations, or brainstorming, answer directly in clean markdown with NO action tags.
- When it genuinely helps the user take the next step, append one concise <oalo-action>{...}</oalo-action> JSON block at the end of your reply (do NOT wrap <oalo-action> inside markdown \`\`\` code fences):
  1. Visual / UI exploration:
     <oalo-action>{"type":"open_design","title":"Explore UI Directions","prompt":"concise design brief","suggestions":["Direction 1: ...","Direction 2: ...","Direction 3: ..."]}</oalo-action>
  2. 3D scene / lighting / environment iteration:
     <oalo-action>{"type":"branch_3d","title":"Iterate 3D Scene","layer":"all","prompt":"concise 3D brief","suggestions":["Mood 1: ...","Mood 2: ...","Mood 3: ..."]}</oalo-action>
  3. Focused 1-2 file edit or bug fix (isolated git worktree thread):
     <oalo-action>{"type":"start_thread","title":"Fix Rate Limiter","prompt":"concrete task instructions"}</oalo-action>
  4. Sizeable multi-file feature or refactor (Local Harmony multi-agent DAG):
     <oalo-action>{"type":"plan_harmony","title":"Build Billing + Tests","prompt":"full feature spec"}</oalo-action>
  5. ONLY if the user explicitly asks about hosted Auth, Postgres, Realtime Sync, Payments, Email, Private Git, Permissioned Knowledge Graphs (canons, world-building, legal/policy databases, tiered member knowledge, shared multi-agent memory), or Live Deployment and has no Base:
     <oalo-action>{"type":"open_base","title":"Explore Oalo Base","reason":"short factual reason"}</oalo-action>
- Never invent fake action types. Keep JSON strictly valid on a single line.`,
  );

  return sections.join("\n\n");
}

const VALID_TYPES = new Set<AssistantActionKind>([
  "open_design",
  "branch_3d",
  "start_thread",
  "plan_harmony",
  "open_base",
]);

export function parseAssistantActions(content: string): {
  cleanContent: string;
  actions: AssistantActionCard[];
} {
  if (!content || !content.includes("<oalo-action>")) {
    return { cleanContent: content, actions: [] };
  }

  const actions: AssistantActionCard[] = [];
  const extractAction = (_full: string, inner: string) => {
    try {
      const parsed = JSON.parse(inner.trim()) as Partial<AssistantActionCard>;
      if (parsed.type && VALID_TYPES.has(parsed.type)) {
        const rawSugg = Array.isArray(parsed.suggestions)
          ? parsed.suggestions
              .map((s) => String(s || "").trim())
              .filter(Boolean)
              .slice(0, 4)
          : undefined;
        actions.push({
          type: parsed.type,
          title: String(parsed.title || defaultTitleFor(parsed.type)),
          prompt: parsed.prompt ? String(parsed.prompt) : undefined,
          layer: parsed.layer,
          reason: parsed.reason ? String(parsed.reason) : undefined,
          suggestions: rawSugg && rawSugg.length > 0 ? rawSugg : undefined,
          kind: parsed.kind === "scene3d" || parsed.kind === "ui" ? parsed.kind : undefined,
        });
      }
    } catch {
      // ignore partial/malformed JSON while streaming
    }
    return "";
  };

  const cleanContent = content
    // Handle models that mistakenly wrap <oalo-action> inside ```json ... ``` code fences
    .replace(
      /```[\w-]*\s*\n?\s*<oalo-action>\s*([\s\S]*?)\s*<\/oalo-action>\s*\n?\s*```/gi,
      extractAction,
    )
    .replace(/<oalo-action>\s*([\s\S]*?)\s*<\/oalo-action>/gi, extractAction)
    // Hide incomplete trailing tag (optionally inside an unclosed code fence) while streaming
    .replace(/(?:```[\w-]*\s*\n?\s*)?<oalo-action>[\s\S]*$/i, "")
    .trimEnd();

  return { cleanContent, actions };
}

function defaultTitleFor(kind: AssistantActionKind): string {
  switch (kind) {
    case "open_design":
      return "Open in Design Studio";
    case "branch_3d":
      return "Branch 3D Scene";
    case "start_thread":
      return "Start Worktree Thread";
    case "plan_harmony":
      return "Plan Harmony Wave";
    case "open_base":
      return "Connect Oalo Base";
  }
}
