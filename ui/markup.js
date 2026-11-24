import "./mermaid.js";
import { icon } from "./icons.js";

export function escape(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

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
  const pattern = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i");
  const match = pattern.exec(tag);
  return match?.[1] ?? match?.[2];
}

function inline(source, depth = 0, links = true) {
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
    } else if (href !== undefined) {
      const name = inline(label, depth + 1, false);
      html += links && !image ? markdownLink(name, href.replace(/^<|>$/g, "")) : name;
    } else if (marker) {
      const content = inline(emphasis, depth + 1, links);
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
  return inline(text, 0, false);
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

function blockKind(line) {
  const text = line.trim();
  if (!text) return "blank";
  if (headingLine.test(text)) return "heading";
  if (ruleLine.test(text)) return "rule";
  if (/^>\s*/.test(text)) return "quote";
  if (listLine.test(line)) return "list";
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
  return line.trim().replace(/^\||(?<!\\)\|$/g, "").split(/(?<!\\)\|/).map(cell => cell.trim());
}

function renderTable(lines) {
  const rows = lines.map(tableCells);
  const hasHeader = rows.length > 1 && rows[1].every(cell => /^:?-+:?$/.test(cell));
  const row = (cells, tag) => `<tr>${cells.map(cell => `<${tag}${tag === "th" ? ' scope="col"' : ""}>${inline(cell)}</${tag}>`).join("")}</tr>`;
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
    const line = lines[start].trim();
    const kind = blockKind(lines[start++]);
    if (kind === "blank") continue;
    if (kind === "heading") {
      const [, marker, text] = headingLine.exec(line);
      blocks.push(`<h${marker.length} class="md-heading">${inline(text.replace(/[ \t]+#+$/, ""))}</h${marker.length}>`);
    } else if (kind === "rule") blocks.push("<hr>");
    else if (kind === "image" || kind === "video") blocks.push(renderMedia(line, kind));
    else {
      const first = start - 1;
      while (start < lines.length && blockKind(lines[start]) === kind) start++;
      const group = lines.slice(first, start);
      if (kind === "list") blocks.push(renderList(group));
      else if (kind === "table") blocks.push(renderTable(group));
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
  const boundaries = /<!--[\s\S]*?-->|^ {0,3}(?<fence>`{3,}|~{3,})(?<hint>[^\n]*)(?:\n|$)|(?<details><\/?details(?=[\s>])[^>]*>)/gim;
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
      const opened = { disclosure: true };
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
    <iframe data-mermaid="${escape(source)}" sandbox="allow-scripts" title="Diagram" tabindex="-1"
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
      html += `<details class="md-disclosure"><summary>${inline(summary?.[1].trim() || "Details")}</summary><div>${body}</div></details>`;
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

const codeLanguages = new Map(Object.entries({
  swift: "swift",
  c: "c h",
  cpp: "cc cpp cxx hpp hh",
  objc: "m mm",
  js: "js jsx mjs cjs",
  ts: "ts tsx mts",
  python: "py pyi",
  ruby: "rb rake gemspec",
  go: "go",
  rust: "rs",
  java: "java",
  kotlin: "kt kts",
  php: "php",
  csharp: "cs",
  shell: "sh bash zsh fish ksh",
  sql: "sql",
  html: "html htm xhtml vue svelte xml plist svg",
  css: "css scss sass less",
  json: "json jsonc json5",
  yaml: "yaml yml",
  toml: "toml",
  markdown: "md markdown mdx",
}).flatMap(([language, extensions]) => extensions.split(" ").map(extension => [extension, language])));

const namedLanguages = new Map(Object.entries({
  dockerfile: "dockerfile containerfile",
  shell: "makefile gnumakefile env env.example env.sample zshrc bashrc bash_profile zprofile profile zshenv inputrc envrc gitignore gitattributes",
  ruby: "gemfile rakefile podfile fastfile brewfile vagrantfile berksfile guardfile thorfile appfile matchfile deliverfile",
  toml: "gitconfig cargo.lock",
  go: "go.mod go.sum",
  markdown: "readme",
  plaintext: "license",
}).flatMap(([language, names]) => names.split(" ").map(name => [name, language])));

const interpreters = new Map(Object.entries({
  sh: "shell", bash: "shell", zsh: "shell", dash: "shell", ksh: "shell", fish: "shell",
  python: "python", ruby: "ruby", node: "js", deno: "ts", bun: "ts", php: "php", swift: "swift",
}));

function codeLanguage(path, firstLine) {
  const name = path?.split("/").at(-1)?.toLowerCase() ?? "";
  if (namedLanguages.has(name)) return namedLanguages.get(name);
  if (name.startsWith("dockerfile.")) return "dockerfile";
  if (/^\.[^.]+$/.test(name)) return namedLanguages.get(name.slice(1)) ?? "shell";
  const extension = name.includes(".") && codeLanguages.get(name.split(".").at(-1));
  if (extension) return extension;
  if (firstLine?.startsWith("#!")) {
    for (const word of firstLine.slice(2).split(/\s+/)) {
      const command = word.split("/").at(-1).toLowerCase().match(/^[a-z]+/)?.[0];
      if (interpreters.has(command)) return interpreters.get(command);
    }
  }
}

const vocabulary = {
  swift: [
    "associatedtype class deinit enum extension fileprivate func import init inout internal let open operator private precedencegroup protocol public rethrows static struct subscript typealias var actor async await break case catch continue default defer do else fallthrough for guard if in repeat return throw switch where while as Any catch false is nil super self Self throws true try some any nonisolated isolated consuming borrowing each package didSet willSet get set mutating nonmutating indirect lazy final required convenience override dynamic weak unowned optional infix prefix postfix",
    "Int Int8 Int16 Int32 Int64 UInt UInt8 UInt16 UInt32 UInt64 Double Float Bool String Character Array Dictionary Set Optional Result Data Date URL Void Never AnyObject",
  ],
  objc: [
    "@interface @implementation @property @end @synthesize @dynamic @selector @protocol @class if else for while do switch case default break continue return goto typedef struct union enum static const extern inline sizeof void nil YES NO self super id BOOL instancetype nonatomic atomic strong weak copy assign readonly readwrite",
    "NSString NSArray NSDictionary NSMutableArray NSMutableDictionary NSNumber NSObject NSError NSData NSDate CGRect CGFloat CGPoint CGSize int char float double long short unsigned signed",
  ],
  c: [
    "auto break case char const continue default do double else enum extern float for goto if inline int long register restrict return short signed sizeof static struct switch typedef union unsigned void volatile while bool true false NULL",
    "size_t uint8_t uint16_t uint32_t uint64_t int8_t int16_t int32_t int64_t std string vector map set wchar_t",
  ],
  cpp: [
    "auto break case char const continue default do double else enum extern float for goto if inline int long register restrict return short signed sizeof static struct switch typedef union unsigned void volatile while bool true false NULL class public private protected virtual override final template typename namespace using new delete this nullptr operator friend explicit constexpr consteval noexcept decltype static_cast dynamic_cast const_cast reinterpret_cast try catch throw mutable concept requires co_await co_return co_yield",
    "size_t uint8_t uint16_t uint32_t uint64_t int8_t int16_t int32_t int64_t std string vector map set wchar_t",
  ],
  js: [
    "await async break case catch class const continue debugger default delete do else export extends finally for function if import in instanceof let new of return static super switch this throw try typeof var void while with yield null true false undefined get set from as",
    "string number boolean any unknown never object symbol bigint Promise Array Record Partial Map Set Object JSON Math Date RegExp Error",
  ],
  ts: [
    "await async break case catch class const continue debugger default delete do else export extends finally for function if import in instanceof let new of return static super switch this throw try typeof var void while with yield null true false undefined get set from as interface type enum implements declare namespace public private protected readonly abstract override satisfies keyof infer is asserts",
    "string number boolean any unknown never object symbol bigint Promise Array Record Partial Map Set Object JSON Math Date RegExp Error",
  ],
  python: [
    "and as assert async await break class continue def del elif else except finally for from global if import in is lambda None nonlocal not or pass raise return try while with yield True False match case self cls",
    "int float str bool list dict set tuple bytes object Exception ValueError TypeError KeyError Optional List Dict Any Union",
  ],
  ruby: ["alias and begin break case class def defined? do else elsif end ensure false for if in module next nil not or redo rescue retry return self super then true undef unless until when while yield attr_accessor attr_reader attr_writer require require_relative include extend lambda proc puts raise new"],
  go: [
    "break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var nil true false iota make new len cap append copy delete panic recover",
    "string int int8 int16 int32 int64 uint uint8 uint16 uint32 uint64 uintptr byte rune float32 float64 complex64 complex128 bool error any",
  ],
  rust: [
    "as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while union macro_rules",
    "i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize f32 f64 bool char str String Vec Option Result Box Rc Arc HashMap HashSet",
  ],
  java: [
    "abstract assert break case catch class const continue default do else enum extends final finally for goto if implements import instanceof interface native new package private protected public return static strictfp super switch synchronized this throw throws transient try var void volatile while true false null record sealed permits yield",
    "boolean byte char double float int long short String Object Integer Double Boolean List Map Set Optional Stream Exception",
  ],
  kotlin: [
    "as break by catch class companion const constructor continue crossinline data delegate do dynamic else enum external false final finally for fun get if import in infix init inline interface internal is lateinit noinline null object open operator out override package private protected public reified return sealed set super suspend this throw true try typealias typeof val var vararg when where while it",
    "Int Long Double Float Boolean String Char Any Unit Nothing List Map Set MutableList MutableMap Array",
  ],
  php: ["abstract and array as break callable case catch class clone const continue declare default do echo else elseif empty enddeclare endfor endforeach endif endswitch endwhile enum extends final finally fn for foreach function global goto if implements include include_once instanceof insteadof interface isset list match namespace new or print private protected public readonly require require_once return static switch throw trait try unset use var while xor yield true false null"],
  csharp: [
    "abstract as async await base break case catch checked class const continue default delegate do else enum event explicit extern false finally fixed for foreach get goto if implicit in interface internal is lock namespace new null operator out override params partial private protected public readonly record ref return sealed set sizeof stackalloc static struct switch this throw true try typeof unchecked unsafe using var virtual void volatile when where while yield nameof",
    "bool byte char decimal double float int long object sbyte short string uint ulong ushort dynamic Task List Dictionary IEnumerable Exception",
  ],
  shell: ["if then else elif fi for while until do done case esac function select in return break continue local export readonly declare typeset source alias unalias set unset shift trap exit eval exec echo printf cd test"],
  sql: [
    "SELECT FROM WHERE INSERT INTO VALUES UPDATE SET DELETE CREATE TABLE ALTER DROP INDEX VIEW JOIN LEFT RIGHT INNER OUTER FULL ON GROUP BY ORDER HAVING LIMIT OFFSET UNION ALL DISTINCT AS AND OR NOT NULL IS IN EXISTS BETWEEN LIKE CASE WHEN THEN ELSE END PRIMARY KEY FOREIGN REFERENCES CONSTRAINT DEFAULT UNIQUE CASCADE RETURNING WITH select from where insert into values update set delete create table alter drop index view join left right inner outer full on group by order having limit offset union all distinct as and or not null is in exists between like case when then else end with returning",
    "INT INTEGER BIGINT SMALLINT TEXT VARCHAR CHAR BOOLEAN DATE TIMESTAMP TIMESTAMPTZ NUMERIC DECIMAL REAL JSON JSONB UUID SERIAL",
  ],
  html: ["html head body div span a p ul ol li table tr td th form input button script style link meta title img section header footer nav main article aside template slot"],
  css: ["important media supports keyframes import charset font-face root and not only from to"],
  json: ["true false null"],
  yaml: ["true false null yes no on off ~"],
  toml: ["true false"],
  dockerfile: ["FROM RUN CMD LABEL MAINTAINER EXPOSE ENV ADD COPY ENTRYPOINT VOLUME USER WORKDIR ARG ONBUILD STOPSIGNAL HEALTHCHECK SHELL AS from run cmd label expose env add copy entrypoint volume user workdir arg as"],
};

const cStyle = new Set("swift c cpp objc js ts go rust java kotlin php csharp css".split(" "));
const hashComments = new Set("c cpp python ruby php shell yaml toml dockerfile".split(" "));
const nestedComments = new Set(["swift", "rust", "kotlin"]);
const identifierExtras = {
  swift: "$", js: "$", ts: "$", ruby: "?!", shell: "-", html: "-:", css: "-", yaml: "-", toml: "-",
};
const attributeLeaders = {
  swift: "@", objc: "@", js: "@", ts: "@", python: "@", ruby: "@$", rust: "#", java: "@",
  kotlin: "@", php: "$", csharp: "[", shell: "$", css: "@", dockerfile: "$",
};
const lexers = new Map();

function lexer(language) {
  if (!language || language === "plaintext") return;
  if (lexers.has(language)) return lexers.get(language);
  const block = cStyle.has(language) || language === "sql" ? ["/*", "*/"] :
    language === "html" ? ["<!--", "-->"] : undefined;
  const line = [
    ...(cStyle.has(language) ? ["//"] : []),
    ...(hashComments.has(language) ? ["#"] : []),
    ...(language === "sql" ? ["--"] : []),
  ];
  const doubleTriple = '"""', singleTriple = "'''";
  const multiline = ["js", "ts", "go"].includes(language) ? ["`"] :
    language === "swift" || language === "kotlin" ? [doubleTriple] :
    language === "python" || language === "toml" ? [doubleTriple, singleTriple] : [];
  const quotes = language === "markdown" ? ["`"] : language === "swift" || language === "json" ? ['"'] : ['"', "'"];
  const prefix = language === "python" ? "(?:[rRfFbBuU]|[rR][bBfF]|[bBfF][rR])" :
    language === "rust" ? "(?:[rR]|[bB][rR]?)" : "";
  const literal = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const escapeClass = (value) => value.replace(/[\]\\^-]/g, "\\$&");
  const delimiters = [...multiline, ...quotes].map(literal).join("|");
  const leaders = attributeLeaders[language];
  const attribute = leaders === "[" ? /\[(?=[\s\S])/.source : leaders ?
    `[${escapeClass(leaders)}](?:\\[|[\\p{L}_][\\p{L}\\p{M}\\p{N}_.]*)` : "";
  const extras = escapeClass(identifierExtras[language] ?? "");
  const lexemes = [
    ...(line.length ? [`(?<comment>${line.map(literal).join("|")})`] : []),
    ...(block ? [`(?<block>${literal(block[0])})`] : []),
    ...(language === "swift" ? ['(?<hash>#+)(?<rawQuote>"""|")?'] : []),
    ...(prefix ? [`(?<prefix>${prefix})(?<prefixedQuote>${delimiters})`] : []),
    `(?<quote>${delimiters})`,
    /(?<number>(?:\p{N}|\.(?=\p{N}))(?:[eEpP][+-]|[\p{L}\p{M}\p{N}_.])*)/u.source,
    `(?<word>[\\p{L}_${extras}][\\p{L}\\p{M}\\p{N}_${extras}]*)`,
    ...(attribute ? [`(?<attribute>${attribute})`] : []),
  ];
  const [keywordList = "", typeList = ""] = vocabulary[language] ?? [];
  const result = {block, nested: nestedComments.has(language), multiline, escapes: language !== "markdown",
    keywords: new Set(keywordList.split(" ")), types: new Set(typeList.split(" ")),
    tokens: new RegExp(lexemes.join("|"), "gu")};
  lexers.set(language, result);
  return result;
}

function consumeBlock(source, cursor, depth, {block: [open, close], nested}) {
  while (depth) {
    const end = source.indexOf(close, cursor);
    const start = nested ? source.indexOf(open, cursor) : -1;
    if (start >= 0 && (end < 0 || start < end)) {
      depth++;
      cursor = start + open.length;
    } else if (end >= 0) {
      depth--;
      cursor = end + close.length;
    } else return [source.length, {depth}];
  }
  return [cursor, undefined];
}

function consumeString(source, cursor, state, multiline) {
  const {terminator, escapes} = state;
  for (; cursor < source.length; cursor++) {
    if (escapes && source[cursor] === "\\") cursor++;
    else if (source.startsWith(terminator, cursor)) return [cursor + terminator.length, undefined];
  }
  return [source.length, multiline ? state : undefined];
}

function endBracketedAttribute(source, cursor) {
  let depth = 1;
  while (cursor < source.length && depth) {
    if (source[cursor] === "[") depth++;
    if (source[cursor] === "]") depth--;
    cursor++;
  }
  return cursor;
}

const callSuffix = / *\(/y;

function wordCategory(word, source, cursor, spec) {
  if (spec.keywords.has(word)) return "keyword";
  if (spec.types.has(word)) return "type";
  callSuffix.lastIndex = cursor;
  if (callSuffix.test(source)) return "function";
  // A single capital is an ordinary variable, not a type.
  if (/^\p{Uppercase}/u.test(word) && [...word.replace(/\p{M}/gu, "")].length > 1) return "type";
}

function scanCode(source, spec, initial, emit) {
  if (!spec || source.length > 2000) return initial;
  let cursor = 0;
  let state = initial;
  if (state?.depth) {
    [cursor, state] = consumeBlock(source, 0, state.depth, spec);
    emit?.("comment", 0, cursor);
  } else if (state?.terminator) {
    [cursor, state] = consumeString(source, 0, state, true);
    emit?.("string", 0, cursor);
  }
  while (cursor < source.length) {
    spec.tokens.lastIndex = cursor;
    const match = spec.tokens.exec(source);
    if (!match) break;
    const start = match.index;
    cursor = start + match[0].length;
    const {comment, block, hash, rawQuote, prefix, prefixedQuote, quote, number, word, attribute} = match.groups;
    if (comment) {
      emit?.("comment", start, source.length);
      break;
    }
    if (block) {
      [cursor, state] = consumeBlock(source, cursor, 1, spec);
      emit?.("comment", start, cursor);
    } else if (rawQuote || prefixedQuote || quote) {
      const delimiter = rawQuote ?? prefixedQuote ?? quote;
      const terminator = delimiter + (hash ?? "");
      [cursor, state] = consumeString(source, cursor, {terminator, escapes: spec.escapes && !hash && !prefix},
        spec.multiline.includes(delimiter));
      emit?.("string", start, cursor);
    } else if (attribute) {
      if (attribute.endsWith("[")) cursor = endBracketedAttribute(source, cursor);
      emit?.("attribute", start, cursor);
    } else if (number) {
      emit?.("number", start, cursor);
    } else if (word && emit) {
      const category = wordCategory(word, source, cursor, spec);
      if (category) emit(category, start, cursor);
    }
  }
  return state;
}

function renderedCode(source, spec, state, render) {
  let html = "";
  let previous = 0;
  const next = scanCode(source, spec, state, (kind, start, end) => {
    if (start === end) return;
    if (start > previous) html += render(source.slice(previous, start), previous);
    html += `<span class="syntax-${kind}">${render(source.slice(start, end), start)}</span>`;
    previous = end;
  });
  return {html: html + render(source.slice(previous), previous), next};
}

export function highlight(source, path, render = escape) {
  return renderedCode(source, lexer(codeLanguage(path)), undefined, render).html;
}

const patchHighlightCache = new WeakMap();

function patchHighlightModel(lines, path) {
  const known = patchHighlightCache.get(lines);
  if (known?.path === path) return known;
  const first = lines.find(line => line.right === 1);
  const spec = lexer(codeLanguage(path, first?.text));
  let old, next;
  const starts = new Map();
  // Walk the parsed hunk, not the visible chunks or the paired split rows.
  // Each revision carries its own state. Shared context uses the new state.
  if (spec) for (const line of lines) {
    if (line.type === "range") {
      if (/^@@ /.test(line.text)) old = next = undefined;
      continue;
    }
    const state = line.type === "removed" ? old : next;
    if (state) starts.set(line.id, state);
    const end = scanCode(line.text, spec, state);
    if (line.type !== "added") old = old === state ? end : scanCode(line.text, spec, old);
    if (line.type !== "removed") next = end;
  }
  const highlight = (line, render = escape) => renderedCode(line.text, spec, starts.get(line.id), render).html;
  const model = {path, spec, highlight};
  patchHighlightCache.set(lines, model);
  return model;
}

const contextHighlighters = new WeakMap();

function contextHighlighter(lines, spec) {
  const cached = contextHighlighters.get(lines);
  if (cached?.spec === spec) return cached.highlight;
  // Sparse checkpoints let a newly revealed gap start with the correct state, even
  // when the reader jumps backward. Untouched lines after it need no scan.
  let cursor = 0;
  let state;
  let previousState;
  const stride = 256;
  const checkpoints = [state];
  function step(next) {
    previousState = state;
    state = next;
    cursor++;
    if (cursor % stride === 0) checkpoints[cursor / stride] = state;
  }
  const highlight = (line, render) => {
    const index = -line.id - 1;
    if (cursor > 0 && index === cursor - 1) return renderedCode(line.text, spec, previousState, render).html;
    if (index < cursor) {
      cursor = index - index % stride;
      state = checkpoints[cursor / stride];
    }
    while (cursor < index) step(scanCode(lines[cursor], spec, state));
    const result = renderedCode(line.text, spec, state, render);
    step(result.next);
    return result.html;
  };
  contextHighlighters.set(lines, {spec, highlight});
  return highlight;
}

export function patchHighlighter(lines, path, context) {
  const {spec, highlight} = patchHighlightModel(lines, path);
  if (!spec || !context) return highlight;
  const revealed = contextHighlighter(context, spec);
  return (line, render = escape) => line.id < 0 ? revealed(line, render) : highlight(line, render);
}

export function highlightFile(source, path) {
  const lines = source.split("\n");
  const spec = lexer(codeLanguage(path, lines[0]));
  if (!spec) return escape(source);
  let state;
  return lines.map(line => {
    const {html, next} = renderedCode(line, spec, state, escape);
    state = next;
    return html;
  }).join("\n");
}
