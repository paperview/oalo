export type AssistantActionKind =
  | "open_design"
  | "branch_3d"
  | "start_thread"
  | "plan_harmony"
  | "open_base";

export interface AssistantActionCard {
  type: AssistantActionKind;
  title: string;
  prompt?: string;
  layer?: "all" | "lighting" | "environment" | "materials" | "entities";
  reason?: string;
}

export function buildUnifiedAssistantSystemPrompt(opts: {
  baseSystemPrompt: string;
  workspacePreamble?: string | null;
  activeAppName?: string | null;
}): string {
  const sections: string[] = [opts.baseSystemPrompt.trim()];

  if (opts.workspacePreamble?.trim()) {
    sections.push(opts.workspacePreamble.trim());
  }

  sections.push(
    `[Oalo Desktop Orchestrator Actions]
You run inside Oalo Desktop alongside Design Studio (2D UI + 3D Scene Builder), isolated Worktree Threads, and Local Harmony multi-agent squads.${
      opts.activeAppName ? ` Active App: "${opts.activeAppName}".` : " No active App is currently selected."
    }
- For normal Q&A, explanations, or brainstorming, answer directly in clean markdown with NO action tags.
- ONLY when it genuinely helps the user take the next step, append one concise <oalo-action>{...}</oalo-action> JSON block at the end of your reply (do NOT wrap <oalo-action> inside markdown \`\`\` code fences):
  1. Visual / UI exploration:
     <oalo-action>{"type":"open_design","title":"Explore UI Directions","prompt":"concise design brief"}</oalo-action>
  2. 3D scene / lighting / environment iteration:
     <oalo-action>{"type":"branch_3d","title":"Iterate 3D Lighting","layer":"lighting","prompt":"concise 3D brief"}</oalo-action>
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
        actions.push({
          type: parsed.type,
          title: String(parsed.title || defaultTitleFor(parsed.type)),
          prompt: parsed.prompt ? String(parsed.prompt) : undefined,
          layer: parsed.layer,
          reason: parsed.reason ? String(parsed.reason) : undefined,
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
