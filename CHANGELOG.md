# Changelog

## 0.1.1

- Split oversized episodes on insert so no extraction prompt can outgrow the model's context.
- Count model or server errors as extraction attempts, so a batch that always fails is eventually skipped.
- More conservative default token estimate (3 characters per token) for non-English text and code.

## 0.1.0

- First release: episodes, entities and bitemporal facts in SQLite; batched LLM extraction with quote grounding,
  duplicate and contradiction handling; hybrid recall (FTS5, graph expansion, optional embeddings) with RRF, recency,
  importance, MMR and token budgeting; notes, profile, trust levels, LLM reply cache and recall log.
