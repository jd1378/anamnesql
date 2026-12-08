import { assertEquals } from "@std/assert";
import { toFtsQuery } from "./fts_query.ts";

Deno.test("toFtsQuery quotes and ORs meaningful terms", () => {
  assertEquals(toFtsQuery("Where does Javad work?"), '"javad" OR "work"');
});

Deno.test("toFtsQuery neutralizes FTS5 operators and column filters", () => {
  assertEquals(toFtsQuery('text:secret NEAR("a" "b") NOT x*'), '"text" OR "secret" OR "near"');
  assertEquals(toFtsQuery('say "hi" Bob'), '"say" OR "hi" OR "bob"');
  assertEquals(toFtsQuery("AND OR NOT"), null);
});

Deno.test("toFtsQuery drops duplicates and stopwords", () => {
  assertEquals(toFtsQuery("the deno and the Deno"), '"deno"');
});

Deno.test("toFtsQuery returns null for empty or punctuation-only input", () => {
  assertEquals(toFtsQuery(""), null);
  assertEquals(toFtsQuery("?!.,;"), null);
});

Deno.test("toFtsQuery keeps digits and single CJK characters", () => {
  assertEquals(toFtsQuery("room 7"), '"room" OR "7"');
  assertEquals(toFtsQuery("猫"), '"猫"');
});

Deno.test("toFtsQuery keeps non-Latin words", () => {
  assertEquals(toFtsQuery("خانه من"), '"خانه" OR "من"');
});

Deno.test("toFtsQuery caps the number of terms", () => {
  const words = Array.from({ length: 40 }, (_, i) => `word${i}`).join(" ");
  assertEquals(toFtsQuery(words)!.split(" OR ").length, 24);
});
