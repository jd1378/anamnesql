export interface Interval {
  /** Start of truth in the world; null means "unknown, assume always". */
  validAt: number | null;
  /** End of truth in the world; null means "still true". */
  invalidAt: number | null;
}

export type SupersedeAction =
  /** The old fact stopped being true when the new one started. */
  | { kind: "expire_old"; oldInvalidAt: number }
  /** The new fact describes an earlier period, which ended when the old one started. */
  | { kind: "bound_new"; newInvalidAt: number }
  /** The intervals do not overlap, so both stay true for their own periods. */
  | { kind: "none" };

/**
 * Deterministic resolution of a confirmed contradiction (Graphiti's rule). The LLM only says
 * "these two cannot both be true"; dates decide which one ends. newStartFallback is the
 * episode's observation time, used when the new fact has no explicit start.
 */
export function resolveSupersede(
  oldFact: Interval,
  newFact: Interval,
  newStartFallback: number,
): SupersedeAction {
  const newStart = newFact.validAt ?? newStartFallback;
  if (oldFact.invalidAt !== null && oldFact.invalidAt <= newStart) return { kind: "none" };
  if (newFact.invalidAt !== null && oldFact.validAt !== null && newFact.invalidAt <= oldFact.validAt) {
    return { kind: "none" };
  }
  if (oldFact.validAt === null || oldFact.validAt <= newStart) {
    return { kind: "expire_old", oldInvalidAt: newStart };
  }
  return { kind: "bound_new", newInvalidAt: oldFact.validAt };
}

/** True if the fact held at the given moment (world time). */
export function isValidAt(fact: Interval, at: number): boolean {
  return (fact.validAt === null || fact.validAt <= at) && (fact.invalidAt === null || at < fact.invalidAt);
}

const PARTIAL_DATE = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/;

/**
 * Parses dates as models write them: "2026", "2026-03", "2026-03-14" or full ISO 8601.
 * Partial dates mean the start of that period in UTC. Returns null for anything else,
 * so a hallucinated "last Tuesday" never becomes a timestamp.
 */
export function parseModelDate(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  const partial = PARTIAL_DATE.exec(text);
  if (partial) {
    const [, y, m = "01", d = "01"] = partial;
    const month = Number(m);
    const day = Number(d);
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    const ms = Date.UTC(Number(y), month - 1, day);
    return new Date(ms).getUTCDate() === day ? ms : null;
  }
  if (!/^\d{4}-\d{2}-\d{2}T/.test(text)) return null;
  const ms = Date.parse(text);
  return Number.isNaN(ms) ? null : ms;
}

/** Day-precision date for prompts and rendered memories. */
export function formatDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}
