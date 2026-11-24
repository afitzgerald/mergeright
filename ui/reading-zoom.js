const bodyPoints = [14, 15, 16, 17, 19, 21, 23, 28, 33, 40, 47, 53];

export function settledZoom(value, previous = 1) {
  if (!Number.isFinite(value)) return previous;
  const bounded = Math.max(0.8, Math.min(2, value));
  return Math.abs(bounded - 1) < 0.05 ? 1 : bounded;
}

export function dynamicTypeZoom(base, scale) {
  const target = base * scale;
  return bodyPoints.reduce((nearest, size) =>
    Math.abs(size - target) < Math.abs(nearest - target) ? size : nearest, bodyPoints[0]) / 17;
}

export function zoomKeyStep(event) {
  if (!event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented || event.isComposing) return;
  switch (event.key) {
    case "+": case "=": return 1;
    case "-": return -1;
    case "0": return 0;
  }
}

// Keep the existing DOM and form values while zoom settles and the pane reflows.
export function createReadingZoom(root, { mobile, save }) {
  const document = root.ownerDocument;
  let viewport, pane, preference, preview, wheelTimer;
  let scale = 1;
  let probe;
  if (mobile && document?.defaultView.CSS.supports("font", "-apple-system-body")) {
    probe = document.createElement("span");
    probe.className = "reading-type-reference";
    probe.setAttribute("aria-hidden", "true");
    probe.textContent = "M";
    document.body.append(probe);
    refreshSystemType();
    if (typeof ResizeObserver === "function") new ResizeObserver(refreshSystemType).observe(probe);
  }

  function systemTextSize() {
    return probe ? parseFloat(document.defaultView.getComputedStyle(probe).fontSize) || 17 : 17;
  }

  function refreshSystemType() {
    root.style.setProperty("--phone-type-scale", dynamicTypeZoom(systemTextSize(), 1));
    apply(scale);
  }

  function effective(value) {
    return mobile ? dynamicTypeZoom(systemTextSize(), value) : value;
  }

  function updateSize(value) {
    if (mobile) pane.style.setProperty("--reading-type-scale", effective(value));
    else pane.style.zoom = value;
  }

  function apply(value) {
    if (!pane) return;
    const position = viewport.scrollTop;
    const top = viewport.getBoundingClientRect().top;
    const anchor = position > 0 && [...pane.querySelectorAll(
      "p, li, pre, h1, h2, h3, .ticket-row, .timeline-event, .phone-header",
    )].find(node => node.getBoundingClientRect().bottom > top);
    const before = anchor ? anchor.getBoundingClientRect().top : 0;
    const fraction = position / (viewport.scrollHeight || 1);
    updateSize(value);
    if (position) viewport.scrollTop = anchor
      ? position + anchor.getBoundingClientRect().top - before : fraction * viewport.scrollHeight;
  }

  function clearPreview() {
    if (!preview) return;
    preview = undefined;
    clearTimeout(wheelTimer);
    pane.style.transform = "";
    pane.style.transformOrigin = "";
    viewport.classList.remove("reading-pinching");
  }

  function mount(host, key, value) {
    clearPreview();
    viewport = host;
    pane = host?.querySelector(".reading-content");
    preference = key;
    scale = settledZoom(value);
    if (pane) updateSize(scale);
  }

  function commit(value) {
    const next = settledZoom(value, scale);
    if (next === scale) return;
    scale = next;
    apply(scale);
    save(preference, scale);
  }

  function restore(key, value) {
    if (preference !== key) return;
    scale = settledZoom(value);
    apply(scale);
  }

  function shortcut(step) {
    if (mobile || !pane) return false;
    commit(step ? scale + step * 0.1 : 1);
    return true;
  }

  function begin(event, source, distance = 1) {
    if (!pane || !(mobile ? viewport : pane).contains(event.target) || preview || !distance) return false;
    preview = { source, distance, value: scale };
    viewport.classList.add("reading-pinching");
    const top = viewport.getBoundingClientRect().top - pane.getBoundingClientRect().top;
    pane.style.transformOrigin = `left ${Math.max(0, top) / (mobile ? 1 : scale)}px`;
    return true;
  }

  function previewAt(value) {
    preview.value = settledZoom(value, scale);
    pane.style.transform = `scale(${preview.value / scale})`;
  }

  function finish(cancelled = false) {
    const value = preview?.value;
    clearPreview();
    if (!cancelled && value !== undefined) commit(value);
  }

  if (mobile) {
    const distance = touches => Math.hypot(touches[0].clientX - touches[1].clientX,
      touches[0].clientY - touches[1].clientY);
    root.addEventListener("touchstart", event => {
      if (event.touches.length === 2 && begin(event, "touch", distance(event.touches))) event.preventDefault();
    }, { passive: false });
    root.addEventListener("touchmove", event => {
      if (preview?.source !== "touch" || event.touches.length !== 2) return;
      event.preventDefault();
      previewAt(scale * distance(event.touches) / preview.distance);
    }, { passive: false });
    root.addEventListener("touchend", event => {
      if (preview?.source !== "touch" || event.touches.length >= 2) return;
      event.preventDefault();
      finish();
    }, { passive: false });
    root.addEventListener("touchcancel", () => finish(true));
  } else {
    root.addEventListener("gesturestart", event => {
      if (begin(event, "gesture")) event.preventDefault();
    }, { passive: false });
    root.addEventListener("gesturechange", event => {
      if (preview?.source !== "gesture") return;
      event.preventDefault();
      previewAt(scale * event.scale);
    }, { passive: false });
    root.addEventListener("gestureend", event => {
      if (preview?.source !== "gesture") return;
      event.preventDefault();
      if (Number.isFinite(event.scale)) previewAt(scale * event.scale);
      finish();
    }, { passive: false });
    root.addEventListener("wheel", event => {
      if (!event.ctrlKey || (preview?.source !== "wheel" && !begin(event, "wheel"))) return;
      event.preventDefault();
      previewAt(preview.value * Math.exp(-event.deltaY * 0.01));
      clearTimeout(wheelTimer);
      wheelTimer = setTimeout(finish, 120);
    }, { passive: false });
  }

  return { mount, restore, shortcut };
}
