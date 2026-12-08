const sides = ["LEFT", "RIGHT"];

export function splitScrollbars() {
  return `<div class="split-scrollbars">${sides.map(side =>
    `<div data-scroll-side="${side}" tabindex="0" role="region" aria-label="Scroll ${side === "LEFT" ? "old" : "new"} code horizontally"></div>`
  ).join("")}</div>`;
}

// Keep the paired rows in the vertical stream. Each bottom scrollbar moves only
// the code on its side, including rows that the stream mounts after a scroll. The host persists
// across repaints, so the listeners go with `signal` and the scroll offsets start from the new bars.
export function mountSplitScroll(host, offsets = {}, signal) {
  const bars = {};
  const measured = new WeakSet();
  const widths = { LEFT: 0, RIGHT: 0 };
  for (const side of sides) {
    const bar = host.querySelector(`[data-scroll-side="${side}"]`);
    bars[side] = bar;
    host.style.setProperty(`--scroll-${side}`, "0px");
    bar.addEventListener("scroll", () => {
      host.style.setProperty(`--scroll-${side}`, `${bar.scrollLeft}px`);
    }, { signal });
  }

  host.addEventListener("wheel", event => {
    const side = event.target.closest(".split-row [data-stream-side]")?.dataset.streamSide;
    if (!side || event.ctrlKey || event.metaKey) return;
    const horizontal = event.deltaX || (event.shiftKey ? event.deltaY : 0);
    if (!horizontal || (!event.shiftKey && Math.abs(event.deltaY) > Math.abs(horizontal))) return;
    const bar = bars[side];
    if (bar.scrollWidth <= bar.clientWidth) return;
    const unit = event.deltaMode === 1 ? parseFloat(getComputedStyle(host).lineHeight) || 16
      : event.deltaMode === 2 ? bar.clientWidth : 1;
    event.preventDefault();
    bar.scrollLeft += horizontal * unit;
  }, { passive: false, signal });

  return {
    measure() {
      const range = host.ownerDocument.createRange();
      for (const code of host.querySelectorAll(".split .diff-code[data-diff-line]")) {
        if (measured.has(code)) continue;
        measured.add(code);
        const side = code.parentElement.dataset.streamSide;
        range.selectNodeContents(code);
        widths[side] = Math.max(widths[side], Math.ceil(range.getBoundingClientRect().width));
      }
      for (const side of sides) {
        bars[side].style.setProperty("--split-line-width", `${widths[side]}px`);
        if (offsets[side]) bars[side].scrollLeft = offsets[side];
      }
      offsets = {};
    },
    offsets: () => ({ LEFT: bars.LEFT.scrollLeft, RIGHT: bars.RIGHT.scrollLeft }),
  };
}
