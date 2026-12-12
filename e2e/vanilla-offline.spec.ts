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

    // Top-level navigation tabs are visible
    await expect(page.getByRole("button", { name: /^Chat$/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Models$/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Design$/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /Harmony & Code/i })).toBeVisible();

    // No connected Base chip should claim a Base is online in vanilla mode
    await expect(page.getByText("acme-studio")).toHaveCount(0);

    // Cycle through every view cleanly
    await page.getByRole("button", { name: /^Models$/i }).click();
    await expect(page.getByText(/Oalo Native Runtime/i)).toBeVisible();

    await page.getByRole("button", { name: /^Design$/i }).click();
    await expect(page.getByText(/2D UI/i).first()).toBeVisible();

    await page.getByRole("button", { name: /Harmony & Code/i }).click();
    await expect(page.getByText("demo-fitness-app").first()).toBeVisible();

    await page.getByRole("button", { name: /^Chat$/i }).click();
    expect(errors).toEqual([]);
  });

  test("Local Chat streams once without doubled tokens or undefined fenced action blocks", async ({ page }) => {
    await installTauriMock(page, { mode: "vanilla" });
    await page.goto("/");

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

    await page.getByRole("button", { name: /^Design$/i }).click();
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
});
