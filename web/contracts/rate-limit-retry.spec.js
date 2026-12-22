import { expect, test } from "@playwright/test";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { platforms } from "./platforms.js";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const origin = "http://inbox.test";

test.beforeEach(async ({ page }) => {
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/favicon.ico") return route.fulfill({ status: 204 });
    return route.fulfill({ path: join(dist, url.pathname === "/" ? "index.html" : url.pathname) });
  });
  // The engine keeps the banner until it receives retryRateLimit, as the real one keeps its pause.
  await page.addInitScript(() => {
    window.__actions = [];
    let paused = true;
    window.__TAURI__ = {
      event: { listen: async () => {} },
      core: {
        async invoke(command, args) {
          if (command === "desktop_take_links") return [];
          if (command === "desktop_system_symbols") return {};
          if (command !== "mergeright") return;
          if (args.action === "retryRateLimit") {
            window.__actions.push(args.action);
            paused = false;
            return true;
          }
          if (args.action === "snapshot") {
            return {
              accounts: 1, enabledAccounts: 1, sections: {}, filters: [], tray: { attentionCount: 0 },
              banner: paused ? ["Rate limited: octo. Waiting for the budget to reset."] : [],
              buckets: [{ id: "needsMyReview", title: "Needs my review", total: 0, shown: 0 }],
            };
          }
        },
      },
    };
  });
});

for (const [platform, profile] of Object.entries(platforms)) test.describe(platform, () => {
  test.use(profile);

  test("Retry now on the rate-limit banner asks the engine to drop its pause", async ({ page }) => {
    await page.goto(origin);
    const banner = page.getByText("Rate limited: octo.");
    await expect(banner).toBeVisible();
    const retry = page.getByRole("button", { name: "Retry now" });
    if (profile.isMobile) await retry.tap();
    else await retry.click();
    await expect(banner).toBeHidden();
    expect(await page.evaluate(() => window.__actions)).toEqual(["retryRateLimit"]);
  });
});
