/**
 * Canonical form used to compare entity names: Unicode NFKC, case folded, accents removed,
 * punctuation collapsed to single spaces. "  Dr. José-Luis " and "dr jose luis" compare equal.
 */
export function normalizeName(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/['’]s\b/g, "s")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** Predicates are short snake_case verb phrases, so "Works At" and "works_at" are one relation. */
export function normalizePredicate(predicate: string): string {
  const words = normalizeName(predicate).split(" ").filter(Boolean);
  return words.slice(0, 5).join("_");
}

/** Shannon entropy of the characters, in bits. Short or repetitive names score low. */
export function charEntropy(text: string): number {
  if (text.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const ch of text) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let entropy = 0;
  const total = [...text].length;
  for (const n of counts.values()) {
    const p = n / total;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

/**
 * Fuzzy matching is only safe for names with enough signal: "Al" vs "Ali" must not merge,
 * "Javad Manjidi" vs "Javad Mnjidi" may. Mirrors Graphiti's gate (length, tokens, entropy).
 */
export function isFuzzyMatchable(normalized: string): boolean {
  const tokens = normalized.split(" ").filter(Boolean);
  return normalized.length >= 6 && (tokens.length >= 2 || charEntropy(normalized) >= 2.5);
}

export function trigrams(text: string): Set<string> {
  const padded = `  ${text} `;
  const grams = new Set<string>();
  const chars = [...padded];
  for (let i = 0; i + 3 <= chars.length; i++) grams.add(chars.slice(i, i + 3).join(""));
  return grams;
}

export function jaccard<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): number {
  if (a.size === 0 && b.size === 0) return 1;
  let shared = 0;
  for (const item of a) if (b.has(item)) shared++;
  return shared / (a.size + b.size - shared);
}

export interface NameCandidate {
  id: number;
  /** Normalized forms: the canonical name and every alias. */
  forms: readonly string[];
}

/** Minimum trigram Jaccard for two names to be treated as the same entity. */
export const FUZZY_NAME_THRESHOLD = 0.75;

/**
 * Picks the existing entity a name refers to: exact normalized match first,
 * then the best trigram match above the threshold if both names are fuzzy-matchable.
 */
export function resolveName(
  name: string,
  candidates: readonly NameCandidate[],
  threshold = FUZZY_NAME_THRESHOLD,
): number | null {
  const norm = normalizeName(name);
  if (!norm) return null;
  for (const candidate of candidates) {
    if (candidate.forms.includes(norm)) return candidate.id;
  }
  if (!isFuzzyMatchable(norm)) return null;
  const grams = trigrams(norm);
  let best: { id: number; score: number } | null = null;
  for (const candidate of candidates) {
    for (const form of candidate.forms) {
      if (!isFuzzyMatchable(form)) continue;
      const score = jaccard(grams, trigrams(form));
      if (score >= threshold && (!best || score > best.score)) best = { id: candidate.id, score };
    }
  }
  return best?.id ?? null;
}
