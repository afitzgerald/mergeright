import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./contracts",
  fullyParallel: true,
  webServer: { command: "npx vite --host 127.0.0.1 --port 4173 --strictPort", url: "http://127.0.0.1:4173/app.css", reuseExistingServer: false },
  use: {
    viewport: { width: 900, height: 600 },
    serviceWorkers: "block",
  },
  projects: [
    { name: "chromium", use: { browserName: "chromium" } },
    { name: "webkit", use: { browserName: "webkit" } },
  ],
});
