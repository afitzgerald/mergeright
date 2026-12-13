import "./mermaid.js";
import { icon } from "./icons.js";
import { escape } from "./vendor/hunkwork/index.js";

// GitHub sends an avatar at up to 460 px unless asked for less. The largest one drawn is 24 pt.
export function sizedAvatar(href) {
  if (href.hostname === "avatars.githubusercontent.com") href.searchParams.set("s", "72");
  return href.href;
}

export { escape };

function markdownLink(text, href) {
  try {
    const url = new URL(href);
    if (url.protocol === "https:" && !url.username && !url.password) {
      return `<a href="${escape(url.href)}" data-external>${text}</a>`;
    }
  } catch {
    // Unsupported destinations stay as text.
  }
  return text;
}

export function externalLink(title, href) {
  return markdownLink(escape(title), href);
}

const knownTag = /<\/?(?:img|br|hr|p|div|span|a|pre|kbd|sub|sup|summary|details|blockquote|ul|ol|li|table|thead|tbody|tr|td|th|h[1-6]|picture|source|dl|dd|dt|video)\b[^>]*>/gi;
const inlineToken = /\\(?<escaped>[!"#$%&'()*+,\-./:;<=>?@[\]\\^_`{|}~])|(?<ticks>`+)(?<code>[^\n]+?)\k<ticks>(?!`)|(?<image>!)?\[(?<label>(?:\\.|[^\]\\\n])*)\]\((?<href><[^<>\n]+>|(?:\\.|[^()\s\\]|\([^()\n]*\))+)\)|(?<marker>\*{1,3}|(?<![\p{L}\p{N}])_{1,3}|~~)(?!\s)(?<emphasis>[^ \n](?:[^\n]*?\S)?)\k<marker>(?![*_~])|<(?<autolink>https:\/\/[^\s<>]+)>|(?<url>https:\/\/[^\s<>"'`*]+)/gu;

function attribute(tag, name) {
  // Read whole attributes so a word inside a quoted value cannot open a disclosure.
  for (const [, key, double, single, bare] of tag.matchAll(/\s([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    if (key.toLowerCase() === name) return double ?? single ?? bare ?? "";
  }
}

function inline(source, { depth = 0, links = true, allowImages = false } = {}) {
  if (depth >= 10) return escape(source);
  // Lower only the tags below. Everything else is escaped beside the text.
  const normalized = source.split(/(`+[^\n]+?`+)/g).map((part, index) => index % 2 ? part : part
    .replace(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi, (tag, attributes, text) => {
      const href = attribute(`<a${attributes}>`, "href");
      return href === undefined ? text : `[${text.replace(knownTag, "")}](<${href}>)`;
    })
    .replace(/<img\b[^>]*>/gi, tag => attribute(tag, "alt") ?? "")
    .replace(/<\/?(?:strong|b)\b[^>]*>/gi, "**")
    .replace(/<\/?(?:em|i)\b[^>]*>/gi, "*")
    .replace(/<\/?code\b[^>]*>/gi, "`")
    .replace(knownTag, "")).join("");

  let html = "";
  let cursor = 0;
  for (const match of normalized.matchAll(inlineToken)) {
    const { escaped, code, label, href, image, marker, emphasis, autolink, url } = match.groups;
    html += escape(normalized.slice(cursor, match.index));
    if (escaped) html += escape(escaped);
    else if (code !== undefined) {
      const text = /^ .* $/.test(code) && code.trim() ? code.slice(1, -1) : code;
      html += `<code>${escape(text)}</code>`;
    } else if (image && allowImages) {
      html += renderMedia(match[0], "image");
    } else if (href !== undefined) {
      const name = inline(label, { depth: depth + 1, links: false });
      html += links && !image ? markdownLink(name, href.replace(/^<|>$/g, "")) : name;
    } else if (marker) {
      const content = inline(emphasis, { depth: depth + 1, links });
      if (marker === "~~") html += `<del>${content}</del>`;
      else if (marker.length === 3) html += `<strong><em>${content}</em></strong>`;
      else if (marker.length === 2) html += `<strong>${content}</strong>`;
      else html += `<em>${content}</em>`;
    } else {
      const address = autolink ?? url.replace(/[.,!?;:]+$/, "");
      const open = address.split("(").length;
      const close = address.split(")").length;
      const target = !autolink && close > open ? address.replace(/\){1,}$/, suffix => suffix.slice(0, Math.max(0, suffix.length - (close - open)))) : address;
      html += links ? markdownLink(escape(target), target) : escape(target);
      if (url) html += escape(url.slice(target.length));
    }
    cursor = match.index + match[0].length;
  }
  return html + escape(normalized.slice(cursor));
}

export function inlineMarkdownWithoutLinks(text) {
  return inline(text, { links: false });
}

export function quoteReply(text, draft = "") {
  const body = (text ?? "").replace(/\r\n/g, "\n").trim();
  if (!body) return;
  const lines = body.split("\n");
  const afterQuote = lines.findIndex(line => !line.startsWith(">"));
  const firstOwn = afterQuote < 0 ? -1 : lines.findIndex((line, index) => index >= afterQuote && line.trim());
  const quoted = (firstOwn < 0 ? lines : lines.slice(firstOwn)).map(line => line ? `> ${line}` : ">").join("\n");
  const kept = draft.trim();
  return `${kept ? kept + "\n\n" : ""}${quoted}\n\n`;
}

const listLine = /^([ \t]*)([-*+]|\d+[.)])[ \t]+(.*)$/;
const headingLine = /^(#{1,6})[ \t]+(.+)$/;
const ruleLine = /^(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,}|<hr\s*\/?>)$/i;
const tablePipe = /(?<!\\)\|/;
const attachmentURL = /^https:\/\/github\.com\/user-attachments\/assets\/[0-9a-z-]+$/i;
// A video file linked on a line of its own, as Linear writes an uploaded screen recording.
const videoLink = /^\[([^\]]*)\]\((https:\/\/[^)\s]+)\)$/;
const videoFile = /\.(?:mov|mp4|m4v|webm)$/i;
const linkedVideo = (text) => {
  const [, label, url] = videoLink.exec(text) ?? [];
  if (!url) return;
  let path = "";
  try { path = new URL(url).pathname; } catch { return; }
  if (videoFile.test(label) || videoFile.test(path)) return { label, url };
};

function blockKind(line, next) {
  const text = line.trim();
  if (!text) return "blank";
  if (headingLine.test(text)) return "heading";
  if (ruleLine.test(text)) return "rule";
  if (/^>\s*/.test(text)) return "quote";
  if (listLine.test(line)) return "list";
  if (tablePipe.test(text) && next?.includes("|")) {
    const separators = tableCells(next);
    if (separators.every(cell => /^:?-+:?$/.test(cell)) && separators.length === tableCells(text).length) return "tableHeader";
  }
  if (text.startsWith("|")) return "table";
  if (/^!\[.*\]\(.+\)$|^<img\s/i.test(text)) return "image";
  if (attachmentURL.test(text) || /^<video\s/i.test(text) || linkedVideo(text)) return "video";
  return "prose";
}

function renderList(lines) {
  const roots = [];
  const ancestors = [];
  for (const line of lines) {
    const [, spaces, marker, contents] = listLine.exec(line);
    const indent = spaces.replaceAll("\t", "    ").length;
    const task = /^\[([ x])\][ \t]+(.*)$/i.exec(contents);
    const item = { indent, marker, contents: task?.[2] ?? contents, checked: task && task[1] !== " ", children: [] };
    while (ancestors.length && ancestors.at(-1).indent >= indent) ancestors.pop();
    // Keep the nesting bounded even when a document contains deeply machine-generated lists.
    if (ancestors.length === 12) ancestors.pop();
    (ancestors.at(-1)?.children ?? roots).push(item);
    ancestors.push(item);
  }
  return listMarkup(roots);
}

function listMarkup(items, depth = 0) {
  let html = "";
  let tag;
  for (const item of items) {
    const ordered = /^\d/.test(item.marker);
    const nextTag = ordered ? "ol" : "ul";
    const number = ordered ? item.marker.slice(0, -1) : "";
    if (nextTag !== tag) {
      if (tag) html += `</${tag}>`;
      tag = nextTag;
      html += `<${tag} class="md-list" role="list"${ordered ? ` start="${number}"` : ""}>`;
    }
    const task = item.checked !== null;
    const marker = task
      ? `<input type="checkbox" disabled aria-label="${item.checked ? "Completed" : "Incomplete"}"${item.checked ? " checked" : ""}>`
      : `<span aria-hidden="true" class="md-marker">${ordered ? item.marker : ["•", "◦", "▪"][Math.min(depth, 2)]}</span>`;
    html += `<li${ordered ? ` value="${number}"` : ""}><div class="md-list-row">${marker}<span>${inline(item.contents)}</span></div>${listMarkup(item.children, depth + 1)}</li>`;
  }
  return tag ? html + `</${tag}>` : "";
}

function tableCells(line) {
  return line.trim().replace(/^\||(?<!\\)\|$/g, "").split(tablePipe).map(cell => cell.trim());
}

function renderTable(lines, hasHeader) {
  const rows = lines.map(tableCells);
  const content = cell => /^<img\s[^>]*>$/i.test(cell) ? renderMedia(cell, "image") : inline(cell, { allowImages: true });
  const row = (cells, tag) => `<tr>${cells.map(cell => `<${tag}${tag === "th" ? ' scope="col"' : ""}>${content(cell)}</${tag}>`).join("")}</tr>`;
  return `<div class="md-table" role="region" aria-label="Table" tabindex="0"><table>${hasHeader ? `<thead>${row(rows[0], "th")}</thead>` : ""}<tbody>${rows.slice(hasHeader ? 2 : 0).map(cells => row(cells, "td")).join("")}</tbody></table></div>`;
}

function renderMedia(text, kind) {
  const video = kind === "video" && linkedVideo(text);
  if (video) return mediaFigure(video.url, video.label || "Video", "video");
  const image = /^!\[(.*)\]\((.+)\)$/.exec(text);
  const target = (image?.[2] ?? (attachmentURL.test(text) ? text : attribute(text, "src")))?.replace(/^<|>$/g, "");
  const alt = image?.[1] ?? attribute(text, "alt");
  const label = alt || (kind === "image" ? "Image" : "Video");
  return mediaFigure(target, label, kind);
}

export function mediaFigure(target, label, kind) {
  const fallback = markdownLink(escape(label), target);
  if (!fallback.startsWith("<a")) return `<p class="md-media">${fallback}</p>`;
  return `<figure class="md-media" data-media-url="${escape(target)}" data-media-kind="${kind}" data-media-label="${escape(label)}">
    <figcaption>${kind === "image" ? icon("files", "", "photo") : icon("external", "", "play.rectangle")}${fallback}</figcaption></figure>`;
}

function renderLines(source) {
  const lines = source.split("\n");
  const blocks = [];
  for (let start = 0; start < lines.length;) {
    const first = start++;
    const line = lines[first].trim();
    const kind = blockKind(lines[first], lines[start]);
    if (kind === "blank") continue;
    if (kind === "heading") {
      const [, marker, text] = headingLine.exec(line);
      blocks.push(`<h${marker.length} class="md-heading">${inline(text.replace(/[ \t]+#+$/, ""))}</h${marker.length}>`);
    } else if (kind === "rule") blocks.push("<hr>");
    else if (kind === "image" || kind === "video") blocks.push(renderMedia(line, kind));
    else if (kind === "tableHeader" || kind === "table") {
      // Without a separator row, keep the leading pipe requirement for headerless tables.
      const row = kind === "tableHeader" ? tablePipe : /^\s*\|/;
      while (start < lines.length && row.test(lines[start])) start++;
      blocks.push(renderTable(lines.slice(first, start), kind === "tableHeader"));
    } else {
      while (start < lines.length && blockKind(lines[start], lines[start + 1]) === kind) start++;
      const group = lines.slice(first, start);
      if (kind === "list") blocks.push(renderList(group));
      else if (kind === "quote") blocks.push(`<blockquote>${inline(group.map(line => line.trim().replace(/^>\s?/, "")).join("\n"))}</blockquote>`);
      else {
        const text = inline(group.map(line => line.trim()).join("\n"));
        if (text) blocks.push(`<p>${text}</p>`);
      }
    }
  }
  return blocks.join("");
}

function markdownTokens(source) {
  const tokens = [];
  const disclosures = [];
  const boundaries = /<!--[\s\S]*?-->|^ {0,3}(?<fence>`{3,}|~{3,})(?<hint>[^\n]*)(?:\n|$)|(?<details><\/?details(?=[\s>])(?:[^<>"']|"[^"]*"|'[^']*')*>)/gim;
  let cursor = 0;
  let match;
  while ((match = boundaries.exec(source))) {
    if (match.index > cursor) tokens.push({ text: source.slice(cursor, match.index) });
    const { fence, hint, details } = match.groups;
    if (fence) {
      const closing = new RegExp(`^ {0,3}${fence[0]}{${fence.length},}[ \\t]*(?:\\n|$)`, "gm");
      closing.lastIndex = boundaries.lastIndex;
      const end = closing.exec(source);
      const code = source.slice(boundaries.lastIndex, end?.index ?? source.length).replace(/^\n+|\n+$/g, "");
      tokens.push({ code, language: hint.trim().split(/\s+/, 1)[0].toLowerCase() });
      boundaries.lastIndex = end ? closing.lastIndex : source.length;
    } else if (details?.startsWith("</")) {
      const opened = disclosures.pop();
      if (opened) opened.close = tokens.length;
      tokens.push({});
    } else if (details) {
      const opened = { disclosure: true, open: attribute(details, "open") !== undefined };
      tokens.push(opened);
      disclosures.push(opened);
    }
    cursor = boundaries.lastIndex;
  }
  if (cursor < source.length) tokens.push({ text: source.slice(cursor) });
  return tokens;
}

function mermaidMarkup(source, fallback) {
  if (source.length > 50_000) return fallback;
  return `<figure class="md-diagram">
    <iframe data-mermaid="${escape(source)}" sandbox="allow-scripts" title="Diagram" tabindex="-1" loading="lazy"
      src="mermaid-frame.html" referrerpolicy="no-referrer" aria-hidden="true"></iframe>
    ${fallback}
  </figure>`;
}

function renderTokens(tokens, start, end, depth = 0, firstText = undefined) {
  let html = "";
  let prose = "";
  for (let index = start; index < end; index++) {
    const token = tokens[index];
    if (token.text !== undefined) {
      prose += index === start && firstText !== undefined ? firstText : token.text;
      continue;
    }
    if (token.code !== undefined) {
      html += renderLines(prose);
      prose = "";
      if (token.code) {
        const code = `<pre><code>${escape(token.code)}</code></pre>`;
        html += token.language === "mermaid" ? mermaidMarkup(token.code, code) : code;
      }
    } else if (token.disclosure && token.close !== undefined && depth < 12) {
      html += renderLines(prose);
      prose = "";
      const beginning = tokens[index + 1]?.text;
      const summary = beginning && /^\s*<summary\b[^>]*>([\s\S]*?)<\/summary\s*>/i.exec(beginning);
      const body = renderTokens(tokens, index + 1, token.close, depth + 1, summary ? beginning.slice(summary[0].length) : undefined);
      html += `<details class="md-disclosure"${token.open ? " open" : ""}><summary>${inline(summary?.[1].trim() || "Details")}</summary><div>${body}</div></details>`;
      index = token.close;
    }
  }
  return html + renderLines(prose);
}

export function markdown(value) {
  if (typeof value !== "string" || !value.trim()) return "";
  const tokens = markdownTokens(value.replace(/\r\n?/g, "\n"));
  return renderTokens(tokens, 0, tokens.length);
}

export function dateLabel(value) {
  if (!value) return "";
  const date = new Date(typeof value === "number" ? value * 1000 : value);
  return Number.isNaN(date.valueOf()) ? "" : date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function label(value) {
  const text = String(value ?? "").replace(/([a-z])([A-Z])/g, "$1 $2").replaceAll("_", " ").toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function login(value) {
  return typeof value === "string" ? value : value?.login ?? value?.user?.login ?? value?.name ?? "Unknown";
}
