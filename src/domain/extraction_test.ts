import { assert, assertEquals, assertThrows } from "@std/assert";
import {
  ExtractionFormatError,
  extractJsonObject,
  findInformationUnits,
  isGrounded,
  normalizeForQuote,
  parseExtraction,
} from "./extraction.ts";

const goodFact = {
  s: "Javad",
  p: "prefers",
  o: "Deno",
  text: "Javad prefers Deno over Node.",
  q: "I prefer Deno",
  ep: [0],
};

Deno.test("extractJsonObject reads fenced and chatty replies", () => {
  assertEquals(extractJsonObject('Sure!\n```json\n{"a":1}\n```\nDone'), { a: 1 });
  assertEquals(extractJsonObject('Here: {"a":{"b":2}} ok'), { a: { b: 2 } });
});

Deno.test("extractJsonObject throws a format error on garbage", () => {
  assertThrows(() => extractJsonObject("no json here"), ExtractionFormatError);
  assertThrows(() => extractJsonObject("{not: json}"), ExtractionFormatError);
});

Deno.test("parseExtraction parses entities and facts with defaults", () => {
  const out = parseExtraction(
    JSON.stringify({ entities: [{ name: "Deno", type: "Thing" }], facts: [goodFact] }),
    1,
  );
  assertEquals(out.entities, [{ name: "Deno", type: "thing", aliases: [] }]);
  assertEquals(out.facts.length, 1);
  const f = out.facts[0];
  assertEquals(f.importance, 3);
  assertEquals(f.positive, true);
  assertEquals(f.validAt, null);
  assertEquals(f.duplicateOf, null);
  assertEquals(f.replaces, []);
});

Deno.test("parseExtraction reads dates, negation, importance and links", () => {
  const out = parseExtraction(
    JSON.stringify({
      facts: [{ ...goodFact, neg: true, from: "2026-03", until: "bogus", imp: 9, dup: "F2", replaces: ["F1", "x", 3] }],
    }),
    1,
  );
  const f = out.facts[0];
  assertEquals(f.positive, false);
  assertEquals(f.validAt, Date.UTC(2026, 2, 1));
  assertEquals(f.invalidAt, null);
  assertEquals(f.importance, 5);
  assertEquals(f.duplicateOf, "F2");
  assertEquals(f.replaces, ["F1"]);
});

Deno.test("parseExtraction drops malformed facts but keeps the rest", () => {
  const out = parseExtraction(
    JSON.stringify({ facts: [goodFact, { s: "x" }, null, "junk"] }),
    1,
  );
  assertEquals(out.facts.length, 1);
  assertEquals(out.rejected.length, 3);
});

Deno.test("parseExtraction filters out-of-range and duplicate episode indices", () => {
  const out = parseExtraction(JSON.stringify({ facts: [{ ...goodFact, ep: [0, 0, 5, -1, 1.5, "0"] }] }), 2);
  assertEquals(out.facts[0].episodes, [0]);
});

Deno.test("parseExtraction rejects invalid link labels", () => {
  const out = parseExtraction(JSON.stringify({ facts: [{ ...goodFact, dup: "fact 2" }] }), 1);
  assertEquals(out.facts[0].duplicateOf, null);
});

Deno.test("parseExtraction requires object root with array fields", () => {
  assertThrows(() => parseExtraction("[1,2]", 1), ExtractionFormatError);
  assertThrows(() => parseExtraction('{"facts": "nope"}', 1), ExtractionFormatError);
});

Deno.test("parseExtraction treats missing arrays as empty", () => {
  const out = parseExtraction("{}", 1);
  assertEquals(out.entities, []);
  assertEquals(out.facts, []);
});

Deno.test("parseExtraction truncates oversized strings", () => {
  const out = parseExtraction(JSON.stringify({ facts: [{ ...goodFact, text: "x".repeat(5000) }] }), 1);
  assertEquals(out.facts[0].text.length, 600);
});

Deno.test("normalizeForQuote unifies quotes, case and whitespace", () => {
  assertEquals(normalizeForQuote("  I’m   “Fine”\n"), `i'm "fine"`);
});

Deno.test("isGrounded accepts exact quotes despite formatting differences", () => {
  assert(isGrounded("I prefer  Deno", ["Honestly, i prefer deno these days."]));
  assert(isGrounded("I’m moving", ["I'm moving to Toronto"]));
});

Deno.test("isGrounded rejects invented or too-short quotes", () => {
  assert(!isGrounded("I love Node", ["I prefer Deno"]));
  assert(!isGrounded("I", ["I prefer Deno"]));
  assert(!isGrounded("anything", []));
});

Deno.test("findInformationUnits finds numbers, dates, money and negations", () => {
  const units = findInformationUnits(
    "On 2026-03-14 I paid $40 for 2 years of hosting. I no longer use Node. Meeting on March 5th, 2027.",
  );
  assert(units.includes("2026-03-14"));
  assert(units.includes("$40"));
  assert(units.includes("2 years"));
  assert(units.some((u) => u.toLowerCase().startsWith("no longer use node")));
  assert(units.some((u) => u.startsWith("March 5th")));
});

Deno.test("findInformationUnits deduplicates and caps", () => {
  assertEquals(findInformationUnits("5 days 5 days 5 days"), ["5 days"]);
  const many = Array.from({ length: 50 }, (_, i) => `${i} days`).join(", ");
  assertEquals(findInformationUnits(many, 7).length, 7);
});

Deno.test("parseExtraction drops an end date that is not after the start", () => {
  const out = parseExtraction(JSON.stringify({ facts: [{ ...goodFact, from: "2026-03-01", until: "2026-03-01" }] }), 1);
  assertEquals(out.facts[0].validAt, Date.UTC(2026, 2, 1));
  assertEquals(out.facts[0].invalidAt, null);
});
