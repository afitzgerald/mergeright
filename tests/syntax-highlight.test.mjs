import assert from "node:assert/strict";
import test from "node:test";
import { escape, highlight } from "../ui/vendor/hunkwork/index.js";

// Expected named spans for each fixture.
const fixtures = [
  [
    "session_refresh.rb",
    "    @inflight = Mutex.new # unresolved",
    [["attribute","@inflight"],["type","Mutex"],["keyword","new"],["comment","# unresolved"]],
  ],
  [
    "session_refresh.rb",
    "def initialize(store); return @store.current unless expired?; end",
    [["keyword","def"],["function","initialize"],["keyword","return"],["attribute","@store.current"],["keyword","unless"],["keyword","end"]],
  ],
  [
    "spec.rb",
    "defined?(@memo) || Session.new($fallback)",
    [["keyword","defined?"],["attribute","@memo"],["type","Session"],["keyword","new"],["attribute","$fallback"]],
  ],
  [
    "main.swift",
    "@MainActor func load(path: String) -> Result { try open(path, 0xFF_00 + 2.4e-6) }",
    [["attribute","@MainActor"],["keyword","func"],["function","load"],["type","String"],["type","Result"],["keyword","try"],["keyword","open"],["number","0xFF_00"],["number","2.4e-6"]],
  ],
  [
    "main.swift",
    "let N = ½ + ① + .25e+2",
    [["keyword","let"],["number","½"],["number","①"],["number",".25e+2"]],
  ],
  [
    "shape.c",
    "class Box { public: size_t pop(int count); }",
    [["type","Box"],["type","size_t"],["function","pop"],["keyword","int"]],
  ],
  [
    "shape.cpp",
    "class Box { public: size_t pop(int count); }",
    [["keyword","class"],["type","Box"],["keyword","public"],["type","size_t"],["function","pop"],["keyword","int"]],
  ],
  [
    "bridge.m",
    "@property(nonatomic) NSString *title",
    [["attribute","@property"],["keyword","nonatomic"],["type","NSString"]],
  ],
  [
    "service.js",
    "interface Context; const load = async () => JSON.parse('source');",
    [["type","Context"],["keyword","const"],["keyword","async"],["type","JSON"],["function","parse"],["string","'source'"]],
  ],
  [
    "service.ts",
    "interface Context; const load = async () => JSON.parse('source');",
    [["keyword","interface"],["type","Context"],["keyword","const"],["keyword","async"],["type","JSON"],["function","parse"],["string","'source'"]],
  ],
  [
    "module.py",
    "@cache def read(key: str = r'\\path') -> Optional: return parse (key)",
    [["attribute","@cache"],["keyword","def"],["function","read"],["type","str"],["string","r'\\path'"],["type","Optional"],["keyword","return"],["function","parse"]],
  ],
  [
    "module.go",
    "func newCount() int { var b = true; return max(1_000) }",
    [["keyword","func"],["function","newCount"],["type","int"],["keyword","var"],["keyword","true"],["keyword","return"],["function","max"],["number","1_000"]],
  ],
  [
    "module.rs",
    "#[cfg_attr(feature = \"fixture\", allow(example[nested]))]",
    [["attribute","#[cfg_attr(feature = \"fixture\", allow(example[nested]))]"]],
  ],
  [
    "module.rs",
    "fn open(path: &str) -> Result { File::open(path)? }",
    [["keyword","fn"],["function","open"],["type","str"],["type","Result"],["type","File"],["function","open"]],
  ],
  [
    "module.java",
    "@Override public String read() { return parse(\"input\"); }",
    [["attribute","@Override"],["keyword","public"],["type","String"],["function","read"],["keyword","return"],["function","parse"],["string","\"input\""]],
  ],
  [
    "module.kt",
    "@JvmStatic fun read(): String = parse(\"input\")",
    [["attribute","@JvmStatic"],["keyword","fun"],["function","read"],["type","String"],["function","parse"],["string","\"input\""]],
  ],
  [
    "module.php",
    "$profile = new Exception($message);",
    [["attribute","$profile"],["keyword","new"],["function","Exception"],["attribute","$message"]],
  ],
  [
    "module.cs",
    "[assembly: Attribute(values[2])] string Interface(string arg);",
    [["attribute","[assembly: Attribute(values[2])]"],["type","string"],["function","Interface"],["type","string"]],
  ],
  [
    "module.sh",
    "if test -n \"$group\"; then echo $name; fi",
    [["keyword","if"],["keyword","test"],["string","\"$group\""],["keyword","then"],["keyword","echo"],["attribute","$name"],["keyword","fi"]],
  ],
  [
    "query.sql",
    "SELECT COALESCE(name, 'n/a') FROM items WHERE kind IS NOT NULL",
    [["keyword","SELECT"],["function","COALESCE"],["string","'n/a'"],["keyword","FROM"],["keyword","WHERE"],["keyword","IS"],["keyword","NOT"],["keyword","NULL"]],
  ],
  [
    "template.html",
    "<div data-name=\"sample\"><a href=\"https://example.test\">Caps</a></div>",
    [["keyword","div"],["string","\"sample\""],["keyword","a"],["string","\"https://example.test\""],["type","Caps"],["keyword","a"],["keyword","div"]],
  ],
  [
    "theme.scss",
    "@media (min-width: 600px) { call(); }",
    [["attribute","@media"],["number","600px"],["function","call"]],
  ],
  [
    "config.json",
    "{\"enabled\": true, \"limit\": 0b101, \"empty\": null}",
    [["string","\"enabled\""],["keyword","true"],["string","\"limit\""],["number","0b101"],["string","\"empty\""],["keyword","null"]],
  ],
  [
    "config.yml",
    "test-name: on # temporary",
    [["keyword","on"],["comment","# temporary"]],
  ],
  [
    "config.toml",
    "test-name = true # temporary",
    [["keyword","true"],["comment","# temporary"]],
  ],
  [
    "guide.md",
    "readme fn Sample(foo) and `inline`",
    [["function","Sample"],["string","`inline`"]],
  ],
  [
    "Dockerfile.ci",
    "RUN count($N) # once",
    [["keyword","RUN"],["function","count"],["attribute","$N"],["comment","# once"]],
  ],
  [
    "example.unknown",
    "let Sample = call(42)",
    [],
  ],
];

test("highlighted spans match the keyword vocabulary and lexical categories", () => {
  for (const [path, source, expected] of fixtures) {
    const html = highlight(source, path);
    const token = /<span class="syntax-(\w+)">(.*?)<\/span>/g;
    const spans = [...html.matchAll(token)].map(match => [match[1], match[2]]);
    assert.deepEqual(spans, expected.map(([kind, text]) => [kind, escape(text)]), path);
    assert.equal(html.replace(token, "$2"), escape(source), path);
  }
});
