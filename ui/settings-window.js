import { reactive } from "vue";
import { createSettings } from "./settings.js";
import { markPointerSelects } from "glass-controls";
import { windows } from "./platform.js";

markPointerSelects();
const { invoke } = window.__TAURI__.core;
const engine = (action, payload = {}) => invoke("mergeright", { action, payload });
const dialog = document.getElementById("settings-dialog");
const mac = /Macintosh/.test(navigator.userAgent);
document.body.classList.add("desktop");
document.body.classList.toggle("mac", mac);
document.body.classList.toggle("windows", windows);
const settings = createSettings({ dialog, engine, desktop: true, mac, standalone: true, reactive, onUpdate: async () => {} });
await settings.open();

document.addEventListener("click", (event) => {
  const link = event.target.closest("a[data-external]");
  if (!link) return;
  event.preventDefault();
  engine("openURL", { url: link.href }).catch((error) => {
    const message = dialog.querySelector(".settings-message");
    message.textContent = error;
    message.hidden = false;
  });
});
dialog.addEventListener("close", () => invoke("close_settings_window"));
