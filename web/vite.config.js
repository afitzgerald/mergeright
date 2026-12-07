// Builds MergeRight's Vue screens and the shared glass-controls into ui/vendor/row-menu/.
// Tauri embeds ui/ as is, so the output is committed and normal app builds need no npm step.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";

const webDir = fileURLToPath(new URL(".", import.meta.url));
const ui = resolve(webDir, "../ui");
const controls = createRequire(import.meta.url).resolve("glass-controls");

// MergeRight already ships these modules in ui/; the screens import them at runtime.
const hostModules = Object.fromEntries([
  "icons.js", "saved-filters.js", "position-picker.js", "sheet-handle.js", "markup.js", "ticket-data.js",
].map(file => [resolve(ui, file), `../../${file}`]));

export default defineConfig({
  root: webDir,
  define: { "import.meta.dev": "false" },
  // A linked local package must not bring its own copies.
  resolve: { dedupe: ["vue", "reka-ui"] },
  plugins: [vue(), {
    name: "emit-tokens-css",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "tokens.css", source: readFileSync(resolve(controls, "../tokens.css")) });
    },
  }],
  build: {
    outDir: resolve(ui, "vendor/row-menu"),
    emptyOutDir: true,
    modulePreload: false,
    minify: "esbuild",
    license: { fileName: "LICENSE.md" },
    rollupOptions: {
      input: {
        menu: controls,
        "saved-filters": resolve(ui, "screens/saved-filters-entry.js"),
        "pr-label-picker": resolve(ui, "screens/pr-label-picker-entry.js"),
        "ticket-view": resolve(ui, "screens/ticket-view-entry.js"),
      },
      external: Object.keys(hostModules),
      makeAbsoluteExternalsRelative: false,
      preserveEntrySignatures: "strict",
      output: {
        paths: hostModules,
        entryFileNames: "[name].js",
        chunkFileNames: "chunks/[name]-[hash].js",
      },
    },
  },
});
