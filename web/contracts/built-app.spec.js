import { expect, test } from "@playwright/test";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { platforms } from "./platforms.js";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const origin = "http://inbox.test";

test.beforeEach(async ({ page }) => {
  // Serve only the files Tauri embeds. A missing chunk must not fall back to Vite.
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/favicon.ico") return route.fulfill({ status: 204 });
    return route.fulfill({ path: join(dist, url.pathname === "/" ? "index.html" : url.pathname) });
  });
  await page.addInitScript(() => {
    window.__TAURI__ = {
      event: { listen: async () => {} },
      core: {
        async invoke(command, args) {
          if (command === "desktop_take_links") return [];
          if (command === "desktop_system_symbols") return {};
          if (command === "mergeright" && args.action === "snapshot") {
            return {
              accounts: 1, enabledAccounts: 1, sections: {}, filters: [], tray: { attentionCount: 0 },
              buckets: [
                { id: "needsMyReview", title: "Needs my review", total: 0, shown: 0 },
                { id: "mine", title: "Mine", total: 0, shown: 0 },
              ],
            };
          }
        },
      },
    };
  });
});

for (const [platform, profile] of Object.entries(platforms)) test.describe(platform, () => {
  test.use(profile);

  test("the built app opens the inbox and switches buckets", async ({ page }) => {
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(origin);
    await expect(page.getByRole("heading", { name: "Nothing waiting on you." })).toBeVisible();
    const nav = page.locator(profile.isMobile ? "#bottom-tabs" : "#buckets");
    const mine = nav.getByRole("button", { name: "Mine" });
    if (profile.isMobile) await mine.tap();
    else await mine.click();
    await expect(mine).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("heading", { name: "No open pull requests." })).toBeVisible();
    expect(errors).toEqual([]);
  });

  if (profile.isMobile) test("phone tab labels stay visible while the inbox scrolls", async ({ page }, info) => {
    await page.goto(origin);
    const rows = page.locator("#rows");
    await rows.evaluate(element => {
      const filler = document.createElement("div");
      filler.style.height = "2000px";
      element.append(filler);
      element.scrollTop = 100;
      element.dispatchEvent(new Event("scroll"));
    });
    expect(await rows.evaluate(element => element.scrollTop)).toBeGreaterThan(8);
    const nav = page.locator("#bottom-tabs");
    for (const label of ["Review", "Mine", "Watching", "Settings"]) {
      await expect(nav.getByRole("button", { name: label }).locator("span:not(.glyph, .badge)")).toBeVisible();
    }
    if (process.env.TAB_LABEL_SHOTS && platform === "iPhone") {
      for (const scheme of ["light", "dark"]) {
        await page.emulateMedia({ colorScheme: scheme });
        await nav.screenshot({ path: join(process.env.TAB_LABEL_SHOTS, `${info.project.name}-${scheme}.png`) });
      }
    }
  });
});
