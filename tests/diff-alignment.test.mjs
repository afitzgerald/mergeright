import assert from "node:assert/strict";
import test from "node:test";
import {
  alignedFile, emphasizeCode, escape, highlight, highlightFile, inlineRanges,
  patchHighlighter, renderPatch, rowsPerChunk,
} from "../ui/vendor/hunkwork/index.js";

test("rendered patches escape code and preserve review hooks in both layouts", () => {
  const file = { path: "fixture.txt", patch: "@@ -2,0 +3 @@ <title>\n+<tag>" };
  for (const split of [false, true]) {
    const html = renderPatch(file, {
      split,
      rowClass: line => line?.right === 3 ? " comment-selected" : "",
      renderAccessory: line => line?.right === 3 ? "<button>Comment</button>" : "",
      renderAttachment: (...locations) => {
        const [[old], [next, side]] = locations;
        assert.equal(old?.right, split ? undefined : 3);
        assert.equal(next.right, 3);
        assert.equal(side, "RIGHT");
        return "<aside>Thread</aside>";
      },
    });
    assert.match(html, /&lt;title&gt;/);
    assert.match(html, /data-diff-line="1">&lt;tag&gt;<\/span><button>Comment<\/button>/);
    assert.match(html, /class="diff-row added comment-selected"/);
    assert.match(html, /<aside>Thread<\/aside>/);
  }
});

test("split rows align whole change blocks and preserve original source coordinates", () => {
  const file = { patch: [
    "@@ -4,5 +9,4 @@", " keep", "-let first = 10;", "-let second = 20;", "-drop me",
    "+let first = 11;", "+let second = 21;", " following",
  ].join("\n") };
  const { lines, pairs, emphasis } = alignedFile(file, false);
  assert.deepEqual(pairs.map(([old, next]) => [old?.left, next?.right]).slice(1), [
    [4, 9], [5, 10], [6, 11], [7, undefined], [8, 12],
  ]);
  assert.deepEqual(lines.map(line => line.type), ["range", "context", "removed", "removed", "removed", "added", "added", "context"]);
  assert.deepEqual([...emphasis.entries()], [[2, [[13,14]]], [5, [[13,14]]], [3, [[14,15]]], [6, [[14,15]]]]);
  assert.equal(pairs[1][0], pairs[1][1]);
  assert.equal(alignedFile(file, false).pairs, pairs);
  assert.deepEqual(alignedFile({}, false).lines, []);
});

test("split keeps newline markers with their change block and scopes pairs to a hunk", () => {
  const file = { patch: [
    "@@ -1,1 +3,1 @@", "-old line", "\\ No newline at end of file", "+new line",
    "@@ -10,2 +12,3 @@", "", "-remove", "+append a", "+append b", "",
  ].join("\n") };
  const { lines, pairs } = alignedFile(file, false);
  assert.equal(lines[2].noNewline, true);
  assert.equal(pairs[1][0].text, "old line");
  assert.equal(pairs[1][1].text, "new line");
  assert.equal(pairs[2][0].noNewline, true);
  assert.equal(pairs[2][0], pairs[2][1]);
  assert.deepEqual(pairs.slice(4).map(([old, next]) => [old?.left, next?.right]), [[10, 12], [11, 13], [undefined, 14]]);
});

test("inline emphasis isolates changes, including separate tokens and graphemes", () => {
  const highlighted = (old, next) => inlineRanges(old, next).map((spans, side) => spans.map(([from, to]) => [old, next][side].slice(from, to)));
  assert.deepEqual(highlighted("let a = 1", "let a = 2"), [["1"], ["2"]]);
  assert.deepEqual(highlighted("value(x)", "value(x, y)"), [[], [", y"]]);
  assert.deepEqual(highlighted("foo(a, b)", "bar(a, c)"), [["foo", "b"], ["bar", "c"]]);
  assert.deepEqual(highlighted("emit('👩‍💻')", "emit('👩‍🔬')"), [["👩‍💻"], ["👩‍🔬"]]);
  assert.deepEqual(highlighted("completely unrelated words", "separate content only"), [[], []]);
  assert.deepEqual(highlighted("", "        try {"), [[], []]);
});

test("emphasis preserves syntax decoration and escapes changed text in either color mode", () => {
  const plain = (text, render = escape) => render(text, 0);
  const colored = (text, render) => highlight(text, "example.js", render);
  const old = 'const result = "draft<";';
  const next = 'const result = "draft>";';
  const [, ranges] = inlineRanges(old, next);
  assert.match(emphasizeCode(next, ranges, colored), /class="syntax-string">&quot;draft<span class="diff-emphasis">&gt;<\/span>&quot;/);
  assert.equal(emphasizeCode(next, ranges, plain), 'const result = &quot;draft<span class="diff-emphasis">&gt;</span>&quot;;');
});

test("a diff hunk carries lexical state by revision across mounted chunks", () => {
  const continuation = Array(rowsPerChunk).fill(" unchanged");
  const file = {patch: [
    `@@ -1,${continuation.length + 5} +1,${continuation.length + 5} @@`,
    "-/* old note", "+let value = 1", ...continuation,
    "-/* nested", "-*/ still commented <old>", "-end */ let oldValue = 2",
    "+let nextValue = 3", "+let otherValue = 4", "+/* new note",
    " shared context <new>",
    "@@ -100,1 +100,1 @@", " let nextHunk = 5",
  ].join("\n")};
  const {lines} = alignedFile(file, false);
  const code = patchHighlighter(lines, "fixture.swift");
  const rendered = text => code(lines.find(line => line.text === text));
  assert.equal(rendered("unchanged"), "unchanged");
  assert.match(rendered("*/ still commented <old>"), /class="syntax-comment">\*\/ still commented &lt;old&gt;<\/span>$/);
  assert.match(rendered("end */ let oldValue = 2"), /class="syntax-comment">end \*\/<\/span> <span class="syntax-keyword">let/);
  assert.match(rendered("let nextValue = 3"), /^<span class="syntax-keyword">let/);
  assert.equal(rendered("shared context <new>"), '<span class="syntax-comment">shared context &lt;new&gt;</span>');
  assert.match(rendered("let nextHunk = 5"), /^<span class="syntax-keyword">let/);
  assert.equal(patchHighlighter(lines, "fixture.swift"), code);
});

test("multiline strings keep their language delimiters and resume scanning on the closing line", () => {
  for (const [path, open, inside, close] of [
    ["example.swift", 'let value = ##"""', '"""# still raw', '\\"""##'],
    ["example.py", "value = rf'''", "inside # still a string", "'''"],
    ["example.go", "var value = `", "// still a string", "`"],
    ["example.mjs", "let value = `", "\\` still a string", "`"],
    ["example.toml", "value = '''", "# still a string", "'''"],
  ]) {
    const code = highlightFile([open, inside, `${close} + 42`].join("\n"), path).split("\n");
    assert.equal(code[1], `<span class="syntax-string">${escape(inside)}</span>`, path);
    assert.equal(code[2], `<span class="syntax-string">${escape(close)}</span> + <span class="syntax-number">42</span>`, path);
  }
  assert.equal(highlightFile('<!-- begin\n<div>\n--> 42', "fixture.html"),
    '<span class="syntax-comment">&lt;!-- begin</span>\n<span class="syntax-comment">&lt;div&gt;</span>\n<span class="syntax-comment">--&gt;</span> <span class="syntax-number">42</span>');
  assert.equal(highlightFile('#!/usr/bin/env -S python3 -u\n"""doc\ncontinued"""', "bin/run"),
    '<span class="syntax-comment">#!/usr/bin/env -S python3 -u</span>\n<span class="syntax-string">&quot;&quot;&quot;doc</span>\n<span class="syntax-string">continued&quot;&quot;&quot;</span>');
});
