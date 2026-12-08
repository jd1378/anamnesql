# Changelog

## 0.1.8

Same fixes as 0.1.7, which was tagged but never published (its formatting check failed).

## 0.1.7

- An extraction whose scope was purged (or whose episodes were deleted) while the model was answering writes nothing
  back.
- Row ids of episodes, entities, facts and the recall log are never reused (schema v2 rebuilds these tables with
  AUTOINCREMENT; existing data is kept), so stale ids cannot reach rows created since.
- `purgeScope` also clears the model reply cache, which can hold the scope's text.

## 0.1.6

- Optional `Embedder.embedQuery()` for models that format queries differently from documents.

## 0.1.5

- `extractionHints` option appends app-specific rules to the extraction instructions.

## 0.1.4

- `purgeScope(scope)` permanently deletes everything stored for a scope (for "erase my data").

## 0.1.3

- `forget(factId, scope)` refuses facts from another scope; pass the scope whenever the id comes from user input.

## 0.1.2

- Documented every exported symbol; doc lint now runs in CI.
- CI runs the library on Node 22 and 24 (node:sqlite with FTS5 needs Node 22.16 or newer).
- Tagged releases publish from GitHub Actions with provenance.

## 0.1.1

- Split oversized episodes on insert so no extraction prompt can outgrow the model's context.
- Count model or server errors as extraction attempts, so a batch that always fails is eventually skipped.
- More conservative default token estimate (3 characters per token) for non-English text and code.

## 0.1.0

- First release: episodes, entities and bitemporal facts in SQLite; batched LLM extraction with quote grounding,
  duplicate and contradiction handling; hybrid recall (FTS5, graph expansion, optional embeddings) with RRF, recency,
  importance, MMR and token budgeting; notes, profile, trust levels, LLM reply cache and recall log.
