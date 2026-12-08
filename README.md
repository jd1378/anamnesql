# anamnesql

Long-term memory for LLM agents, stored as a temporal knowledge graph in a single SQLite file.

- **Zero runtime dependencies.** Uses Deno's built-in `node:sqlite` (FTS5 included).
- **Raw episodes are the source of truth.** Messages are stored verbatim; entities and facts are derived from them and
  every fact points back to the episodes (and the exact quote) it came from.
- **Bitemporal facts.** Each fact has when it was true (`validAt`/`invalidAt`) and when memory believed it
  (`createdAt`/`expiredAt`). "I moved to Toronto" retires "lives in Tehran" without deleting it, so history and
  point-in-time questions still work.
- **Few model calls.** One batched extraction call per ~6K tokens of conversation handles entities, facts, duplicates
  and contradictions together. Recall makes no model calls.
- **Built for mid-size local models.** Short JSON keys, item-by-item validation, one retry, a checked-in-code quote for
  every fact (ungrounded facts are dropped), and a list of numbers, dates and negations the model must consider.
- **Hybrid recall.** Full-text search over facts and episodes, entity anchors with graph expansion (recursive CTE), and
  optional embeddings, fused with reciprocal rank fusion, then weighted by recency and importance, diversified with MMR
  and packed into a token budget.
- **Trust-aware.** Every episode carries a trust level (`user`, `agent`, `tool`, `untrusted`). Facts inherit the weakest
  source; untrusted facts are never recalled by default and can never retire facts from more trusted sources, which
  limits memory poisoning through web content.

## Runtimes

Deno 2, and Node.js 22.16+ or 24+ (their `node:sqlite` includes FTS5). Bun is untested.

## Usage

```ts ignore
import { formatRecall, Memory } from "jsr:@jd1378/anamnesql";

const memory = new Memory({
  database: "./memory.db",
  // Any chat model works; this is the only thing the library needs from it.
  llm: {
    async complete({ system, prompt, maxTokens }) {
      const res = await fetch("http://127.0.0.1:8080/v1/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: [{ role: "system", content: system }, { role: "user", content: prompt }],
          max_tokens: maxTokens,
          temperature: 0.2,
          response_format: { type: "json_object" },
        }),
      });
      return (await res.json()).choices[0].message.content;
    },
  },
});

// Store every message as it happens (cheap, synchronous).
memory.addEpisode("user-1", { role: "user", content: "I moved to Toronto last week!" });

// Later, in the background: turn pending messages into facts.
await memory.extract("user-1", { userName: "Javad" });

// Before answering: pull relevant memories into the prompt.
const result = await memory.recall("user-1", "where do I live?", { tokenBudget: 1200 });
const memoryBlock = formatRecall(result);

// Explicit notes skip the model entirely.
memory.remember("user-1", { text: "Wifi password is on the fridge", pinned: true });
```

### Other operations

| Method                                   | Purpose                                                              |
| ---------------------------------------- | -------------------------------------------------------------------- |
| `facts(scope, options)`                  | List current facts or notes, with paging; `includeHistory` for all   |
| `history(scope, entityName)`             | Everything ever believed about an entity, including superseded facts |
| `forget(factId)` / `pin(factId)`         | Retract a fact (kept in history) / exempt it from recency decay      |
| `deleteEpisode(id)`                      | Hard-delete a message and every fact that came only from it          |
| `refreshProfile(scope)` / `getProfile()` | A short always-on profile rewritten from the most important facts    |
| `embedPending(scope)`                    | Embed facts that have no vector for the configured embedder yet      |
| `recall(scope, q, { asOf })`             | Answer as of a past moment                                           |

### Embeddings (optional, recommended)

Without an embedder, recall is lexical plus graph-based: "javascript runtime preference" will not find "uses Deno for
all scripts". Pass any `Embedder` (for example a small embedding model served by llama.cpp) to add a semantic channel.
Vectors are stored per model id, so changing models never mixes vector spaces.

### Single-valued predicates

Models sometimes report a new state without marking the old one as replaced. For predicates that can only have one
current value (`lives_in`, `works_at`, ...), a new value retires the old one automatically. Configure the list with
`singleValuedPredicates` (default `DEFAULT_SINGLE_VALUED_PREDICATES`), or pass `[]` to turn it off.

## Design notes

Ideas taken from existing systems, and what was left out:

- Graphiti/Zep: bitemporal edges and the deterministic expiry rule; the LLM only says two facts conflict, dates decide
  which one ends. Contradiction checks are batched into the extraction call instead of one call per edge.
- mem0: keep transitions and context in fact text ("switched from X to Y because ..."), resolve relative dates against
  the message's own date.
- Concyclics/GraphMem: exact quotes checked in code, information-unit hints, structural gates instead of trusting model
  confidence.
- sonic182/graphmem: FTS5 query sanitizing, embeddings keyed by model, recursive-CTE traversal with cycle safety.
- OpenClaw, Letta: a short curated profile, provenance and trust per item, recency decay that never applies to pinned
  memories.
- Left out on purpose: large ontologies, per-edge LLM calls, LLM-driven memory editing tools, access-count decay.

## Development

```sh
deno task check
```

## License

MIT
