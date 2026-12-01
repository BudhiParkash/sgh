import { expect, test } from "@playwright/test";

test.describe("homepage (API unavailable → honest empty states)", () => {
  test("renders the static header, feature shortcuts and empty tournament state", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("all in one place");
    await expect(page.getByRole("link", { name: /Join a custom room/ })).toHaveAttribute("href", "/custom-rooms");
    await expect(page.getByRole("heading", { name: "What do you want to do?" })).toBeVisible();
    for (const [name, href] of [["Tournaments", "/tournaments"], ["Find Squad", "/squad-finder"], ["Sensitivity", "/sensitivity"]]) {
      await expect(page.getByRole("region", { name: "What do you want to do?" }).getByRole("link", { name: new RegExp(name!) })).toHaveAttribute("href", href!);
    }
    await expect(page.getByRole("heading", { name: "Featured tournaments", exact: true })).toBeVisible();
    await expect(page.getByText("No featured tournaments right now")).toBeVisible();
    // Sections without data are hidden, never filled with placeholders
    await expect(page.getByRole("heading", { name: "Latest gaming news" })).toHaveCount(0);
  });

  test("content is visible without JavaScript", async ({ browser }) => {
    const ctx = await browser.newContext({ javaScriptEnabled: false });
    const page = await ctx.newPage();
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByRole("heading", { name: "What do you want to do?" })).toBeVisible();
    await ctx.close();
  });

  test("no console errors on load (besides expected API fetch failures)", async ({ page }) => {
    const errors: string[] = [];
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto("/");
    await page.waitForTimeout(3000);
    expect(errors.filter((e) => !/api\/v1|Failed to load resource/.test(e))).toEqual([]);
  });

  test("no 3D canvas and no layout shift", async ({ page }) => {
    await page.goto("/");
    await page.waitForTimeout(1500);
    await expect(page.locator("canvas")).toHaveCount(0);
    const cls = await page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          let v = 0;
          new PerformanceObserver((l) => {
            for (const e of l.getEntries() as (PerformanceEntry & { value: number; hadRecentInput: boolean })[]) if (!e.hadRecentInput) v += e.value;
          }).observe({ type: "layout-shift", buffered: true });
          setTimeout(() => resolve(v), 500);
        }),
    );
    expect(cls).toBeLessThan(0.05);
  });

  test("phones get the bottom tab bar", async ({ page, isMobile }) => {
    test.skip(!isMobile, "phone layout only");
    await page.goto("/");
    const tabs = page.getByRole("navigation", { name: "Quick links" });
    await expect(tabs).toBeVisible();
    await expect(tabs.getByRole("link", { name: "Squad" })).toHaveAttribute("href", "/squad-finder");
  });
});
