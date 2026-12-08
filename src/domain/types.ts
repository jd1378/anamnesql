/** Where a piece of memory came from. Ordered from most to least trusted. */
export type Trust = "user" | "agent" | "tool" | "untrusted";

/** Lower rank means more trusted. */
export const TRUST_RANK: Readonly<Record<Trust, number>> = {
  user: 0,
  agent: 1,
  tool: 2,
  untrusted: 3,
};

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
  id: number;
  scope: string;
  role: string;
  content: string;
  /** When the content was said or written (ms since epoch). Relative dates resolve against this. */
  observedAt: number;
  createdAt: number;
  trust: Trust;
  source: string | null;
  extracted: boolean;
}

export interface Entity {
  id: number;
  scope: string;
  name: string;
  type: string | null;
  createdAt: number;
  updatedAt: number;
}

export type FactKind = "fact" | "note";

/**
 * A statement about the world with two time axes:
 * validAt/invalidAt is when it was true, createdAt/expiredAt is when memory believed it.
 */
export interface Fact {
  id: number;
  scope: string;
  subjectId: number;
  predicate: string;
  objectId: number | null;
  value: string | null;
  text: string;
  /** false for negated statements ("does not drink coffee"). */
  positive: boolean;
  /** 1 (trivia) to 5 (core preference or identity). */
  importance: number;
  trust: Trust;
  pinned: boolean;
  kind: FactKind;
  validAt: number | null;
  invalidAt: number | null;
  createdAt: number;
  expiredAt: number | null;
  supersededBy: number | null;
}

export interface ScoredFact extends Fact {
  score: number;
  subjectName: string;
  objectName: string | null;
}

export interface RecallResult {
  query: string;
  facts: ScoredFact[];
  episodes: Episode[];
  tokens: number;
}
