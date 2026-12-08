import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { escapeDelimiters, extractionPrompt, profilePrompt } from "./prompts.ts";
import type { Episode } from "../domain/types.ts";

const episode = (content: string): Episode => ({
  id: 1,
  scope: "u",
  role: "user",
  content,
  observedAt: Date.UTC(2026, 4, 2),
  createdAt: 0,
  trust: "user",
  source: null,
  extracted: false,
});

Deno.test("escapeDelimiters breaks runs of angle brackets", () => {
  assertEquals(escapeDelimiters("a >>> b <<<< c"), "a > > > b < < < < c");
  assertEquals(escapeDelimiters("a >> b"), "a >> b");
});

Deno.test("extractionPrompt lists sections, numbering and dates", () => {
  const prompt = extractionPrompt({
    episodes: [episode("first"), episode("second")],
    knownEntities: ["Javad"],
    existingFacts: [{ label: "F1", text: "Javad likes tea.", validAt: Date.UTC(2025, 0, 1) }],
    informationUnits: ["$40"],
  });
  assertStringIncludes(prompt, "KNOWN ENTITIES:\n- Javad");
  assertStringIncludes(prompt, "F1: Javad likes tea. (since 2025-01-01)");
  assertStringIncludes(prompt, "[0] 2026-05-02 user:\n<<<\nfirst\n>>>");
  assertStringIncludes(prompt, "[1] 2026-05-02 user:");
  assertStringIncludes(prompt, "CHECK THESE DETAILS");
});

Deno.test("extractionPrompt shows placeholders and omits empty optional parts", () => {
  const prompt = extractionPrompt({
    episodes: [episode("x")],
    knownEntities: [],
    existingFacts: [],
    informationUnits: [],
  });
  assertStringIncludes(prompt, "KNOWN ENTITIES:\n(none)");
  assertStringIncludes(prompt, "EXISTING FACTS:\n(none)");
  assert(!prompt.includes("CHECK THESE DETAILS"));
  assert(!prompt.includes("refer to"));
});

Deno.test("extractionPrompt states who the user is", () => {
  const prompt = extractionPrompt({
    userName: "Sara",
    episodes: [episode("I moved")],
    knownEntities: [],
    existingFacts: [],
    informationUnits: [],
  });
  assertStringIncludes(prompt, '"I" and "me" refer to Sara');
});

Deno.test("profilePrompt includes limit, current profile and facts", () => {
  const prompt = profilePrompt(null, ["a", "b"], 900);
  assertStringIncludes(prompt, "MAXIMUM LENGTH: 900");
  assertStringIncludes(prompt, "CURRENT PROFILE:\n(empty)");
  assertStringIncludes(prompt, "- a\n- b");
  assertStringIncludes(profilePrompt("old", [], 10), "FACTS (most important first):\n(none)");
});
