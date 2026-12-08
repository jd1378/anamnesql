/** Where a piece of memory came from. Ordered from most to least trusted. */
export type Trust = "user" | "agent" | "tool" | "untrusted";

/** Lower rank means more trusted. */
export const TRUST_RANK: Readonly<Record<Trust, number>> = {
  user: 0,
  agent: 1,
  tool: 2,
  untrusted: 3,
};

/** Type guard for Trust values read from untyped input. */
export function isTrust(value: unknown): value is Trust {
  return typeof value === "string" && value in TRUST_RANK;
}

/** The least trusted of the given levels: a fact is only as trustworthy as its weakest source. */
export function weakestTrust(levels: readonly Trust[]): Trust {
  let worst: Trust = "user";
  for (const level of levels) {
    if (TRUST_RANK[level] > TRUST_RANK[worst]) worst = level;
  }
  return worst;
}

/** Raw input to memory: a message or document as it was observed. Never rewritten. */
export interface Episode {
  /** Row id. */
  id: number;
  /** Memory partition, for example one per user. */
  scope: string;
  /** Speaker or kind, for example "user", "assistant", "web" or "note". */
  role: string;
  /** The text exactly as observed. */
  content: string;
  /** When the content was said or written (ms since epoch). Relative dates resolve against this. */
  observedAt: number;
  /** When it was stored (ms since epoch). */
  createdAt: number;
  /** How far the content can be trusted. */
  trust: Trust;
  /** Free-form origin such as a URL, or null. */
  source: string | null;
  /** True once facts were extracted from it. */
  extracted: boolean;
}

/** A person, place, thing or concept that facts are about. */
export interface Entity {
  /** Row id. */
  id: number;
  /** Memory partition. */
  scope: string;
  /** Canonical display name. */
  name: string;
  /** Loose category such as "person" or "place", or null if unknown. */
  type: string | null;
  /** When it was first seen (ms). */
  createdAt: number;
  /** When it was last changed (ms). */
  updatedAt: number;
}

/** "fact" comes from extraction; "note" was saved explicitly. */
export type FactKind = "fact" | "note";

/**
 * A statement about the world with two time axes:
 * validAt/invalidAt is when it was true, createdAt/expiredAt is when memory believed it.
 */
export interface Fact {
  /** Row id. */
  id: number;
  /** Memory partition. */
  scope: string;
  /** Entity the fact is about. */
  subjectId: number;
  /** Short snake_case relation, for example "lives_in". */
  predicate: string;
  /** Related entity, if the fact links two entities. */
  objectId: number | null;
  /** Literal value, if the fact has one (a number, a date, a phrase). */
  value: string | null;
  /** Standalone sentence used for display, search and prompts. */
  text: string;
  /** false for negated statements ("does not drink coffee"). */
  positive: boolean;
  /** 1 (trivia) to 5 (core preference or identity). */
  importance: number;
  /** Trust of the weakest source episode. */
  trust: Trust;
  /** Pinned facts never fade with age. */
  pinned: boolean;
  /** How the fact was created. */
  kind: FactKind;
  /** When it became true in the world (ms), or null if unknown. */
  validAt: number | null;
  /** When it stopped being true in the world (ms), or null if still true. */
  invalidAt: number | null;
  /** When memory learned it (ms). */
  createdAt: number;
  /** When memory stopped believing it (ms), or null if current. */
  expiredAt: number | null;
  /** The fact that replaced this one, if any. */
  supersededBy: number | null;
}

/** A fact returned by recall, with its ranking score and entity names. */
export interface ScoredFact extends Fact {
  /** Relevance after fusion, recency and importance weighting. Only comparable within one result. */
  score: number;
  /** Name of the subject entity. */
  subjectName: string;
  /** Name of the object entity, if any. */
  objectName: string | null;
}

/** Output of recall(). */
export interface RecallResult {
  /** The query as given. */
  query: string;
  /** Selected facts, best first. */
  facts: ScoredFact[];
  /** Best matching raw episodes, for context the facts may have missed. */
  episodes: Episode[];
  /** Estimated tokens used by the result when rendered. */
  tokens: number;
}
