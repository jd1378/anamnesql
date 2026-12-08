/**
 * Long-term memory for LLM agents, stored as a temporal knowledge graph in SQLite.
 *
 * ```ts
 * import { formatRecall, Memory } from "@jd1378/anamnesql";
 *
 * const memory = new Memory({ database: ":memory:" });
 * memory.remember("user-1", { text: "Prefers answers in Persian" });
 * const result = await memory.recall("user-1", "which language should I answer in?");
 * console.log(formatRecall(result));
 * ```
 *
 * @module
 */
export {
  DEFAULT_SINGLE_VALUED_PREDICATES,
  type ExtractOptions,
  type ExtractReport,
  formatRecall,
  Memory,
  type MemoryOptions,
  type NewEpisodeInput,
  type RecallOptions,
  type RememberInput,
  renderEpisode,
  renderFact,
} from "./src/app/memory.ts";
export type { Clock, Embedder, Llm, LlmRequest, TokenCounter } from "./src/domain/ports.ts";
export { approximateTokens } from "./src/domain/ports.ts";
export type { Entity, Episode, Fact, FactKind, RecallResult, ScoredFact, Trust } from "./src/domain/types.ts";
export { toFtsQuery } from "./src/domain/fts_query.ts";
export { SCHEMA_VERSION } from "./src/data/schema.ts";
