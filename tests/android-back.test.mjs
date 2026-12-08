import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// MainActivity asks the page before Back reaches the WebView history. The bridge it calls must be
// the one app.js installs, or Back silently skips open sheets (web/contracts/android-select-sheet.spec.js).
test("MainActivity calls the Back bridge that app.js installs", () => {
  const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const installed = read("ui/app.js").match(/installAndroidBack\("(\w+)"/)?.[1];
  assert.ok(installed);
  const activity = read("src-tauri/gen/android/app/src/main/java/com/fitzgeraldweb/mergeright/MainActivity.kt");
  assert.match(activity, new RegExp(`window\\.${installed}\\?\\.\\(\\) === true`));
});
