/** Reciprocal-rank-fusion constant. 60 is the standard choice; it keeps one channel from dominating. */
export const RRF_K = 60;

/**
 * Fuses ranked id lists from several retrieval channels. Uses ranks only, so channels with
 * incomparable scores (BM25, cosine, graph distance) combine without calibration.
 */
export function reciprocalRankFusion(
  channels: ReadonlyArray<{ ids: readonly number[]; weight?: number }>,
  k = RRF_K,
): Map<number, number> {
  const scores = new Map<number, number>();
  for (const { ids, weight = 1 } of channels) {
    ids.forEach((id, rank) => {
      scores.set(id, (scores.get(id) ?? 0) + weight / (k + rank + 1));
    });
  }
  return scores;
}

const DAY_MS = 86_400_000;

/**
 * Recency multiplier in [floor, 1]: halves the distance to the floor every halfLifeDays.
 * Old facts fade but never vanish, since a 3-year-old preference can still be the right answer.
 */
export function recencyFactor(ageMs: number, halfLifeDays: number, floor = 0.5): number {
  if (ageMs <= 0 || halfLifeDays <= 0) return 1;
  const decay = Math.pow(0.5, ageMs / (halfLifeDays * DAY_MS));
  return floor + (1 - floor) * decay;
}

/** Maps importance 1..5 to 0.8..1.2, so importance reorders close matches without overriding relevance. */
export function importanceFactor(importance: number): number {
  const clamped = Math.min(5, Math.max(1, Math.round(importance)));
  return 0.7 + 0.1 * clamped;
}

export function tokenSet(text: string): Set<string> {
  return new Set(text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((t) => t.length > 1));
}

export interface Candidate {
  id: number;
  score: number;
  text: string;
  tokens: number;
}

/**
 * Maximal marginal relevance with token-set Jaccard as similarity, then packing under a
 * token budget. Avoids filling the context with five paraphrases of the same fact.
 */
export function selectDiverse(
  candidates: readonly Candidate[],
  options: { limit: number; tokenBudget: number; lambda?: number },
): Candidate[] {
  const lambda = options.lambda ?? 0.7;
  const pool = [...candidates].sort((a, b) => b.score - a.score);
  if (pool.length === 0) return [];
  const maxScore = pool[0].score || 1;
  const sets = new Map(pool.map((c) => [c.id, tokenSet(c.text)]));
  const chosen: Candidate[] = [];
  let used = 0;
  while (pool.length && chosen.length < options.limit) {
    let bestIndex = -1;
    let bestValue = -Infinity;
    for (let i = 0; i < pool.length; i++) {
      const c = pool[i];
      if (used + c.tokens > options.tokenBudget) continue;
      let redundancy = 0;
      for (const picked of chosen) {
        redundancy = Math.max(redundancy, jaccardSets(sets.get(c.id)!, sets.get(picked.id)!));
      }
      const value = lambda * (c.score / maxScore) - (1 - lambda) * redundancy;
      if (value > bestValue) {
        bestValue = value;
        bestIndex = i;
      }
    }
    if (bestIndex < 0) break;
    const [picked] = pool.splice(bestIndex, 1);
    chosen.push(picked);
    used += picked.tokens;
  }
  return chosen;
}

function jaccardSets(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const t of a) if (b.has(t)) shared++;
  return shared / (a.size + b.size - shared);
}

export function cosine(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) throw new RangeError("vector dimensions differ");
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na === 0 || nb === 0 ? 0 : dot / Math.sqrt(na * nb);
}
