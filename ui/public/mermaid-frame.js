const channel = "mergeright-mermaid";
const scheme = matchMedia("(prefers-color-scheme: dark)");
const IPHONE_LAYOUT_VIEWPORT_WIDTH = 980;
const secure = [
  "secure", "securityLevel", "startOnLoad", "maxTextSize", "maxEdges",
  "suppressErrorRendering", "theme", "themeCSS", "dompurifyConfig",
];
let source;
let phone = false;
let revision = 0;
let rendering = Promise.resolve();

function draw() {
  if (!source) return;
  const request = ++revision;
  rendering = rendering.then(async () => {
    if (request !== revision) return;
    let width;
    let height;
    try {
      mermaid.initialize({
        startOnLoad: false, securityLevel: "strict", secure, suppressErrorRendering: true,
        maxTextSize: 50_000, maxEdges: 500, theme: scheme.matches ? "dark" : "default",
        // At iPhone scale, the default node shadow blurs the diagram in engines
        // that rasterize it, so the phone drops it.
        ...(phone ? {themeVariables: {dropShadow: "none"}} : {}),
      });
      const { svg } = await mermaid.render(`diagram-${request}`, source);
      if (request !== revision) return;
      document.body.innerHTML = svg;
      const box = document.body.querySelector("svg")?.viewBox.baseVal;
      width = box?.width;
      height = box?.height;
      // The outer view fits the SVG; on the phone the diagram then scales to the
      // default mobile layout viewport.
      if (phone && width > 0) {
        document.body.style.setProperty("--diagram-scale", Math.min(width / IPHONE_LAYOUT_VIEWPORT_WIDTH, 1));
      }
    } catch {
      document.body.replaceChildren();
    }
    if (request === revision) parent.postMessage({ channel, type: "result", width, height }, "*");
  });
}

addEventListener("message", (event) => {
  if (event.source !== parent || source !== undefined) return;
  const message = event.data;
  if (message?.channel !== channel || message.type !== "source" ||
      typeof message.source !== "string" || message.source.length > 50_000) return;
  source = message.source;
  phone = message.phone === true;
  draw();
});
scheme.addEventListener("change", draw);
parent.postMessage({ channel, type: "ready" }, "*");
