const MAX_DIMENSION = 100_000;

if (typeof window !== "undefined") window.addEventListener("message", (event) => {
  const message = event.data;
  if (event.origin !== "null" || message?.channel !== "mergeright-mermaid") return;
  const frame = [...document.querySelectorAll("iframe[data-mermaid]")].find(item => item.contentWindow === event.source);
  if (!frame) return;
  const figure = frame.parentElement;
  if (message.type === "ready") {
    frame.contentWindow.postMessage({
      channel: "mergeright-mermaid", type: "source", source: frame.dataset.mermaid,
      phone: Boolean(frame.closest(".mobile")),
    }, "*");
  } else if (message.type === "result") {
    const { width, height } = message;
    const valid = [width, height].every(value => Number.isFinite(value) && value > 0 && value <= MAX_DIMENSION);
    figure.classList.toggle("diagram-ready", valid);
    frame.setAttribute("aria-hidden", String(!valid));
    if (valid) {
      frame.style.setProperty("--diagram-width", `${width}px`);
      frame.style.setProperty("--diagram-ratio", `${width} / ${height}`);
    }
  }
});
