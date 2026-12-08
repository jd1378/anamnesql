import { parseModelDate } from "./temporal.ts";

export interface ExtractedEntity {
  name: string;
  type: string | null;
  aliases: string[];
}

export interface ExtractedFact {
  subject: string;
  predicate: string;
  object: string | null;
  value: string | null;
  text: string;
  positive: boolean;
  validAt: number | null;
  invalidAt: number | null;
  importance: number;
  /** Indices into the batch's episode list. */
  episodes: number[];
  quote: string;
  /** Label of an existing fact this one restates, e.g. "F3". */
  duplicateOf: string | null;
  /** Labels of existing facts this one makes untrue. */
  replaces: string[];
}

export interface Extraction {
  entities: ExtractedEntity[];
  facts: ExtractedFact[];
  /** Human-readable reasons for items that were dropped. */
  rejected: string[];
}

export class ExtractionFormatError extends Error {
  override name = "ExtractionFormatError";
}

/** Finds the JSON object in a model reply, tolerating code fences and chatter around it. */
export function extractJsonObject(reply: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(reply);
  const body = fenced ? fenced[1] : reply;
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) throw new ExtractionFormatError("no JSON object in reply");
  try {
    return JSON.parse(body.slice(start, end + 1));
  } catch (e) {
    throw new ExtractionFormatError(`invalid JSON: ${(e as Error).message}`);
  }
}

const LABEL = /^F\d+$/;

function str(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

/**
 * Validates a model reply item by item: a malformed fact is dropped with a reason instead of
 * failing the whole batch, so one bad line from a mid-size model does not lose the rest.
 * Throws ExtractionFormatError only when the reply is not the expected shape at all.
 */
export function parseExtraction(reply: string, episodeCount: number): Extraction {
  const root = extractJsonObject(reply);
  if (typeof root !== "object" || root === null || Array.isArray(root)) {
    throw new ExtractionFormatError("top level must be an object");
  }
  const { entities: rawEntities = [], facts: rawFacts = [] } = root as Record<string, unknown>;
  if (!Array.isArray(rawEntities) || !Array.isArray(rawFacts)) {
    throw new ExtractionFormatError('"entities" and "facts" must be arrays');
  }
  const rejected: string[] = [];
  const entities: ExtractedEntity[] = [];
  for (const item of rawEntities) {
    const e = (item ?? {}) as Record<string, unknown>;
    const name = str(e.name, 200);
    if (!name) {
      rejected.push("entity without name");
      continue;
    }
    const aliases = Array.isArray(e.aliases)
      ? e.aliases.map((a) => str(a, 200)).filter((a): a is string => a !== null).slice(0, 10)
      : [];
    entities.push({ name, type: str(e.type, 40)?.toLowerCase() ?? null, aliases });
  }

  const facts: ExtractedFact[] = [];
  for (const item of rawFacts) {
    const f = (item ?? {}) as Record<string, unknown>;
    const subject = str(f.s, 200);
    const predicate = str(f.p, 80);
    const text = str(f.text, 600);
    const quote = str(f.q, 600);
    if (!subject || !predicate || !text || !quote) {
      rejected.push(`fact missing s/p/text/q: ${JSON.stringify(item).slice(0, 120)}`);
      continue;
    }
    const episodes = Array.isArray(f.ep)
      ? [...new Set(f.ep.filter((n): n is number => Number.isInteger(n) && n >= 0 && n < episodeCount))]
      : [];
    const importance = typeof f.imp === "number" ? Math.min(5, Math.max(1, Math.round(f.imp))) : 3;
    const dup = str(f.dup, 12);
    const replaces = Array.isArray(f.replaces)
      ? f.replaces.filter((r): r is string => typeof r === "string" && LABEL.test(r))
      : [];
    const validAt = parseModelDate(f.from);
    let invalidAt = parseModelDate(f.until);
    if (validAt !== null && invalidAt !== null && invalidAt <= validAt) invalidAt = null;
    facts.push({
      subject,
      predicate,
      object: str(f.o, 200),
      value: str(f.v, 300),
      text,
      positive: f.neg !== true,
      validAt,
      invalidAt,
      importance,
      episodes,
      quote,
      duplicateOf: dup && LABEL.test(dup) ? dup : null,
      replaces,
    });
  }
  return { entities, facts, rejected };
}

/** Lowercases, unifies quote characters and collapses whitespace for substring checks. */
export function normalizeForQuote(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[‘’`´]/g, "'")
    .replace(/[“”„]/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * A fact is grounded if its quote appears in one of the episodes it cites (or any episode in
 * the batch when it cites none). Cheap, deterministic hallucination filter.
 */
export function isGrounded(quote: string, citedEpisodes: readonly string[]): boolean {
  const needle = normalizeForQuote(quote);
  if (needle.length < 3) return false;
  return citedEpisodes.some((content) => normalizeForQuote(content).includes(needle));
}

/**
 * Spans a model tends to drop: numbers with units, dates, durations and negations.
 * Listed in the prompt so the model checks each one is either captured or irrelevant.
 */
export function findInformationUnits(text: string, max = 20): string[] {
  const patterns = [
    /\b\d{4}-\d{2}-\d{2}\b/g,
    /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? \d{1,2}(?:st|nd|rd|th)?(?:,? \d{4})?\b/gi,
    /\b\d+(?:[.,]\d+)?\s?(?:%|percent|years?|months?|weeks?|days?|hours?|minutes?|km|kg|gb|tb|mb|k|m|usd|eur|dollars?)\b/gi,
    /[$€£]\s?\d+(?:[.,]\d+)?/g,
    /\b(?:never|no longer|not anymore|stopped|quit|don't|doesn't|didn't|won't|can't)\b[^.,;!?]{0,40}/gi,
  ];
  const found: string[] = [];
  const seen = new Set<string>();
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const unit = match[0].trim();
      const key = unit.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        found.push(unit);
        if (found.length === max) return found;
      }
    }
  }
  return found;
}
