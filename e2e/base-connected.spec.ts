import { test, expect } from "@playwright/test";
import { installTauriMock } from "./tauriMock";

test.describe("Oalo Desktop — Base-Connected Mode", () => {
  test("discovers connected Bases, switches Bases, toggles Local Model Bridge, and lists Base Bots", async ({ page }) => {
    await installTauriMock(page, { mode: "base" });
    await page.goto("/");

    // Connected Base chip is visible in the top bar
    const baseChip = page.getByRole("button", { name: /acme-studio/i }).first();
    await expect(baseChip).toBeVisible();
    await baseChip.click();

    // Oalo Base modal shows Base Bots & Permissioned Knowledge Graphs + Local Model Bridge
    await expect(page.getByText(/Fitness Coach KG/i)).toBeVisible();
    await expect(page.getByText(/Local Model Bridge/i)).toBeVisible();

    // Toggle Start Bridge -> Stop Bridge
    await page.getByRole("button", { name: /Start Bridge/i }).click();
    await expect(page.getByRole("button", { name: /Stop Bridge/i })).toBeVisible();

    // Opt-in Diagnostics & Bug Report submits sanitized report to connected Base
    await page.getByRole("button", { name: /Diagnostics & Bug Report/i }).click();
    await page.locator('textarea[placeholder*="Sync API"]').fill("Sync API returned 502 on orders");
    await page.getByRole("button", { name: /Send to Oalo Support/i }).click();
    await expect(page.getByTestId("diag-status")).toContainText("diag_test_001");

    const invoked = await page.evaluate(() =>
      (window as any).__OALO_MOCK_STATE__.invoked.map((i: any) => i.cmd),
    );
    expect(invoked).toContain("start_base_bridge");
    expect(invoked).toContain("base_list_bots");
    expect(invoked).toContain("diagnostics_submit_report");
  });

  test("exposes Oalo Base hosted models in Chat and opens Data Import modal (CSV / Folder / SQL)", async ({ page }) => {
    await installTauriMock(page, { mode: "base" });
    await page.goto("/");
    await page.getByRole("button", { name: /^Chat$/i }).click();

    // Open Chat's custom model picker popover and verify Hosted Base model appears
    await page.getByRole("button", { name: /Qwen3-14B-Q4_K_M\.gguf/i }).first().click();
    await expect(page.getByText(/Gemini 4 Argon/i).first()).toBeVisible();

    // Open Base modal -> Import Data modal
    await page.getByRole("button", { name: /acme-studio/i }).first().click();
    await page.getByRole("button", { name: /Import Data/i }).first().click();

    // All 3 import modes (Single File CSV/JSON/PDF, Batch Folder Upload, SQL Dump Restore) are reachable
    await expect(page.getByRole("button", { name: /Single File/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /Folder|Batch/i }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: /SQL/i }).first()).toBeVisible();
  });

  test("Workbench Harmony exposes Oalo Base hosted models in squad role pickers", async ({ page }) => {
    await installTauriMock(page, { mode: "base" });
    await page.goto("/");

    await page.getByRole("button", { name: /Harmony & Code/i }).click();
    await page.getByRole("button", { name: /Harmony Squad/i }).first().click();

    // Architect/Executor pickers include hosted Base models (Gemini 4 Argon, Claude Sonnet 4.6)
    const roleSelect = page.locator("select").filter({ hasText: /Gemini 4 Argon/i }).first();
    await expect(roleSelect).toBeVisible();
  });
});
