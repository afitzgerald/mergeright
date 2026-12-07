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

// Classic scripts and their notices, served and emitted as plain files at these paths (the CSP allows only 'self').
// Mermaid is the npm "tiny" build, as in Moomux: no mindmap, architecture diagrams or KaTeX.
const mermaid = resolve(webDir, "node_modules/@mermaid-js/tiny");
const plainFiles = {
  "chrome-boot.js": resolve(dirname(controls), "chrome-boot.js"),
  "vendor/mermaid.min.js": resolve(mermaid, "dist/mermaid.tiny.js"),
  "vendor/mermaid-LICENSE.txt": resolve(mermaid, "LICENSE"),
  "vendor/mermaid-THIRD_PARTY_NOTICES.txt": resolve(mermaid, "THIRD_PARTY_NOTICES"),
};
const plain = {
  name: "plain-files",
  configureServer: server => {
    for (const [path, source] of Object.entries(plainFiles)) server.middlewares.use(`/${path}`, (_req, res) => {
      res.setHeader("content-type", path.endsWith(".js") ? "text/javascript" : "text/plain");
      res.end(readFileSync(source));
    });
  },
  generateBundle() {
    for (const [fileName, source] of Object.entries(plainFiles)) this.emitFile({ type: "asset", fileName, source: readFileSync(source) });
  },
};

// Playwright reuses keep-alive sockets for the contracts' route.fetch calls, and Node closes an idle one after
// 5 s, so a burst of requests races the close (ECONNRESET, EPIPE) and fails a random few tests. Keep them open.
const keepAlive = {
  name: "keep-alive",
  configureServer: server => { if (server.httpServer) server.httpServer.keepAliveTimeout = 120_000; },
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
  // The dependency scan misses reka-ui (the alias hides it) and the dev server then bundles it on first use,
  // reloads every page and fails the requests in flight (ECONNRESET). Bundle it up front.
  optimizeDeps: { include: ["reka-ui"] },
  // The contracts serve the linked package from outside ui/.
  server: { fs: { allow: [resolve(webDir, "..")] } },
  plugins: [vue(), plain, keepAlive],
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
