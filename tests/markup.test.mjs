import assert from "node:assert/strict";
import { test } from "node:test";
import { inlineMarkdownWithoutLinks, markdown, quoteReply } from "../ui/markup.js";

test("renders the Markdown sample in block order", () => {
  const html = markdown([
    "# Session review", "An example with **emphasis**, `inline code` and a [link](https://example.test).",
    "- [x] Refresh once\n  - Include concurrent callers\n- [ ] Retry on failure",
    "| Check | Result |\n| --- | --- |\n| Retry | Passed |\n| Timeout | Pending |",
    "> Keep the previous session until the new one is ready.",
    "```swift\nlet next = try await refresh()\n```",
    "<details><summary>Earlier review</summary>\n\nThe first run timed out.\n</details>",
  ].join("\r\n\r\n"));
  const blocks = ["<h1", "<p>", "<ul", "<table", "<blockquote>", "<pre>", "<details"];
  assert.ok(blocks.every((block, index) => html.indexOf(block) >= 0 &&
    (index === 0 || html.indexOf(blocks[index - 1]) < html.indexOf(block))));
  assert.match(html, /<strong>emphasis<\/strong>, <code>inline code<\/code>/);
  assert.match(html, /aria-label="Completed" checked/);
  assert.match(html, /aria-label="Incomplete">/);
  assert.match(html, /Refresh once<\/span><\/div><ul.*?◦.*?Include concurrent callers/);
  assert.match(html, /<thead>.*<th scope="col">Check<\/th>/);
  assert.match(html, /<summary>Earlier review<\/summary><div><p>The first run timed out\.<\/p>/);
});

test("preserves disclosure nesting and fenced code, without activating inline HTML", () => {
  const html = markdown(
    "<!-- hidden metadata -->before\n" +
    "<DETAILS open onclick=\"action()\"><summary>**Outer**</summary>\n" +
    "<details><summary>Inner</summary>\n```html\n<!-- keep in code -->\n<details>literal</details>\n```\n</details>\n" +
    "</DETAILS>\nafter",
  );
  assert.doesNotMatch(html, /hidden metadata|onclick=/);
  assert.match(html, /^<p>before<\/p><details class="md-disclosure" open><summary><strong>Outer<\/strong><\/summary>/);
  assert.match(html, /<details class="md-disclosure"><summary>Inner<\/summary><div><pre><code>&lt;!-- keep in code --&gt;\n&lt;details&gt;literal&lt;\/details&gt;/);
  assert.match(html, /<\/details><\/div><\/details><p>after<\/p>$/);
  assert.match(markdown("<details>\nnever closes"), /never closes/);
});

test("only a disclosure's own open attribute expands it", () => {
  const html = markdown(
    '<details title="keep open if x > y" data-open="true">A</details>' +
    '<details name="group" OPEN="">B</details><details title="x > y" open="open">C</details>',
  );
  assert.deepEqual(html.match(/<details[^>]*>/g), [
    '<details class="md-disclosure">', '<details class="md-disclosure" open>', '<details class="md-disclosure" open>',
  ]);
});

test("a screenshot table without outer pipes keeps its rows, captions and image attachments", () => {
  const html = markdown([
    "<details open>", "<summary>Previews</summary>", "",
    "Example | Phone | Desktop", ":---|:---:|---:",
    "Search | ![Small](https://example.test/phone) | ![Large](https://example.test/desktop)",
    "**Edit** \\| save | <img src='https://example.test/edit' alt='Edit' onerror='bad()'> | [Notes](https://example.test/notes)",
    "After the table.", "</details>",
  ].join("\r\n"));
  assert.match(html, /<thead><tr><th scope="col">Example<\/th><th scope="col">Phone<\/th><th scope="col">Desktop<\/th>/);
  assert.match(html, /<tbody><tr><td>Search<\/td><td><figure class="md-media"/);
  assert.match(html, /<td><strong>Edit<\/strong> \| save<\/td>/);
  assert.deepEqual([...html.matchAll(/data-media-url="https:\/\/example.test\/(\w+)" data-media-kind="image" data-media-label="(\w+)"/g)]
    .map(match => match.slice(1)), [["phone", "Small"], ["desktop", "Large"], ["edit", "Edit"]]);
  assert.match(html, /data-external>Notes<\/a><\/td><\/tr><\/tbody><\/table><\/div><p>After the table\.<\/p>/);
  assert.doesNotMatch(html, /onerror|<img/);
});

test("table images use the same safe destinations and code boundaries as standalone previews", () => {
  const html = markdown([
    "| Before | After |", "| --- | --- |",
    "| **Screens** ![One](https://example.test/one) ![Two](https://example.test/two) | ![Blocked](http://example.test/blocked) |",
    "| `![Literal](https://example.test/code)` | ![Bad](https://user:pass@example.test/private) |",
  ].join("\n"));
  assert.deepEqual(html.match(/data-media-url="[^"]*"/g), ['data-media-url="https://example.test/one"', 'data-media-url="https://example.test/two"']);
  assert.match(html, /<strong>Screens<\/strong> <figure/);
  assert.match(html, /<code>!\[Literal\]\(https:\/\/example.test\/code\)<\/code>/);
  assert.doesNotMatch(html, /http:|user:pass|<img/);
});

test("ordinary pipes and mismatched separators do not start a table", () => {
  const html = markdown("left | right\nrun A | B\n\none | two\n---|---|---\n\none \\| two\n---\n");
  assert.doesNotMatch(html, /<table>/);
});

test("renders mixed list markers, headerless tables and rules", () => {
  const html = markdown("7) first\n\t+ second\n9. third\n\n| unheaded | escaped \\| pipe |\n\n***\n\n### Subheading");
  assert.match(html, /<ol[^>]+start="7">.*?<li value="7">/);
  assert.match(html, /first<\/span><\/div><ul.*?second.*?<\/ul><\/li><li value="9">/);
  assert.match(html, /<table><tbody><tr><td>unheaded<\/td><td>escaped \| pipe<\/td>/);
  assert.match(html, /<hr><h3 class="md-heading">Subheading<\/h3>$/);
});

test("formats inline content and escapes unknown tags and unsafe destinations", () => {
  const html = markdown([
    "Array<String>, _italic_, ***both***, ~~old~~, \\*literal\\*, and `<b>as code</b>`.",
    "<b>Bold</b>, <em>lean</em>, <a href='https://example.test/x'>Open</a> and https://example.test/log.",
    "<script>alert(1)</script> [unsafe](javascript:alert(1)) [credentials](https://name:pass@example.test/x)",
  ].join("\n"));
  assert.match(html, /Array&lt;String&gt;, <em>italic<\/em>, <strong><em>both<\/em><\/strong>, <del>old<\/del>, \*literal\*/);
  assert.match(html, /<code>&lt;b&gt;as code&lt;\/b&gt;<\/code>/);
  assert.match(html, /<strong>Bold<\/strong>, <em>lean<\/em>/);
  assert.match(html, /href="https:\/\/example\.test\/x" data-external>Open<\/a>/);
  assert.match(html, /href="https:\/\/example\.test\/log" data-external>https:\/\/example\.test\/log<\/a>\./);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script|href="javascript|href="https:\/\/name/);
  assert.match(html, />unsafe credentials<\/p>|unsafe credentials<\/p>/);
});

test("release note markup keeps inline formatting without activating links or images", () => {
  const html = inlineMarkdownWithoutLinks(
    'See **bold**, `code`, [the guide](https://example.test/guide) and ![an example](https://example.test/image).',
  );
  assert.equal(html, "See <strong>bold</strong>, <code>code</code>, the guide and an example.");
});

test("quote replies skip a prior quote and keep the original Mac draft", () => {
  assert.equal(quoteReply("> Earlier comment\r\n\r\nReply text\r\n\r\nAnother line", "  Existing draft  "),
    "Existing draft\n\n> Reply text\n>\n> Another line\n\n");
  assert.equal(quoteReply(" \n\t "), undefined);
  assert.equal(quoteReply("> A standalone quote"), "> > A standalone quote\n\n");
});

test("emits safe media placeholders and gives Mermaid a sandboxed source fallback", () => {
  const html = markdown([
    "![Diagram](https://example.test/image.png)",
    '<img src="https://example.test/second.png" alt="Second" onerror="x()">',
    "https://github.com/user-attachments/assets/0af9",
    "![Blocked](http://example.test/image.png)",
    '```mermaid\nflowchart TD\n A["quote <script>"] --> B\n```',
  ].join("\n"));
  assert.match(html, /href="https:\/\/example\.test\/image\.png"[^>]+>Diagram</);
  assert.match(html, /href="https:\/\/github\.com\/user-attachments\/assets\/0af9"[^>]+>Video</);
  assert.match(html, /data-media-url="https:\/\/example\.test\/image\.png" data-media-kind="image"/);
  assert.match(html, /data-media-url="https:\/\/github\.com\/user-attachments\/assets\/0af9" data-media-kind="video"/);
  assert.match(html, /<p class="md-media">Blocked<\/p>/);
  assert.doesNotMatch(html, /<img|<video|onerror=|http:\/\/example\.test/);
  assert.match(html, /sandbox="allow-scripts"[^>]+src="mermaid-frame\.html"/);
  assert.doesNotMatch(html, /allow-same-origin|<script>/);
  assert.match(html, /<pre><code>flowchart TD[\s\S]*quote &lt;script&gt;/);
});
