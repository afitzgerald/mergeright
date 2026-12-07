import { defineConfig } from "@playwright/test";

// CONTRACT_PORT lets several checkouts run the contracts at once.
const port = process.env.CONTRACT_PORT ?? "4173";
process.env.CONTRACT_ORIGIN = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "./contracts",
  fullyParallel: true,
  webServer: { command: `npx vite --host 127.0.0.1 --port ${port} --strictPort`, url: `${process.env.CONTRACT_ORIGIN}/app.css`, reuseExistingServer: false },
  use: {
    viewport: { width: 900, height: 600 },
    serviceWorkers: "block",
  },
  projects: [
    { name: "chromium", use: { browserName: "chromium" } },
    { name: "webkit", use: { browserName: "webkit" } },
  ],
});
