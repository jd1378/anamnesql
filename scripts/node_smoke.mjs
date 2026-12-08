// Runs the bundled library on Node to back the "Node compatible" claim. Usage: node scripts/node_smoke.mjs <bundle>
import assert from "node:assert/strict";
const { Memory, formatRecall } = await import(new URL(process.argv[2], `file://${process.cwd()}/`).href);
const llm = {
  complete: () =>
    Promise.resolve(JSON.stringify({
      entities: [],
      facts: [{ s: "Ana", p: "lives in", o: "Lima", text: "Ana lives in Lima.", q: "I live in Lima", ep: [0] }],
    })),
};
const memory = new Memory({ database: ":memory:", llm });
memory.addEpisode("u", { role: "user", content: "I live in Lima." });
const report = await memory.extract("u", { userName: "Ana" });
assert.equal(report.added, 1);
memory.remember("u", { text: "Prefers tea" });
const result = await memory.recall("u", "where does Ana live");
assert.match(formatRecall(result), /Ana lives in Lima/);
console.log("node smoke test passed");
