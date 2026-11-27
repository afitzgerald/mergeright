import { icon } from "./icons.js";

function attachmentSource(result) {
  if (result.url) return result.url;
  const decoded = atob(result.base64);
  const bytes = new Uint8Array(decoded.length);
  for (let i = 0; i < decoded.length; i++) bytes[i] = decoded.charCodeAt(i);
  return URL.createObjectURL(new Blob([bytes], { type: result.mime }));
}

function videoPlayer(video, mobile) {
  video.controls = !mobile;
  if (!mobile) return video;
  const document = video.ownerDocument;
  const player = document.createElement("div");
  player.className = "media-player";
  const reveal = document.createElement("button");
  reveal.type = "button";
  reveal.className = "media-player-controls";
  reveal.setAttribute("aria-label", "Show playback controls");
  reveal.addEventListener("click", () => {
    video.controls = true;
    video.tabIndex = 0;
    video.focus({ preventScroll: true });
    reveal.remove();
  }, { once: true });
  player.append(video, reveal);
  return player;
}

function enableImageZoom(dialog, stage, image, mobile) {
  let scale = 1;
  let x = 0;
  let y = 0;
  let lastTap = 0;
  let touchInput = false;
  const pointers = new Map();
  const measure = () => {
    const [one, two] = pointers.values();
    return two ? {
      x: (one.x + two.x) / 2, y: (one.y + two.y) / 2,
      distance: Math.hypot(one.x - two.x, one.y - two.y),
    } : one;
  };
  const draw = () => {
    image.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    stage.classList.toggle("zoomed", scale > 1);
  };
  const zoom = (value) => {
    scale = Math.max(1, Math.min(6, value));
    if (scale === 1) x = y = 0;
    draw();
  };
  const toggle = () => zoom(scale > 1 ? 1 : 2.5);
  const [zoomOut, fit, zoomIn] = dialog.querySelectorAll(".media-zoom button");
  zoomOut.addEventListener("click", () => zoom(scale / 1.25));
  fit.addEventListener("click", () => zoom(1));
  zoomIn.addEventListener("click", () => zoom(scale * 1.25));
  stage.addEventListener("dblclick", () => {
    if (!touchInput) toggle();
  });
  stage.addEventListener("wheel", event => {
    event.preventDefault();
    if (event.deltaX && scale > 1 && !event.ctrlKey) {
      x -= event.deltaX;
      y -= event.deltaY;
      draw();
    } else {
      zoom(scale * Math.exp(-event.deltaY * (event.deltaMode === 1 ? 0.08 : 0.005)));
    }
  }, { passive: false });
  if (!mobile) {
    let gestureScale;
    stage.addEventListener("gesturestart", event => {
      event.preventDefault();
      gestureScale = scale;
    });
    stage.addEventListener("gesturechange", event => {
      event.preventDefault();
      if (gestureScale !== undefined && Number.isFinite(event.scale)) zoom(gestureScale * event.scale);
    });
    stage.addEventListener("gestureend", event => {
      event.preventDefault();
      gestureScale = undefined;
    });
  }
  stage.addEventListener("pointerdown", event => {
    touchInput = event.pointerType === "touch";
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY, moved: pointers.size > 0 });
    if (pointers.size > 1) {
      lastTap = 0;
      for (const point of pointers.values()) point.moved = true;
    }
    stage.setPointerCapture(event.pointerId);
  });
  stage.addEventListener("pointermove", event => {
    const point = pointers.get(event.pointerId);
    if (!point) return;
    const before = measure();
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY,
      moved: point.moved || Math.hypot(point.x - event.clientX, point.y - event.clientY) > 2 });
    const after = measure();
    if (before.distance > 0) zoom(scale * after.distance / before.distance);
    if (scale > 1) {
      x += after.x - before.x;
      y += after.y - before.y;
      draw();
    }
  });
  stage.addEventListener("pointerup", event => {
    const point = pointers.get(event.pointerId);
    pointers.delete(event.pointerId);
    if (event.pointerType !== "touch" || !point || point.moved) return;
    const at = performance.now();
    if (lastTap && at - lastTap < 300) {
      lastTap = 0;
      toggle();
    } else lastTap = at;
  });
  stage.addEventListener("lostpointercapture", event => pointers.delete(event.pointerId));
  dialog.addEventListener("keydown", event => {
    if (event.defaultPrevented || event.isComposing) return;
    switch (event.key) {
      case "+": case "=": zoom(scale * 1.25); break;
      case "-": zoom(scale / 1.25); break;
      case "0": zoom(1); break;
      case "ArrowLeft": if (scale > 1) x += 30; break;
      case "ArrowRight": if (scale > 1) x -= 30; break;
      case "ArrowUp": if (scale > 1) y += 30; break;
      case "ArrowDown": if (scale > 1) y -= 30; break;
      default: return;
    }
    event.preventDefault();
    draw();
  });
}

export function observeAttachments(root, engine, currentPullRequest) {
  if (typeof MutationObserver !== "function") return;
  const document = root.ownerDocument;
  const mobile = document.body.classList.contains("mobile");
  const seen = new WeakSet();
  const waiting = new Set();
  const cache = new Map();
  let scope;
  let viewer;

  function synchronise() {
    const id = currentPullRequest();
    if (scope === id) return;
    scope = id;
    viewer?.close();
    for (const entry of cache.values()) {
      entry.then(source => {
        if (source?.startsWith("blob:")) URL.revokeObjectURL(source);
      });
    }
    cache.clear();
  }

  function openViewer(figure, media, trigger) {
    if (viewer?.open) return;
    const video = media.tagName === "VIDEO";
    const dialog = document.createElement("dialog");
    dialog.className = "media-viewer";
    dialog.setAttribute("aria-label", figure.dataset.mediaLabel);
    dialog.innerHTML = `<header><strong></strong><a data-external>Open in Browser</a>
      <form method="dialog"><button class="secondary media-viewer-done" autofocus>Done</button></form></header>
      <div class="media-stage"></div>
      ${video ? "" : `<div class="media-zoom" role="group" aria-label="Image zoom">
        <button type="button" class="secondary" aria-label="Zoom out" title="Zoom out">−</button>
        <button type="button" class="secondary" title="Fit image to viewer">Fit</button>
        <button type="button" class="secondary" aria-label="Zoom in" title="Zoom in">+</button>
      </div>`}`;
    const [heading, link] = dialog.querySelectorAll("header > strong, header > a");
    heading.textContent = figure.dataset.mediaLabel;
    link.href = figure.dataset.mediaUrl;
    const stage = dialog.querySelector(".media-stage");
    const enlarged = media.cloneNode();
    enlarged.removeAttribute("loading");
    if (video) {
      media.pause();
      const time = media.currentTime;
      enlarged.addEventListener("loadedmetadata", () => { enlarged.currentTime = time; }, { once: true });
    } else {
      stage.tabIndex = 0;
      stage.setAttribute("aria-label", "Image zoom. Use plus and minus to zoom, zero to reset, and arrows to pan.");
      enableImageZoom(dialog, stage, enlarged, mobile);
    }
    stage.append(video ? videoPlayer(enlarged, mobile) : enlarged);
    dialog.addEventListener("close", () => {
      if (video) {
        enlarged.pause();
        if (enlarged.readyState && media.isConnected) media.currentTime = enlarged.currentTime;
      }
      dialog.remove();
      if (viewer === dialog) viewer = undefined;
      if (trigger.isConnected) trigger.focus({ preventScroll: true });
    }, { once: true });
    document.body.append(dialog);
    viewer = dialog;
    dialog.showModal();
  }

  async function paint(figure) {
    synchronise();
    const id = scope;
    if (!id) return;
    const { mediaUrl: url, mediaKind: kind, mediaLabel: label } = figure.dataset;
    const key = JSON.stringify([kind, url]);
    if (!cache.has(key)) {
      const response = engine("attachment", { id, url, kind }).then(attachmentSource).catch(() => null);
      cache.set(key, response);
    }
    const pending = cache.get(key);
    const source = await pending;
    if (!source && cache.get(key) === pending) cache.delete(key);
    if (!source || scope !== id || !root.contains(figure)) return;
    const caption = figure.querySelector("figcaption");
    // Hide the fallback link now; waiting for the load event let it flash over the image.
    caption.hidden = true;
    const video = kind === "video";
    const media = document.createElement(video ? "video" : "img");
    const preview = video ? videoPlayer(media, mobile) : media;
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "media-enlarge";
    trigger.setAttribute("aria-label", video ? "Enlarge video" : `Enlarge ${label}`);
    trigger.addEventListener("click", () => openViewer(figure, media, trigger));
    media.addEventListener("error", () => {
      preview.remove();
      trigger.remove();
      caption.hidden = false;
    }, { once: true });
    media.addEventListener(video ? "loadedmetadata" : "load", () => {
      caption.hidden = true;
      if (video) {
        trigger.innerHTML = `${icon("expand")}<span>Enlarge</span>`;
        preview.hidden = false;
        figure.prepend(preview, trigger);
      } else {
        trigger.append(media);
        figure.prepend(trigger);
      }
    }, { once: true });
    if (video) {
      media.playsInline = true;
      media.preload = "metadata";
      // WebKit starts loading video metadata once the player is connected.
      preview.hidden = true;
      figure.prepend(preview);
    } else {
      media.alt = label;
      media.referrerPolicy = "no-referrer";
    }
    media.src = source;
  }

  const intersection = typeof IntersectionObserver === "function" ? new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting || !waiting.delete(target)) continue;
      intersection.unobserve(target);
      if (root.contains(target)) void paint(target);
    }
  }, { rootMargin: "180px" }) : undefined;
  function scan() {
    synchronise();
    for (const target of waiting) {
      if (root.contains(target)) continue;
      intersection.unobserve(target);
      waiting.delete(target);
    }
    for (const figure of root.querySelectorAll("[data-media-url]")) {
      if (seen.has(figure)) continue;
      seen.add(figure);
      if (intersection) {
        waiting.add(figure);
        intersection.observe(figure);
      } else void paint(figure);
    }
  }
  new MutationObserver(scan).observe(root, { childList: true, subtree: true });
  scan();
}
