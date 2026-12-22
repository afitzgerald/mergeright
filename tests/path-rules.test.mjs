import assert from "node:assert/strict";
import test from "node:test";
import { pathRuleChip, ruleMatches, rulesForFile } from "../ui/path-rules.js";
import { cleanPathRule } from "../ui/settings-model.js";

// The engine's output for `*.sql` and `!*_rollback.sql`.
const rule = { name: "SQL", color: "d73a4a", include: ["^(?:.*/)?[^/]*\\.sql$"], exclude: ["^(?:.*/)?[^/]*_rollback\\.sql$"] };

test("a file matches on either path, and an exclusion wins", () => {
  const hit = file => rulesForFile([rule], file).length === 1;
  assert.equal(hit({ path: "db/A.SQL" }), true);
  assert.equal(hit({ path: "db/a_rollback.sql" }), false);
  assert.equal(hit({ path: "a.txt", previousPath: "a.sql" }), true);
  assert.equal(hit({ path: "a.txt", previousPath: null }), false);
});

test("a rule button walks the matching files and the live row's rules win", () => {
  const files = ["a.sql", "b.txt", "c.sql"].map(path => ({ path }));
  const state = { summary: { pathRules: [rule] }, data: { files, ranked: { pathRules: [] } } };
  const next = path => ruleMatches({ ...state, path })[0].next;
  assert.deepEqual([next(undefined), next("a.sql"), next("c.sql")], ["a.sql", "c.sql", "a.sql"]);
  assert.equal(ruleMatches(state)[0].count, 2);
  assert.deepEqual(ruleMatches({ summary: { pathRules: [rule] }, data: { files: [files[1]] } }), []);
  assert.deepEqual(ruleMatches({ summary: {}, data: undefined }), []);
});

test("a chip escapes the rule's name and ignores a malformed color", () => {
  const chip = pathRuleChip({ name: "<b>", color: "red;x" }, 1);
  assert.match(chip, /&lt;b&gt;/);
  assert.doesNotMatch(chip, /<b>|red;x/);
});

test("the rule form explains what it cannot save", () => {
  const draft = { name: ' Release  "SQL" ', color: "#D73A4A", patterns: " *.sql \n\n!old/**", repo: "https://github.com/Acme/App" };
  assert.deepEqual(cleanPathRule(draft, []).rule,
    { name: "Release SQL", color: "d73a4a", patterns: ["*.sql", "!old/**"], repo: "acme/app" });
  assert.match(cleanPathRule({ ...draft, name: '""' }, []).error, /Name/);
  assert.match(cleanPathRule(draft, [{ name: "release sql" }]).error, /Another/);
  assert.match(cleanPathRule({ ...draft, patterns: "!a" }, []).error, /pattern/);
  assert.match(cleanPathRule({ ...draft, repo: "acme" }, []).error, /owner/);
});
