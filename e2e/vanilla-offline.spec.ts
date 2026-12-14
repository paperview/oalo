import { test, expect } from "@playwright/test";
import { installTauriMock } from "./tauriMock";

test.describe("Oalo Desktop — Vanilla Offline Mode (No Base)", () => {
  test("boots cleanly offline, navigates all views with zero console/page errors", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    await installTauriMock(page, { mode: "vanilla", runtimeInstalled: true });
    await page.goto("/");

    // Top-level navigation tabs are visible (starts on Home hub)
    const nav = page.locator("header nav");
    await expect(nav.getByRole("button", { name: /^Home$/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /Start Building Wizard/i })).toBeVisible();
    await expect(nav.getByRole("button", { name: /^Chat$/i })).toBeVisible();
    await expect(nav.getByRole("button", { name: /^Models$/i })).toBeVisible();
    await expect(nav.getByRole("button", { name: /^Design$/i })).toBeVisible();
    await expect(nav.getByRole("button", { name: /Harmony & Code/i })).toBeVisible();

    // No connected Base chip should claim a Base is online in vanilla mode
    await expect(page.getByText("acme-studio")).toHaveCount(0);

    // Cycle through every view cleanly
    await nav.getByRole("button", { name: /^Models$/i }).click();
    await expect(page.getByText(/Oalo Native Runtime/i)).toBeVisible();

    await nav.getByRole("button", { name: /^Design$/i }).click();
    await expect(page.getByText(/2D UI/i).first()).toBeVisible();

    await nav.getByRole("button", { name: /Harmony & Code/i }).click();
    await expect(page.getByText("demo-fitness-app").first()).toBeVisible();

    await nav.getByRole("button", { name: /^Chat$/i }).click();
    expect(errors).toEqual([]);
  });

  test("Local Chat streams once without doubled tokens or undefined fenced action blocks", async ({ page }) => {
    await installTauriMock(page, { mode: "vanilla" });
    await page.goto("/");
    await page.getByRole("button", { name: /^Chat$/i }).click();

    // Verify local model is loaded and zero hosted Base models appear
    await expect(page.getByText(/Gemini 4 Argon/i)).toHaveCount(0);

    const input = page.locator("textarea").first();
    await input.fill("Help me design a local workout tracker");
    await input.press("Enter");

    // Assistant response renders cleanly
    await expect(page.getByText("Here is your clean local architecture:")).toBeVisible();
    await expect(page.getByText("Zero doubled tokens verified.")).toBeVisible();

    // Regression: <oalo-action> card renders as an action button, NEVER a broken "undefined" code block
    await expect(page.getByRole("button", { name: /Design Workout UI/i })).toBeVisible();
    await expect(page.locator("pre code", { hasText: /^undefined$/ })).toHaveCount(0);

    // Regression: no doubled words like "HereHere's's"
    const bodyText = await page.locator("main, body").first().innerText();
    expect(bodyText).not.toContain("HereHere");
    expect(bodyText).not.toContain("Zero Zero");
  });

  test("Models view manages built-in Oalo Runtime, native context window, and Ollama GGUF migration", async ({ page }) => {
    await installTauriMock(page, { mode: "vanilla", runtimeInstalled: false, ollamaCandidates: true });
    await page.goto("/");

    await page.getByRole("button", { name: /^Models$/i }).click();

    // One-click runtime installer visible when missing
    const installBtn = page.getByRole("button", { name: /Install Oalo Runtime/i });
    await expect(installBtn).toBeVisible();
    await installBtn.click();

    // After install, shows installed status + context selector
    await expect(page.getByText(/b5120/i).first()).toBeVisible();

    // Change Context Window preference and verify IPC invocation
    const ctxSelect = page.locator("select").filter({ hasText: /Model Native Max/i }).first();
    await expect(ctxSelect).toBeVisible();
    await ctxSelect.selectOption("65536");

    // Ollama GGUF migrator shows discovered model and imports it
    await expect(page.getByText("qwen3:8b")).toBeVisible();
    await page.getByRole("button", { name: /^Copy$/i }).first().click();

    const invoked = await page.evaluate(() =>
      (window as any).__OALO_MOCK_STATE__.invoked.map((i: any) => i.cmd),
    );
    expect(invoked).toContain("runtime_install");
    expect(invoked).toContain("runtime_set_ctx_size");
    expect(invoked).toContain("models_import_ollama");
  });

  test("Workbench Harmony configures multi-squad pipeline and attaches per-role Skills", async ({ page }) => {
    await installTauriMock(page, { mode: "vanilla" });
    await page.goto("/");

    await page.getByRole("button", { name: /Harmony & Code/i }).click();
    await expect(page.getByText("demo-fitness-app").first()).toBeVisible();

    // Switch to Harmony Squad view inside Workbench
    await page.getByRole("button", { name: /Harmony Squad/i }).first().click();

    // Multi-Squad selector & mechanical guardrails are visible
    await expect(page.getByText(/Owned paths lock/i)).toBeVisible();
    await expect(page.getByText(/Verify gate/i)).toBeVisible();

    const squadsSelect = page.locator("select").filter({ hasText: /Multi-Squad Pipeline/i }).first();
    await expect(squadsSelect).toBeVisible();
    await squadsSelect.selectOption("pr_review");

    // Existing Architect skill chip `oalo` is rendered; attach `security-audit` skill to Executors
    await expect(page.getByTitle("Remove skill oalo")).toBeVisible();
    const skillPickers = page.locator("select").filter({ hasText: /\+ skill/i });
    await expect(skillPickers.first()).toBeVisible();
    await skillPickers.nth(1).selectOption("security-audit");

    await expect(page.getByTitle("Remove skill security-audit")).toBeVisible();

    // Distill Harness button invokes backend distiller and displays banner
    await page.getByRole("button", { name: /Distill Harness/i }).click();
    await expect(page.getByText(/Distilled 1 new guardrail/i)).toBeVisible();

    const savedSquad = await page.evaluate(() => (window as any).__OALO_MOCK_STATE__.squad);
    expect(savedSquad.pipeline_mode).toBe("pr_review");
    expect(savedSquad.executor.skills).toContain("security-audit");
  });

  test("Design Studio generates local 2D UI directions and switches to 3D Scene mode offline", async ({ page }) => {
    await installTauriMock(page, { mode: "vanilla" });
    await page.goto("/");

    await page.locator("header nav").getByRole("button", { name: /^Design$/i }).click();
    await expect(page.getByRole("button", { name: /\+ 2D UI/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /\+ 3D Scene/i })).toBeVisible();

    // Trigger 4-direction generation with a local prompt via Enter
    const promptInput = page.locator("input[placeholder], textarea[placeholder]").first();
    await promptInput.fill("Minimalist dark workout dashboard");
    await promptInput.press("Enter");

    // Wait for artboards to render via design:done events
    await expect(page.locator("iframe").first()).toBeVisible();

    // Create a 3D Scene canvas offline
    await page.getByRole("button", { name: /\+ 3D Scene/i }).click();
    await expect(page.getByText(/3D Scene Lab|3D Core/i).first()).toBeVisible();
  });

  test("Design Canvas Handoff & Harmony Design Gate round-trip (Chat & Harmony -> Design Studio -> Lock -> Return)", async ({
    page,
  }) => {
    await installTauriMock(page, {
      mode: "vanilla",
      chatReplyChunks: [
        "Here are two strong directions for your dashboard.\n\n",
        '<oalo-action>{"type":"open_design","title":"Explore Telemetry UI","prompt":"Dark telemetry dashboard","suggestions":["Obsidian teal instrument UI","Editorial minimal light canvas"]}</oalo-action>',
      ],
    });

    await page.goto("/");
    await page.getByRole("button", { name: /^Chat$/i }).click();

    // 1. Chat shows Design Canvas toggle active by default
    await expect(page.getByRole("button", { name: /Design Canvas/i })).toBeVisible();

    // 2. Ask a design question -> assistant renders clickable suggestion chips
    const composer = page.locator("textarea").first();
    await composer.fill("Design a telemetry dashboard for my app");
    await composer.press("Enter");

    await expect(page.getByText("Explore Telemetry UI")).toBeVisible();
    await expect(page.getByRole("button", { name: "Obsidian teal instrument UI" })).toBeVisible();

    // 3. Click a suggestion chip -> opens Design Studio with Handoff banner & suggestions
    await page.getByRole("button", { name: "Obsidian teal instrument UI" }).click();
    await expect(page.getByText(/Design Canvas Handoff/i)).toBeVisible();
    await expect(page.getByRole("button", { name: "Editorial minimal light canvas" })).toBeVisible();

    // 4. Switch to Workbench -> Harmony and verify Design Gate intercepts visual 3D goals
    await page.getByRole("button", { name: /Harmony & Code/i }).click();
    await page.getByRole("button", { name: /Harmony Squad/i }).first().click();

    const harmonyInput = page.locator('input[placeholder*="Describe a feature or refactor"]');
    await harmonyInput.fill("Build a 3D arena dashboard with custom lighting");
    await page.getByRole("button", { name: /Plan Wave/i }).click();

    // Design Gate pauses and offers 3D Scene Canvas + suggested directions
    await expect(page.getByText(/Design Gate: Lock a 3D Scene direction first/i)).toBeVisible();
    await expect(page.getByRole("button", { name: /Open in Design Studio/i }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: /Skip Gate & Plan Now/i })).toBeVisible();

    // 5. Open in Design Studio -> Lock winner -> Return to Harmony with locked design prompt
    await page.getByRole("button", { name: /Open in Design Studio/i }).first().click();
    await expect(page.getByText(/Harmony Design Gate/i)).toBeVisible();

    await page.getByRole("button", { name: /Lock/i }).first().click();
    const returnBtn = page.getByRole("button", { name: /Return to Harmony & Plan Build/i });
    await expect(returnBtn).toBeVisible();

    await returnBtn.click();
    await expect(harmonyInput).toHaveValue(/Locked Design System:/i);
  });

  test("Home hub & Start Building Wizard auto-logs design decisions into a selectable Design Studio canvas", async ({
    page,
  }) => {
    await installTauriMock(page, { mode: "vanilla" });
    await page.goto("/");

    // Home landing shows 2-step Design Language -> Start Building path + tracked app
    await expect(page.getByText(/Establish a Design Language/i)).toBeVisible();
    await expect(page.getByText("demo-fitness-app").first()).toBeVisible();
    await page.getByRole("button", { name: /Start Building Wizard/i }).click();

    // Step 1: Enter a visual goal
    await page.locator("textarea").first().fill("Build a sleek dark workout analytics dashboard");
    await page.getByRole("button", { name: /^Next$/i }).click();

    // Step 2: Pick Auto (Hands-Off) mode -> advances to Step 3 with Auto-Log pre-selected
    await page.getByRole("button", { name: /Auto \(Hands-Off\)/i }).click();
    await page.getByRole("button", { name: /^Next$/i }).click();

    // Step 3: Verify Design Language awareness (offer to create first + Fresh Direction option)
    await expect(page.getByText(/No Design Language locked yet/i)).toBeVisible();
    await expect(page.getByRole("button", { name: /Create Design Language first/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /Auto-Log \(Fresh Direction/i })).toBeVisible();

    // Click Auto-Log Starter & Launch Harmony
    await page.getByRole("button", { name: /Auto-Log Starter & Launch Harmony/i }).click();

    // Lands in Harmony with the auto-logged starter design language directive
    const harmonyInput = page.locator('input[placeholder*="Describe a feature or refactor"]');
    await expect(harmonyInput).toHaveValue(/Auto-Logged Starter Design Language:/i);

    // The Harmony Graph itself displays the visual Design Origin node wired into Wave 1
    const designNode = page.getByTestId("harmony-design-origin-node");
    await expect(designNode).toBeVisible();
    await expect(designNode.getByText(/design tokens → wave 1|Open in Design Studio/i).first()).toBeVisible();
    await expect(designNode.getByRole("button", { name: /Open in Design Studio/i })).toBeVisible();

    // Go back to Home -> the auto-logged Design Studio canvas is listed & selectable!
    await page.getByRole("button", { name: /^Home$/i }).click();
    const loggedCanvasBtn = page
      .getByRole("button", { name: /Auto \(Starter\) · demo-fitness-app/i })
      .first();
    await expect(loggedCanvasBtn).toBeVisible();
    await loggedCanvasBtn.click();

    // Opens directly into Design Studio on that exact auto-logged canvas
    await expect(page.getByText(/Auto \(Starter\) · demo-fitness-app/i).first()).toBeVisible();
  });

  test("Local Chat supports photo multimodal vision attachments, base64 decode, and guided local shell approval", async ({
    page,
  }) => {
    await installTauriMock(page, {
      mode: "vanilla",
      chatReplyChunks: [
        "I see your photo and payload file. Let's decode the base64 payload and inspect the folder:\n\n",
        '<oalo-action>{"type":"base64_transform","title":"Decode Secret Payload","mode":"decode","text":"SGVsbG8gZnJvbSBPYWxvIERlc2t0b3Ah"}</oalo-action>\n',
        '<oalo-action>{"type":"run_command","title":"Count JSON Items","command":"jq length items.json"}</oalo-action>',
      ],
    });
    await page.goto("/");
    await page.getByRole("button", { name: /^Chat$/i }).click();

    // 1. Attach a real 1x1 PNG photo via the file input -> renders Vision thumbnail chip
    const tinyPng = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
      "base64",
    );
    const fileInput = page.locator('input[type="file"]').first();
    await fileInput.setInputFiles({
      name: "board-photo.png",
      mimeType: "image/png",
      buffer: tinyPng,
    });

    await expect(page.getByTestId("pending-attachment-image")).toBeVisible();
    await expect(page.getByText(/board-photo\.png/i)).toBeVisible();
    await expect(page.getByText(/Vision/i)).toBeVisible();

    // 2. Send message -> verifies multimodal image_url was passed into stream_chat
    const composer = page.locator("textarea").first();
    await composer.fill("What is in this photo, and decode the base64 payload?");
    await composer.press("Enter");

    const sentReq = await page.evaluate(() => (window as any).__lastStreamChatReq);
    const lastUserMsg = sentReq?.messages?.[sentReq.messages.length - 1];
    expect(lastUserMsg?.images?.length).toBe(1);
    expect(lastUserMsg?.images?.[0]?.data_url).toContain("data:image/png;base64,");

    // 3. Base64 Decode card runs cleanly and shows decoded output
    const b64Card = page.getByTestId("local-tool-card-base64_transform");
    await expect(b64Card).toBeVisible();
    await b64Card.getByRole("button", { name: /^Run$/i }).click();
    await expect(b64Card.getByText("Hello from Oalo Desktop!")).toBeVisible();
    await expect(b64Card.getByRole("button", { name: /Send Result to Assistant/i })).toBeVisible();

    // 4. Local Shell card requires explicit "Approve & Run" by default -> executes on click
    const cmdCard = page.getByTestId("local-tool-card-run_command");
    await expect(cmdCard).toBeVisible();
    await cmdCard.getByRole("button", { name: /Approve & Run/i }).click();
    await expect(cmdCard.getByText(/ran: jq length items\.json/i)).toBeVisible();
  });
});
