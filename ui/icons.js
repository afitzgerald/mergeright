const shapes = {
  grip: '<path stroke-width="3" stroke-linecap="round" d="M9 5h.01M15 5h.01M9 12h.01M15 12h.01M9 19h.01M15 19h.01"/>',
  people: '<circle cx="8" cy="7" r="3"/><circle cx="16" cy="7" r="3"/><path d="M2 19v-1a6 6 0 0 1 10-4.5M12.4 19H2m20 0v-1a6 6 0 0 0-12 0v1Z"/>',
  numberList: '<path d="M8 5h13M8 12h13M8 19h13M3.5 3.5V7M2 3.5h1.5M2 11a1.3 1.3 0 1 1 2 1l-2 1.7h3M2 17.5h2.7L3.3 19a1.2 1.2 0 1 1-1 2"/>',
  plusMinus: '<path d="M7 6h10m-5-5v10M7 18h10"/>',
  selector: '<path d="m7 9 5-5 5 5m-10 6 5 5 5-5"/>',
  eyeCircle: '<path fill="currentColor" stroke="none" fill-rule="evenodd" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm0 5.5c3.6 0 5.8 3.2 6.3 4.1.1.3.1.5 0 .8-.5.9-2.7 4.1-6.3 4.1s-5.8-3.2-6.3-4.1c-.1-.3-.1-.5 0-.8C6.2 10.7 8.4 7.5 12 7.5Zm0 2.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6Z"/>',
  eye: '<path d="M2.5 12s3.2-6 9.5-6 9.5 6 9.5 6-3.2 6-9.5 6-9.5-6-9.5-6Z"/><circle cx="12" cy="12" r="2.6"/>',
  eyeOff: '<path d="M9.5 6.3c.8-.2 1.6-.3 2.5-.3 6.3 0 9.5 6 9.5 6a16 16 0 0 1-3 3.4M14.5 17.7c-.8.2-1.6.3-2.5.3-6.3 0-9.5-6-9.5-6a16 16 0 0 1 3-3.4M3.5 3.5l17 17"/><path d="M9.4 12a2.6 2.6 0 0 0 2.6 2.6M12 9.4a2.6 2.6 0 0 1 2.6 2.6"/>',
  person: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="9.6" r="2.6"/><path d="M5.7 18.2c.7-2.5 3.1-4 6.3-4s5.6 1.5 6.3 4"/>',
  binoculars: '<path d="M3 15.5 5 6.6A2 2 0 0 1 7 5h1a2 2 0 0 1 2 2v4m11 4.5-2-8.9A2 2 0 0 0 17 5h-1a2 2 0 0 0-2 2v4m-4 2h4"/><circle cx="6.8" cy="16" r="3.8"/><circle cx="17.2" cy="16" r="3.8"/>',
  buildings: '<path d="M3.5 21V7.5H11V21m1 0V3h8.5v18M6 10h2.5M6 13h2.5M6 16h2.5M15 6h2.5M15 9h2.5M15 12h2.5M15 15h2.5M14.5 21v-2.5H18V21M2 21h20"/>',
  pencil: '<circle cx="12" cy="12" r="9"/><path d="m8 16 1-3.6 5.6-5.6 2.6 2.6-5.6 5.6L8 16Zm5.3-7.8 2.6 2.6"/>',
  gear: '<path d="M10.2 3h3.6l.5 2.3 1.5.9 2.2-.7 1.8 3.1-1.7 1.6v1.8l1.7 1.6-1.8 3.1-2.2-.7-1.5.9-.5 2.3h-3.6l-.5-2.3-1.5-.9-2.2.7-1.8-3.1L6 12v-1.8L4.2 8.6 6 5.5l2.2.7 1.5-.9.5-2.3Z" transform="translate(0 1)"/><circle cx="12" cy="12" r="3"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.3"/><path d="m15.2 15.2 4.5 4.5"/>',
  scope: '<circle cx="12" cy="12" r="9"/><path d="M7.5 9h9m-7.8 3h6.6m-4.5 3h2.4"/>',
  refresh: '<path d="M19.6 10A8 8 0 1 0 19 16m.6-11.5V10h-5.4"/>',
  clock: '<circle cx="12" cy="12" r="8.7"/><path d="M12 6.8v5.4l3.7 2"/>',
  history: '<path d="M4.5 10a7.6 7.6 0 1 1 1 7m-1-12v5h5m2.7-3v5l3.2 2"/>',
  overdue: '<circle cx="11" cy="11" r="7.5"/><path d="M11 6.5V11l3 1.5m5 3.3v3.2m0 2v.2"/>',
  hourglass: '<path d="M7 3.6h10m-10 17h10M8 4v3.3c0 2 1.2 3.6 4 4.7-2.8 1.1-4 2.7-4 4.7V20m8-16v3.3c0 2-1.2 3.6-4 4.7 2.8 1.1 4 2.7 4 4.7V20"/>',
  check: '<path d="m5 12 4.5 4.5L19 7"/>',
  circle: '<circle cx="12" cy="12" r="9"/>',
  halfCircle: '<circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 0 0 18Z" fill="currentColor"/>',
  dottedCircle: '<circle cx="12" cy="12" r="9" stroke-dasharray=".2 3.8"/>',
  calendar: '<rect x="4" y="6" width="16" height="14" rx="2"/><path d="M8 3v5m8-5v5M4 10h16"/>',
  priority: '<path d="M5 19v-4m5 4v-8m5 8V7m5 12V3"/>',
  paperclip: '<path d="m8 14 7-7a2 2 0 0 1 3 3l-8 8a4 4 0 0 1-6-6l9-9m-8 10 8-8"/>',
  send: '<circle cx="12" cy="12" r="9"/><path d="M12 17V7m-4 4 4-4 4 4"/>',
  sendFilled: '<path fill="currentColor" stroke="none" fill-rule="evenodd" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm-.6 5.3a.8.8 0 0 1 1.2 0l4 4-1.2 1.2-2.6-2.6V17h-1.6V9.9l-2.6 2.6-1.2-1.2Z"/>',
  paperPlane: '<path d="m21 3-7 18-3.5-7.5L3 10l18-7Zm0 0L10.5 13.5"/>',
  addBubble: '<path d="M20 6H4v12h4l-2 3 6-3h8V6ZM9 12h6m-3-3v6"/>',
  done: '<circle cx="12" cy="12" r="9"/><path d="m8 12 2.5 2.5 5.5-6"/>',
  doneFilled: '<path fill="currentColor" stroke="none" fill-rule="evenodd" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm5 7-6.3 7L7 12.5l1.1-1.2 2.5 2.3 5.2-5.7Z"/>',
  approveSeal: '<path fill="currentColor" stroke="none" d="m12 1 2.2 2 2.9-.8 1.4 2.6 2.9.7-.2 3 2.1 2-1.3 2.7 1.3 2.7-2.1 2 .2 3-2.9.7-1.4 2.6-2.9-.8-2.2 2-2.2-2-2.9.8-1.4-2.6-2.9-.7.2-3-2.1-2 1.3-2.7-1.3-2.7 2.1-2-.2-3 2.9-.7 1.4-2.6 2.9.8L12 1Z"/><path class="seal-check-cutout" d="m7.8 12.2 2.8 2.7 5.8-6.1"/>',
  approveSealOutline: '<path d="m12 1 2.2 2 2.9-.8 1.4 2.6 2.9.7-.2 3 2.1 2-1.3 2.7 1.3 2.7-2.1 2 .2 3-2.9.7-1.4 2.6-2.9-.8-2.2 2-2.2-2-2.9.8-1.4-2.6-2.9-.7.2-3-2.1-2 1.3-2.7-1.3-2.7 2.1-2-.2-3 2.9-.7 1.4-2.6 2.9.8L12 1Z"/><path d="m7.8 12.2 2.8 2.7 5.8-6.1"/>',
  cross: '<circle cx="12" cy="12" r="9"/><path d="m9 9 6 6m0-6-6 6"/>',
  failureCheck: '<path fill="currentColor" stroke="none" fill-rule="evenodd" d="M8 2h8l6 6v8l-6 6H8l-6-6V8Zm.2 6.2a.8.8 0 0 0 0 1.1l2.7 2.7-2.7 2.7a.8.8 0 0 0 1.1 1.1l2.7-2.7 2.7 2.7a.8.8 0 0 0 1.1-1.1L13.1 12l2.7-2.7a.8.8 0 0 0-1.1-1.1L12 10.9 9.3 8.2a.8.8 0 0 0-1.1 0Z"/>',
  successCheck: '<path fill="currentColor" stroke="none" fill-rule="evenodd" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm5 6.8a.8.8 0 0 0-1.3-.9l-5.1 7.4-2.4-2.5a.8.8 0 0 0-1.2 1.1l3 3.2a.8.8 0 0 0 1.3-.1Z"/>',
  slashCircle: '<circle cx="12" cy="12" r="9"/><path d="m5.6 18.4 12.8-12.8"/>',
  minusCircle: '<circle cx="12" cy="12" r="9"/><path d="M8 12h8"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  closeFilled: '<path fill="currentColor" stroke="none" fill-rule="evenodd" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm-3.3 6.3a.8.8 0 0 1 1.1 0l2.2 2.2 2.2-2.2a.8.8 0 0 1 1.1 1.1L13.1 11.6l2.2 2.2a.8.8 0 0 1-1.1 1.1l-2.2-2.2-2.2 2.2a.8.8 0 0 1-1.1-1.1l2.2-2.2-2.2-2.2a.8.8 0 0 1 0-1.1Z"/>',
  trash: '<path d="M4 6h16M9 6V4h6v2M6 6l1 15h10l1-15M10 10v7m4-7v7"/>',
  shieldWarning: '<path fill="currentColor" stroke="none" fill-rule="evenodd" d="m12 2 8 3v6c0 5-3.4 8.9-8 11-4.6-2.1-8-6-8-11V5zm-1 5v6h2V7zm0 8v2h2v-2z"/>',
  warning: '<path d="M11.1 4.6a1 1 0 0 1 1.8 0l7.7 13.8a1 1 0 0 1-.9 1.5H4.3a1 1 0 0 1-.9-1.5l7.7-13.8ZM12 9v4m0 3.3v.2"/>',
  conflict: '<path d="M10.5 2.5 5 13h6l-1 8.5L19 10h-6l1.6-7.5h-4.1Z"/>',
  bubble: '<path d="M20 11c0 4.1-3.6 7-8 7-1.2 0-2.3-.2-3.4-.6L5 19.8l.8-4A6.6 6.6 0 0 1 4 11c0-4.1 3.6-7 8-7s8 2.9 8 7Z"/><path d="M8.5 10h7m-7 3H13"/>',
  personPlus: '<circle cx="9" cy="7.5" r="3.2"/><path d="M3.5 19v-1.3c0-3 2.2-4.7 5.5-4.7 1.8 0 3.3.5 4.2 1.4m4.3-6v7m-3.5-3.5h7"/>',
  stack: '<path d="m12 4 8.5 4.5L12 13 3.5 8.5 12 4Zm-8.5 8L12 16.5l8.5-4.5m-17 3.5L12 20l8.5-4.5"/>',
  merge: '<path d="M5 5v5c0 3 2 5 5 5h8m-4-4 4 4-4 4m-4-4c-3 0-5 2-5 5"/><circle cx="5" cy="4" r="1.5"/>',
  branch: '<path d="M12 21V8m0 7 6-6M12 15 6 9"/><path d="M15.5 9H18V6.5M6 6.5V9h2.5"/>',
  pull: '<path d="M6 7v10m12 0v-3a5 5 0 0 0-5-5h-2m3-3-3 3 3 3"/><circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="19" r="2"/>',
  relatedIssues: '<path d="M15 8V4H4v11h4"/><rect x="8" y="8" width="12" height="12" rx="1"/>',
  lock: '<rect x="6" y="10" width="12" height="10" rx="2"/><path d="M8.5 10V7a3.5 3.5 0 0 1 7 0v3m-3.5 4v2"/>',
  downCircle: '<circle cx="12" cy="12" r="9"/><path d="M12 7v10m-4-4 4 4 4-4"/>',
  compass: '<circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2 5-5 2 2-5 5-2Z"/>',
  bookmark: '<path d="M6 4h12v16l-6-4-6 4V4Z"/>',
  reply: '<path d="M10 5 3.5 11l6.5 6v-3.6c4.6 0 7.8 1.2 10.5 4.6-.9-5-3.9-9-10.5-9.6V5Z"/>',
  tag: '<path d="M3.5 5h7.4L20 14l-6 6-9.1-9.1L3.5 5Z"/><circle cx="7.5" cy="8.4" r="1"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8v.2"/>',
  up: '<path d="m5 15 7-6.5 7 6.5"/>',
  arrowUp: '<path d="M12 19V5m-6 6 6-6 6 6"/>',
  link: '<path d="M10 14a3.6 3.6 0 0 0 5.1 0l4-4a3.6 3.6 0 0 0-5.1-5.1l-2 2m2 3.1a3.6 3.6 0 0 0-5.1 0l-4 4a3.6 3.6 0 0 0 5.1 5.1l2-2"/>',
  flame: '<path d="M12.8 2c2.2 4.1 1 5.5 3.1 8.1 1.3-1 1.9-2.1 2-3.3 2 2.2 3.1 4.5 3.1 7.2 0 4.4-3.6 8-8 8S5 18.4 5 14c0-3.5 1.7-6.6 4.4-8.4-.1 2.4.5 3.4 1.4 4.1 1.8-2.4 2.7-4.8 2-7.7Z" fill="currentColor" stroke="none"/>',
  question: '<circle cx="12" cy="12" r="9"/><path d="M9.6 9a2.6 2.6 0 0 1 5.1.5c0 1.5-1.5 2.3-2.4 3.2-.3.3-.4.7-.4 1.3m0 3v.2"/>',
  more: '<circle cx="5" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.3" fill="currentColor" stroke="none"/>',
  bell: '<path d="M18 9a6 6 0 0 0-12 0c0 3-.8 4.8-2 6.5v1h16v-1c-1.2-1.7-2-3.5-2-6.5Zm-8 10a2 2 0 0 0 4 0"/>',
  chevron: '<path d="m9 5 6.5 7L9 19"/>',
  back: '<path d="m15 5-6.5 7 6.5 7"/>',
  down: '<path d="m5 9 7 6.5L19 9"/>',
  expand: '<path d="M9 4H4v5m0-5 6 6m5 10h5v-5m0 5-6-6"/>',
  contract: '<path d="M4 10h6V4m0 6L4 4m16 10h-6v6m0-6 6 6"/>',
  sidebar: '<rect x="3" y="4.5" width="18" height="15" rx="2"/><path d="M8.5 5v14m-3.5-11h1.5M5 11h1.5m-1.5 3h1.5"/>',
  split: '<rect x="3" y="4.5" width="18" height="15" rx="2"/><path d="M12 5v14"/>',
  unified: '<path d="M4 6h16M4 10h10M4 14h16M4 18h13"/>',
  files: '<path d="M7 3h8l4 4v14H7z"/><path d="M15 3v5h4M10 12h5m-5 3h5m-5 3h5"/>',
  external: '<rect x="4" y="8" width="12" height="12" rx="2"/><path d="M13 4h7v7m0-7-8 8"/>',
};

const appleSymbols = {
  people: "person.2", numberList: "list.number", plusMinus: "plusminus",
  selector: "chevron.up.chevron.down", eyeCircle: "eye.circle.fill", eye: "eye", eyeOff: "eye.slash", person: "person.crop.circle",
  binoculars: "binoculars", buildings: "building.2", pencil: "pencil.circle",
  gear: "gearshape", search: "magnifyingglass", scope: "line.3.horizontal.decrease.circle",
  refresh: "arrow.clockwise", clock: "clock", history: "clock.arrow.circlepath",
  overdue: "clock.badge.exclamationmark.fill", hourglass: "hourglass", check: "checkmark",
  circle: "circle", halfCircle: "circle.lefthalf.filled", dottedCircle: "circle.dashed",
  calendar: "calendar", priority: "chart.bar", paperclip: "paperclip",
  send: "arrow.up.circle", sendFilled: "arrow.up.circle.fill", paperPlane: "paperplane", addBubble: "plus.bubble",
  done: "checkmark.circle", doneFilled: "checkmark.circle.fill", approveSeal: "checkmark.seal.fill",
  approveSealOutline: "checkmark.seal", cross: "xmark.circle", close: "xmark", closeFilled: "xmark.circle.fill", trash: "trash",
  shieldWarning: "exclamationmark.shield.fill", warning: "exclamationmark.triangle",
  conflict: "exclamationmark.triangle.fill", bubble: "text.bubble", personPlus: "person.badge.plus",
  stack: "square.stack.3d.up", merge: "arrow.triangle.merge", branch: "arrow.triangle.branch", pull: "arrow.triangle.pull", relatedIssues: "square.on.square", lock: "lock", downCircle: "arrow.down.circle",
  compass: "safari", bookmark: "bookmark", reply: "arrowshape.turn.up.left", tag: "tag", info: "info.circle",
  up: "chevron.up", arrowUp: "arrow.up", link: "link", flame: "flame.fill", question: "questionmark.circle",
  more: "ellipsis.circle", bell: "bell", chevron: "chevron.right", back: "chevron.backward",
  down: "chevron.down", expand: "arrow.up.left.and.arrow.down.right",
  contract: "arrow.down.right.and.arrow.up.left", sidebar: "sidebar.left",
  split: "rectangle.split.2x1", unified: "text.alignleft", files: "doc.text.fill",
  external: "arrow.up.right.square",
};

const appleTierSymbols = [
  "arrow.triangle.merge", "exclamationmark.triangle.fill", "xmark.octagon.fill",
  "arrow.clockwise.circle.fill", "text.bubble.fill", "person.badge.plus",
  "clock.badge.exclamationmark.fill", "clock.fill", "eye.fill", "ellipsis.circle",
];

const requested = new Set();
const pending = new Set();
let symbolStyles;
// Only the Mac swaps in SF Symbols. The iPhone shows the app's own SVG icons, as Android does:
// SF Symbols drew smaller inside the same box, and some mapped to different glyphs.
const platform = typeof window !== "undefined" && window.__TAURI__ &&
  /Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints < 2 ? "mac" : undefined;

function request(key) {
  if (requested.has(key)) return;
  requested.add(key);
  if (!pending.size) queueMicrotask(loadSymbols);
  pending.add(key);
}

// A symbol drawn once at 64px and shrunk by CSS goes soft at smaller sizes.
// A symbol should match its point size and the surrounding font's weight. Each icon on screen
// is measured, tagged with its device-pixel size and weight, and gets a bitmap drawn at exactly that.
function sharpen(sidebarChanged) {
  const ratio = window.devicePixelRatio || 1;
  const nativeIcon = `.ui-icon[data-${platform}-symbol]`;
  const unsized = `${nativeIcon}:not([data-symbol-size])`;
  const selector = sidebarChanged ? `${unsized}, .sidebar ${nativeIcon}` : unsized;
  // Measure every icon first, then write: a write between two reads forces a layout each time.
  const measured = [];
  for (const element of document.querySelectorAll(selector)) {
    const { width, height } = element.getBoundingClientRect();
    const side = Math.round(Math.max(width, height) * ratio);
    if (!side || side > 256) continue;
    // WebKit resamples the mask. Extra pixels keep the sidebar symbols sharp.
    const pixels = platform === "mac" && element.closest(".sidebar .glyph") ? Math.min(256, side * 2) : side;
    const weight = Math.min(900, Math.max(100, Math.round(parseFloat(getComputedStyle(element).fontWeight) / 100) * 100 || 400));
    const size = `${pixels}@${weight}`;
    if (element.dataset.symbolSize === size) continue;
    measured.push([element, size]);
  }
  for (const [element, size] of measured) {
    element.dataset.symbolSize = size;
    request(`${element.getAttribute(`data-${platform}-symbol`)}@${size}`);
  }
}

if (platform && typeof MutationObserver === "function") {
  const macSidebar = platform === "mac" && document.querySelector(".sidebar");
  let queued = false;
  let wasCompactStrip;
  const schedule = () => {
    if (queued) return;
    queued = true;
    const update = () => {
      queued = false;
      // Opening the shelf changes symbol sizes without replacing its rows.
      const compactStrip = document.body.matches(".compact:not(.shelf-open)");
      sharpen(macSidebar && wasCompactStrip !== compactStrip);
      wasCompactStrip = compactStrip;
    };
    // The snapshot command can render a hidden window, where WebKit pauses animation frames.
    if (macSidebar && document.hidden) setTimeout(update, 0);
    else requestAnimationFrame(update);
  };
  const observer = new MutationObserver(schedule);
  observer.observe(document.documentElement, { childList: true, subtree: true });
  if (macSidebar) {
    observer.observe(document.body, { attributes: true, attributeFilter: ["class"] });
  }
  addEventListener("resize", () => {
    for (const element of document.querySelectorAll("[data-symbol-size]")) delete element.dataset.symbolSize;
    schedule();
  });
}

async function loadSymbols() {
  // The native side takes at most 128 names a call.
  const names = [...pending].slice(0, 128);
  for (const name of names) pending.delete(name);
  if (pending.size) queueMicrotask(loadSymbols);
  try {
    const symbols = await window.__TAURI__.core.invoke("desktop_system_symbols", { names });
    if (!symbolStyles) {
      symbolStyles = document.createElement("style");
      document.head.append(symbolStyles);
    }
    for (const key of names) {
      const png = symbols[key];
      if (!png || !/^[A-Za-z0-9+/]+={0,2}$/.test(png)) continue;
      const [name, side, weight] = key.split("@");
      const selector = `.ui-icon[data-${platform}-symbol="${name}"]${side ? `[data-symbol-size="${side}@${weight}"]` : ""}`;
      symbolStyles.sheet.insertRule(`${selector} { background: currentColor; mask: url("data:image/png;base64,${png}") center / 100% 100% no-repeat; }`);
      symbolStyles.sheet.insertRule(`${selector} > * { visibility: hidden; }`);
    }
  } catch (error) {
    console.warn("Could not load system symbols", error);
  }
}

export function icon(name, className = "", symbol = appleSymbols[name]) {
  const shape = shapes[name];
  if (!shape) return "";
  let native = "";
  if (platform && symbol && /^[a-z0-9.]+$/.test(symbol)) {
    native = ` data-${platform}-symbol="${symbol}"`;
    request(symbol);
  }
  return `<svg class="ui-icon ${className}"${native} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${shape}</svg>`;
}

// Stack badge: the stack glyph and "1/2", beside the number in inbox rows and both PR headers.
export function stackBadge(position, depth) {
  if (!(depth > 1)) return "";
  const text = `Position ${position} of ${depth} in its stack`;
  return `<span class="stack-badge" title="${text}" aria-label="${text}">${icon("stack")}${position}/${depth}</span>`;
}

export function tierIcon(tier, fallback) {
  return icon(fallback, "", appleTierSymbols[tier]);
}
