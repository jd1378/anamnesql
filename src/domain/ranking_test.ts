import { assert, assertAlmostEquals, assertEquals, assertThrows } from "@std/assert";
import { cosine, importanceFactor, recencyFactor, reciprocalRankFusion, selectDiverse, tokenSet } from "./ranking.ts";

Deno.test("RRF rewards items ranked well by several channels", () => {
  const fused = reciprocalRankFusion([{ ids: [1, 2, 3] }, { ids: [2, 3, 1] }, { ids: [2] }]);
  const order = [...fused.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
  assertEquals(order[0], 2);
});

Deno.test("RRF applies channel weights", () => {
  const fused = reciprocalRankFusion([{ ids: [1], weight: 2 }, { ids: [2] }]);
  assertAlmostEquals(fused.get(1)!, 2 / 61);
  assertAlmostEquals(fused.get(2)!, 1 / 61);
});

Deno.test("RRF of no channels is empty", () => {
  assertEquals(reciprocalRankFusion([]).size, 0);
});

Deno.test("recencyFactor is 1 for new items and approaches the floor", () => {
  assertEquals(recencyFactor(0, 90), 1);
  assertAlmostEquals(recencyFactor(90 * 86_400_000, 90), 0.75);
  assert(recencyFactor(10_000 * 86_400_000, 90) < 0.5001);
  assertEquals(recencyFactor(1000, 0), 1);
});

Deno.test("importanceFactor clamps and maps 1..5", () => {
  assertAlmostEquals(importanceFactor(1), 0.8);
  assertAlmostEquals(importanceFactor(5), 1.2);
  assertAlmostEquals(importanceFactor(99), 1.2);
  assertAlmostEquals(importanceFactor(-3), 0.8);
});

Deno.test("tokenSet lowercases and drops one-letter tokens", () => {
  assertEquals([...tokenSet("A big, BIG dog")].sort(), ["big", "dog"]);
});

Deno.test("selectDiverse prefers a distinct item over a paraphrase", () => {
  const picked = selectDiverse([
    { id: 1, score: 1.0, text: "Javad prefers Deno for TypeScript", tokens: 5 },
    { id: 2, score: 0.95, text: "Javad prefers Deno for TypeScript projects", tokens: 6 },
    { id: 3, score: 0.8, text: "Javad owns an RTX 3090", tokens: 5 },
  ], { limit: 2, tokenBudget: 100 });
  assertEquals(picked.map((c) => c.id), [1, 3]);
});

Deno.test("selectDiverse respects the token budget and limit", () => {
  const items = [1, 2, 3, 4].map((id) => ({ id, score: 1 / id, text: `fact number ${id} unique${id}`, tokens: 10 }));
  assertEquals(selectDiverse(items, { limit: 10, tokenBudget: 25 }).length, 2);
  assertEquals(selectDiverse(items, { limit: 1, tokenBudget: 100 }).length, 1);
  assertEquals(selectDiverse([], { limit: 5, tokenBudget: 100 }), []);
});

Deno.test("selectDiverse skips an oversized item but keeps smaller ones", () => {
  const picked = selectDiverse([
    { id: 1, score: 1, text: "huge", tokens: 500 },
    { id: 2, score: 0.5, text: "small", tokens: 5 },
  ], { limit: 5, tokenBudget: 50 });
  assertEquals(picked.map((c) => c.id), [2]);
});

Deno.test("cosine handles identical, orthogonal, zero and mismatched vectors", () => {
  const a = new Float32Array([1, 0]);
  assertAlmostEquals(cosine(a, new Float32Array([2, 0])), 1);
  assertEquals(cosine(a, new Float32Array([0, 1])), 0);
  assertEquals(cosine(a, new Float32Array([0, 0])), 0);
  assertThrows(() => cosine(a, new Float32Array([1, 2, 3])), RangeError);
});
