import { ref } from "vue";

// The system's Reduce Transparency makes the chrome solid whatever the Transparency level. WebKit has
// no media feature for it, so the Mac and iPhone bridge sets <html data-transparency="reduce">
// (src-tauri/src/reduce_transparency.m); Chromium reports it through the media query.
const media = matchMedia("(prefers-reduced-transparency: reduce)");
const systemReduces = () => document.documentElement.dataset.transparency === "reduce" || media.matches;
export const systemSolid = ref(systemReduces());
const update = () => { systemSolid.value = systemReduces(); };
new MutationObserver(update).observe(document.documentElement, { attributes: true, attributeFilter: ["data-transparency"] });
media.addEventListener("change", update);
