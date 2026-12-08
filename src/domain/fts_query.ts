/** Common words that only add noise to a full-text OR query. English only; other languages pass through. */
const STOPWORDS = new Set(
  (
    "a an and are as at be but by did do does for from had has have how i if in into is it its " +
    "me my no not of on or our she he so than that the their them then there these they this " +
    "to was we were what when where which who why will with you your about can could should would"
  ).split(" "),
);

const MAX_TERMS = 24;

/**
 * Turns free text (for example a Telegram message) into a safe FTS5 MATCH expression:
 * every term is double-quoted, so FTS5 operators, column filters and syntax errors in the
 * input cannot change the query. Terms are OR-ed so partial matches still rank.
 * Returns null when nothing searchable is left.
 */
export function toFtsQuery(text: string): string | null {
  const terms: string[] = [];
  const seen = new Set<string>();
  for (const raw of text.normalize("NFKC").toLowerCase().split(/[^\p{L}\p{N}_]+/u)) {
    if (!raw || STOPWORDS.has(raw) || seen.has(raw)) continue;
    if (raw.length < 2 && !/\p{Script=Han}|\p{N}/u.test(raw)) continue;
    seen.add(raw);
    terms.push(`"${raw.replaceAll('"', '""')}"`);
    if (terms.length === MAX_TERMS) break;
  }
  return terms.length ? terms.join(" OR ") : null;
}
