import { assert, assertEquals } from "@std/assert";
import {
  charEntropy,
  isFuzzyMatchable,
  jaccard,
  normalizeName,
  normalizePredicate,
  resolveName,
  trigrams,
} from "./names.ts";

Deno.test("normalizeName folds case, accents, punctuation and whitespace", () => {
  assertEquals(normalizeName("  Dr. José-Luis  "), "dr jose luis");
  assertEquals(normalizeName("ÉCOLE"), "ecole");
  assertEquals(normalizeName("Calvin's Guitar"), "calvins guitar");
  assertEquals(normalizeName("ＡＢＣ"), "abc");
});

Deno.test("normalizeName keeps non-Latin scripts", () => {
  assertEquals(normalizeName("تهران"), "تهران");
  assertEquals(normalizeName("東京 タワー"), "東京 タワー");
});

Deno.test("normalizeName of punctuation only is empty", () => {
  assertEquals(normalizeName("--!!--"), "");
});

Deno.test("normalizePredicate produces snake_case and caps length", () => {
  assertEquals(normalizePredicate("Works At"), "works_at");
  assertEquals(normalizePredicate("works_at"), "works_at");
  assertEquals(normalizePredicate("is a big fan of the band"), "is_a_big_fan_of");
});

Deno.test("charEntropy is zero for empty and repeated text", () => {
  assertEquals(charEntropy(""), 0);
  assertEquals(charEntropy("aaaa"), 0);
  assertEquals(charEntropy("ab"), 1);
});

Deno.test("isFuzzyMatchable rejects short or low-signal names", () => {
  assert(!isFuzzyMatchable("al"));
  assert(!isFuzzyMatchable("aaaaaa"));
  assert(isFuzzyMatchable("javad manjidi"));
  assert(isFuzzyMatchable("kubernetes"));
});

Deno.test("jaccard handles empty and identical sets", () => {
  assertEquals(jaccard(new Set(), new Set()), 1);
  assertEquals(jaccard(new Set([1, 2]), new Set([1, 2])), 1);
  assertEquals(jaccard(new Set([1]), new Set([2])), 0);
});

Deno.test("trigrams include padded word boundaries", () => {
  const grams = trigrams("ab");
  assert(grams.has("  a"));
  assert(grams.has(" ab"));
  assert(grams.has("ab "));
});

const people = [
  { id: 1, forms: ["javad manjidi", "jd"] },
  { id: 2, forms: ["ali"] },
  { id: 3, forms: ["kubernetes"] },
];

Deno.test("resolveName matches exact canonical names and aliases", () => {
  assertEquals(resolveName("Javad Manjidi", people), 1);
  assertEquals(resolveName("JD", people), 1);
  assertEquals(resolveName("Ali", people), 2);
});

Deno.test("resolveName matches small typos in long names", () => {
  assertEquals(resolveName("Javad Manjidy", people), 1);
  assertEquals(resolveName("Kubernettes", people), 3);
});

Deno.test("resolveName does not fuzzy-merge short names", () => {
  assertEquals(resolveName("Alia", people), null);
  assertEquals(resolveName("Al", people), null);
});

Deno.test("resolveName returns null for unrelated or empty names", () => {
  assertEquals(resolveName("Tehran", people), null);
  assertEquals(resolveName("???", people), null);
});
