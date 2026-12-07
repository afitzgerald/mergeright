// Builds the whole ui/ app into web/dist/, which Tauri embeds. (The repo-root dist/ holds release packages.)
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";

const webDir = fileURLToPath(new URL(".", import.meta.url));
const ui = resolve(webDir, "../ui");
const require = createRequire(import.meta.url);
const controls = require.resolve("glass-controls");

// chrome-boot.js must stay a classic script (the CSP allows only 'self'), so serve and emit it as a plain file.
const chromeBoot = {
  name: "chrome-boot",
  configureServer: server => { server.middlewares.use("/chrome-boot.js", (_req, res) => {
    res.setHeader("content-type", "text/javascript");
    res.end(readFileSync(resolve(dirname(controls), "chrome-boot.js")));
  }); },
  generateBundle() {
    this.emitFile({ type: "asset", fileName: "chrome-boot.js", source: readFileSync(resolve(dirname(controls), "chrome-boot.js")) });
  },
};

export default defineConfig({
  root: ui,
  cacheDir: resolve(webDir, "node_modules/.vite"),
  define: { "import.meta.dev": "false" },
  // ui/ sits outside web/, so bare imports resolve here. A linked package must not bring its own copies.
  resolve: {
    dedupe: ["vue", "reka-ui"],
    alias: [
      ...["vue", "reka-ui"].map(name => ({ find: new RegExp(`^${name}$`), replacement: resolve(webDir, "node_modules", name) })),
      { find: /^glass-controls$/, replacement: controls },
      { find: /^glass-controls\//, replacement: `${dirname(controls)}/` },
    ],
  },
  // The contracts serve the linked package from outside ui/.
  server: { fs: { allow: [resolve(webDir, "..")] } },
  plugins: [vue(), chromeBoot],
  build: {
    outDir: resolve(webDir, "dist"),
    emptyOutDir: true,
    modulePreload: false,
    rollupOptions: {
      input: Object.fromEntries(
        ["index", "settings-window", "tray-window", "label-window", "mermaid-frame"].map(name => [name, resolve(ui, `${name}.html`)]),
      ),
    },
  },
});
