import { assert, assertEquals, assertThrows } from "@std/assert";
import { splitText } from "./chunking.ts";

const chars = (t: string) => t.length;

Deno.test("splitText returns short text unchanged", () => {
  assertEquals(splitText("short", 10, chars), ["short"]);
});

Deno.test("splitText prefers paragraph boundaries", () => {
  const text = "aaaa aaaa\n\nbbbb bbbb\n\ncccc cccc";
  assertEquals(splitText(text, 12, chars), ["aaaa aaaa", "bbbb bbbb", "cccc cccc"]);
});

Deno.test("splitText packs small parts together", () => {
  assertEquals(splitText("a\nb\nc\nd", 3, chars), ["a\nb", "c\nd"]);
});

Deno.test("splitText falls back to sentences and words", () => {
  const out = splitText("One two three. Four five six. Seven eight nine.", 16, chars);
  assert(out.every((c) => c.length <= 16));
  assertEquals(out.join(" ").replace(/\n/g, " ").split(/\s+/).length, 9);
});

Deno.test("splitText cuts unbroken text by characters", () => {
  const out = splitText("x".repeat(25), 10, chars);
  assert(out.every((c) => c.length <= 10));
  assertEquals(out.join(""), "x".repeat(25));
});

Deno.test("splitText never loses content", () => {
  const text = Array.from({ length: 200 }, (_, i) => `word${i}`).join(" ");
  const out = splitText(text, 50, chars);
  assert(out.every((c) => c.length <= 50));
  assertEquals(out.join(" ").split(/\s+/).length, 200);
});

Deno.test("splitText rejects a non-positive limit", () => {
  assertThrows(() => splitText("abc", 0, chars), RangeError);
});
