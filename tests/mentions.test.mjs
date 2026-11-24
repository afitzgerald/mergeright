import assert from "node:assert/strict";
import test from "node:test";
import {matchingPeople, partialMention} from "../ui/mentions.js";

test("mention suggestions match a trailing handle and skip email addresses", () => {
  assert.deepEqual(partialMention("Please check (@ad"), {at: 14, query: "ad"});
  assert.deepEqual(partialMention("cc @"), {at: 3, query: ""});
  assert.equal(partialMention("mail ada@example"), undefined);
  assert.equal(partialMention("thanks @ada."), undefined);
  assert.deepEqual(partialMention("cc @ada.l", true), {at: 3, query: "ada.l"});
});

test("mention ranking prioritizes login prefixes and excludes viewers and duplicates", () => {
  const people = ["regular", "ADA", {login: "alovelace"}, {login: "alovelace", name: "Ada Lovelace"},
    {login: "adam", name: "Adam"}, "adia", "me"];
  assert.deepEqual(matchingPeople("ada", people, ["aDA"]).map(person => person.handle), ["adam", "alovelace"]);
  assert.equal(matchingPeople("", people, ["ME"]).some(person => person.handle === "me"), false);
  assert.equal(matchingPeople("", Array.from({length: 12}, (_, index) => `name${index}`)).length, 6);
});
