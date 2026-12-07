export const rowsPerChunk = 50;

export function offsetsFor(items, measured, tail = 0) {
  const offsets = [0];
  for (const item of items) offsets.push(offsets.at(-1) + (measured.get(item.key) ?? item.height));
  return { offsets, height: offsets.at(-1) + tail };
}

export function itemAt(offsets, value) {
  let low = 0;
  let high = offsets.length - 1;
  while (low + 1 < high) {
    const middle = (low + high) >> 1;
    if (offsets[middle] <= value) low = middle;
    else high = middle;
  }
  return low;
}

export function visibleItems(items, offsets, top, height) {
  if (height <= 0) return [];
  const seen = [];
  for (let i = itemAt(offsets, top); i < items.length && offsets[i] < top + height; i++) {
    if (offsets[i + 1] > top) seen.push(items[i]);
  }
  return seen;
}

// Fills a stream node from its item. An item either returns markup from render(), or takes the
// node in mount(node) (for a host framework to render into) and may return a cleanup function,
// which runs before the node is refilled or dropped.
export function fillItem(node, item) {
  if (!item.mount) {
    node.innerHTML = item.render();
    return undefined;
  }
  node.textContent = "";
  const cleanup = item.mount(node);
  return typeof cleanup === "function" ? cleanup : undefined;
}

export function createDiffStream({ updateCurrent, updateVisible, didMount }) {
  let host, canvas, scope, geometry, items = [], offsets, height, frame, observer, viewportHeight, lastScroll;
  let mounted = new Map();
  const cleanups = new Map();
  let measured = new Map();
  let index = new Map();
  const anchors = new Map();
  let notify = true;

  function scrollAnchor(top) {
    // WebKit can round scrollTop down to the pixel before a fractional item offset.
    const position = itemAt(offsets, top + 1);
    const item = items[position];
    return { key: item.key, path: item.path, offset: Math.max(0, top - offsets[position]), left: host.scrollLeft, top };
  }

  function remember() {
    if (!host || !items.length || !offsets) return anchors.get(scope);
    const anchor = scrollAnchor(host.scrollTop);
    const node = mounted.get(anchor.key);
    const hostTop = host.getBoundingClientRect().top;
    let mark;
    for (const row of node?.querySelectorAll("[data-stream-row]") ?? []) {
      if (row.getBoundingClientRect().bottom > hostTop) { mark = row; break; }
    }
    return { ...anchor, row: mark?.dataset.streamRow, screen: mark ? mark.getBoundingClientRect().top - hostTop : 0 };
  }

  function arrange() {
    viewportHeight = host.clientHeight;
    ({ offsets, height } = offsetsFor(items, measured, viewportHeight));
    canvas.style.height = `${height}px`;
    canvas.style.setProperty("--diff-viewport-width", `${host.clientWidth}px`);
    for (const [key, node] of mounted) {
      const position = index.get(key);
      if (position != null) node.style.transform = `translateY(${offsets[position]}px)`;
    }
  }

  function paint() {
    if (!host || !items.length) return;
    const top = host.scrollTop;
    const buffer = Math.max(500, host.clientHeight);
    const first = itemAt(offsets, Math.max(0, top - buffer));
    const last = itemAt(offsets, top + host.clientHeight + buffer);
    const needed = new Set();
    let added = false;
    for (let i = first; i <= last; i++) {
      const item = items[i];
      needed.add(item.key);
      if (mounted.has(item.key)) continue;
      const node = host.ownerDocument.createElement("div");
      node.className = "diff-stream-item";
      node.dataset.streamFile = item.path;
      node.dataset.streamKey = item.key;
      release(item.key);
      cleanups.set(item.key, fillItem(node, item));
      node.style.transform = `translateY(${offsets[i]}px)`;
      mounted.set(item.key, node);
      const next = [...canvas.children].find(child => index.get(child.dataset.streamKey) > i);
      canvas.insertBefore(node, next ?? null);
      observer?.observe(node);
      added = true;
    }
    for (const [key, node] of mounted) {
      if (needed.has(key)) continue;
      if (node.contains(host.ownerDocument.activeElement)) continue;
      observer?.unobserve(node);
      release(key);
      node.remove();
      mounted.delete(key);
    }
    const anchor = scrollAnchor(top);
    const arranged = host.clientHeight === viewportHeight;
    if (arranged) lastScroll = anchor;
    if (notify && arranged) {
      updateCurrent(anchor.path, host.scrollLeft > 0 || top > offsets[index.get(headerKey(anchor.path))] + 1);
      updateVisible?.(visibleItems(items, offsets, top, host.clientHeight));
    }
    if (added) didMount();
  }

  function release(key) {
    cleanups.get(key)?.();
    cleanups.delete(key);
  }

  function schedule() {
    if (!host || frame != null) return;
    frame = requestAnimationFrame(() => { frame = undefined; paint(); });
  }

  function disconnect() {
    if (frame != null) cancelAnimationFrame(frame);
    frame = undefined;
    host?.removeEventListener("scroll", schedule);
    observer?.disconnect();
    observer = undefined;
    host = undefined;
    lastScroll = undefined;
    for (const key of cleanups.keys()) release(key);
    mounted = new Map();
  }

  function attach(next, nextScope, nextItems, currentPath, nextGeometry) {
    if (!next?.ownerDocument || !nextItems.length) { disconnect(); return; }
    const saved = scope === nextScope ? remember() : anchors.get(nextScope);
    disconnect();
    if (scope !== nextScope || geometry !== nextGeometry) measured = new Map();
    scope = nextScope;
    geometry = nextGeometry;
    host = next;
    canvas = host.querySelector(".diff-stream-canvas");
    items = nextItems;
    index = new Map(items.map((item, i) => [item.key, i]));
    canvas.textContent = "";
    host.addEventListener("scroll", schedule, { passive: true });
    if (typeof ResizeObserver === "function") {
      observer = new ResizeObserver(entries => {
        if (host !== next) return;
        // The browser can clamp the scroll offset before the taller viewport's tail is laid out.
        const clamped = host.clientHeight > viewportHeight && lastScroll && host.scrollTop < lastScroll.top;
        const saved = clamped ? lastScroll : remember();
        let changed = entries.some(entry => entry.target === host);
        for (const entry of entries) {
          const key = entry.target.dataset.streamKey;
          const position = index.get(key);
          if (mounted.get(key) !== entry.target || position == null) continue;
          const size = entry.target.getBoundingClientRect().height;
          if (size <= 0 || Math.abs(size - (measured.get(key) ?? items[position].height)) < 0.5) continue;
          measured.set(key, size);
          changed = true;
        }
        if (changed) { arrange(); restore(saved); }
        schedule();
      });
      observer.observe(host);
    }
    arrange();
    if (saved && saved.path === currentPath) restore(saved);
    else jump(currentPath);
  }

  function restore(saved) {
    if (!saved || !host) return;
    const rowId = Number(saved.row);
    const key = saved.row != null && !items[index.get(saved.key)]?.rows?.has(rowId)
      ? items.find(item => item.path === saved.path && item.rows?.has(rowId))?.key ?? saved.key : saved.key;
    const place = index.get(key) ?? index.get(headerKey(saved.path));
    if (place == null) return;
    notify = false;
    host.scrollTop = offsets[place] + (items[place].key === saved.key ? saved.offset : 0);
    host.scrollLeft = saved.left;
    paint();
    if (saved.row != null) {
      const row = [...mounted.get(key)?.querySelectorAll("[data-stream-row]") ?? []]
        .find(node => node.dataset.streamRow === saved.row || [...node.querySelectorAll("[data-diff-line]")].some(code => code.dataset.diffLine === saved.row));
      if (row) host.scrollTop += row.getBoundingClientRect().top - host.getBoundingClientRect().top - saved.screen;
    }
    notify = true;
    schedule();
  }

  function jump(path, row, side) {
    if (!host) return false;
    const place = row == null ? index.get(headerKey(path)) : items.findIndex(item => item.path === path && item.rows?.has(row));
    if (place == null || place < 0) return false;
    notify = false;
    host.scrollTop = offsets[place];
    paint();
    if (row != null) {
      const item = mounted.get(items[place].key);
      const candidates = [...item?.querySelectorAll("[data-diff-line], [data-change-line], [data-stream-row]") ?? []];
      const line = candidates.find(node => Number(node.dataset.diffLine ?? node.dataset.changeLine) === row &&
        (!side || node.closest("[data-stream-side]")?.dataset.streamSide === side)) ??
        candidates.find(node => Number(node.dataset.diffLine ?? node.dataset.changeLine ?? node.dataset.streamRow) === row);
      if (line) host.scrollTop = Math.max(offsets[index.get(headerKey(path))],
        host.scrollTop + line.getBoundingClientRect().top - host.getBoundingClientRect().top - host.clientHeight / 3);
    }
    notify = true;
    schedule();
    return true;
  }

  function refreshItem(key) {
    const node = mounted.get(key);
    if (!node) return false;
    release(key);
    cleanups.set(key, fillItem(node, items[index.get(key)]));
    didMount();
    schedule();
    return true;
  }

  function storePosition(key, anchor) {
    anchors.delete(key);
    if (!anchor) return;
    anchors.set(key, anchor);
    if (anchors.size > 48) anchors.delete(anchors.keys().next().value);
  }

  function suspend() {
    if (host) storePosition(scope, remember());
    disconnect();
  }

  return { attach, jump, refreshItem, suspend, capturePosition: remember, storePosition, pathFor: key => anchors.get(key)?.path };
}

export const headerKey = path => JSON.stringify([path, "header"]);
