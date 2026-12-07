import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./contracts",
  fullyParallel: true,
  use: {
    viewport: { width: 900, height: 600 },
    serviceWorkers: "block",
  },
  projects: [
    { name: "chromium", use: { browserName: "chromium" } },
    { name: "webkit", use: { browserName: "webkit" } },
  ],
});
