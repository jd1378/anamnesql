import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { NameCandidate } from "../domain/names.ts";
import { normalizeName } from "../domain/names.ts";
import type { Entity, Episode, Fact, FactKind, Trust } from "../domain/types.ts";
import { TRUST_RANK } from "../domain/types.ts";
import { migrate } from "./schema.ts";

type Row = Record<string, SQLInputValue>;

export interface NewEpisode {
  scope: string;
  role: string;
  content: string;
  observedAt: number;
  trust: Trust;
  source: string | null;
}

export interface NewFact {
  scope: string;
  subjectId: number;
  predicate: string;
  objectId: number | null;
  value: string | null;
  text: string;
  positive: boolean;
  importance: number;
  trust: Trust;
  pinned: boolean;
  kind: FactKind;
  validAt: number | null;
  invalidAt: number | null;
}

/** Which facts count as "current memory" for a query. */
export interface FactFilter {
  scope: string;
  now: number;
  /** World time to evaluate validity at. Without it, current and planned facts are included. */
  asOf?: number;
  /** Include facts that ended or were superseded. */
  includeHistory?: boolean;
  /** Least trusted level to include; facts from less trusted sources are skipped. */
  minTrust: Trust;
}

/** Trust levels at or above the given one, as a SQL IN list (values are fixed literals). */
function trustList(minTrust: Trust): string {
  return Object.entries(TRUST_RANK)
    .filter(([, rank]) => rank <= TRUST_RANK[minTrust])
    .map(([name]) => `'${name}'`)
    .join(",");
}

function filterSql(f: FactFilter, alias = "f"): { sql: string; params: SQLInputValue[] } {
  const parts = [`${alias}.scope = ?`, `${alias}.trust IN (${trustList(f.minTrust)})`];
  const params: SQLInputValue[] = [f.scope];
  if (!f.includeHistory) {
    parts.push(`${alias}.expired_at IS NULL`);
    if (f.asOf === undefined) {
      // Facts that start in the future are plans, which belong in current memory.
      parts.push(`(${alias}.invalid_at IS NULL OR ${alias}.invalid_at > ?)`);
      params.push(f.now);
    } else {
      parts.push(
        `(${alias}.valid_at IS NULL OR ${alias}.valid_at <= ?)`,
        `(${alias}.invalid_at IS NULL OR ${alias}.invalid_at > ?)`,
      );
      params.push(f.asOf, f.asOf);
    }
  }
  return { sql: parts.join(" AND "), params };
}

function toEpisode(r: Row): Episode {
  return {
    id: Number(r.id),
    scope: String(r.scope),
    role: String(r.role),
    content: String(r.content),
    observedAt: Number(r.observed_at),
    createdAt: Number(r.created_at),
    trust: r.trust as Trust,
    source: r.source === null ? null : String(r.source),
    extracted: Number(r.extracted) === 1,
  };
}

function nullableNumber(v: SQLInputValue): number | null {
  return v === null || v === undefined ? null : Number(v);
}

export function toFact(r: Row): Fact {
  return {
    id: Number(r.id),
    scope: String(r.scope),
    subjectId: Number(r.subject_id),
    predicate: String(r.predicate),
    objectId: nullableNumber(r.object_id),
    value: r.value === null ? null : String(r.value),
    text: String(r.text),
    positive: Number(r.positive) === 1,
    importance: Number(r.importance),
    trust: r.trust as Trust,
    pinned: Number(r.pinned) === 1,
    kind: r.kind as FactKind,
    validAt: nullableNumber(r.valid_at),
    invalidAt: nullableNumber(r.invalid_at),
    createdAt: Number(r.created_at),
    expiredAt: nullableNumber(r.expired_at),
    supersededBy: nullableNumber(r.superseded_by),
  };
}

/** All SQL lives here. Synchronous because node:sqlite is; callers serialize writes. */
export class SqliteStore {
  constructor(readonly db: DatabaseSync) {
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA busy_timeout = 5000");
    migrate(db);
  }

  transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  // Episodes

  insertEpisode(e: NewEpisode, now: number): number {
    const r = this.db.prepare(
      `INSERT INTO episodes (scope, role, content, observed_at, created_at, trust, source)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(e.scope, e.role, e.content, e.observedAt, now, e.trust, e.source);
    return Number(r.lastInsertRowid);
  }

  getEpisodes(ids: readonly number[]): Episode[] {
    if (ids.length === 0) return [];
    const rows = this.db.prepare(
      `SELECT * FROM episodes WHERE id IN (${ids.map(() => "?").join(",")}) ORDER BY id`,
    ).all(...ids) as Row[];
    return rows.map(toEpisode);
  }

  pendingEpisodes(scope: string, maxAttempts: number, limit: number): Episode[] {
    const rows = this.db.prepare(
      `SELECT * FROM episodes WHERE scope = ? AND extracted = 0 AND extract_attempts < ?
       ORDER BY id LIMIT ?`,
    ).all(scope, maxAttempts, limit) as Row[];
    return rows.map(toEpisode);
  }

  markExtracted(ids: readonly number[]): void {
    const stmt = this.db.prepare("UPDATE episodes SET extracted = 1 WHERE id = ?");
    for (const id of ids) stmt.run(id);
  }

  recordAttempt(ids: readonly number[]): void {
    const stmt = this.db.prepare("UPDATE episodes SET extract_attempts = extract_attempts + 1 WHERE id = ?");
    for (const id of ids) stmt.run(id);
  }

  /** Deletes an episode and every fact that has no other source left. */
  deleteEpisode(id: number): void {
    const orphaned = this.db.prepare(
      `SELECT fe.fact_id AS id FROM fact_episodes fe
       WHERE fe.episode_id = ?
         AND NOT EXISTS (SELECT 1 FROM fact_episodes o WHERE o.fact_id = fe.fact_id AND o.episode_id <> ?)`,
    ).all(id, id) as Row[];
    for (const r of orphaned) this.db.prepare("DELETE FROM facts WHERE id = ?").run(r.id);
    this.db.prepare("DELETE FROM episodes WHERE id = ?").run(id);
  }

  searchEpisodes(scope: string, ftsQuery: string, minTrust: Trust, limit: number): number[] {
    const rows = this.db.prepare(
      `SELECT e.id FROM episodes_fts JOIN episodes e ON e.id = episodes_fts.rowid
       WHERE episodes_fts MATCH ? AND e.scope = ? AND e.trust IN (${trustList(minTrust)})
       ORDER BY bm25(episodes_fts) LIMIT ?`,
    ).all(ftsQuery, scope, limit) as Row[];
    return rows.map((r) => Number(r.id));
  }

  // Entities

  entityCandidates(scope: string): NameCandidate[] {
    const rows = this.db.prepare(
      `SELECT e.id, e.norm, a.norm AS alias FROM entities e
       LEFT JOIN aliases a ON a.entity_id = e.id WHERE e.scope = ?`,
    ).all(scope) as Row[];
    const byId = new Map<number, Set<string>>();
    for (const r of rows) {
      const id = Number(r.id);
      const forms = byId.get(id) ?? new Set<string>([String(r.norm)]);
      if (r.alias !== null) forms.add(String(r.alias));
      byId.set(id, forms);
    }
    return [...byId].map(([id, forms]) => ({ id, forms: [...forms] }));
  }

  insertEntity(scope: string, name: string, type: string | null, now: number): number {
    const r = this.db.prepare(
      `INSERT INTO entities (scope, name, norm, type, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(scope, name, normalizeName(name), type, now, now);
    const id = Number(r.lastInsertRowid);
    this.db.prepare("INSERT INTO entity_names_fts (name, entity_id) VALUES (?, ?)").run(name, id);
    return id;
  }

  addAlias(entityId: number, alias: string): boolean {
    const norm = normalizeName(alias);
    if (!norm) return false;
    const own = this.db.prepare("SELECT norm FROM entities WHERE id = ?").get(entityId) as Row | undefined;
    if (!own || own.norm === norm) return false;
    const r = this.db.prepare("INSERT OR IGNORE INTO aliases (entity_id, norm) VALUES (?, ?)").run(entityId, norm);
    if (Number(r.changes) > 0) {
      this.db.prepare("INSERT INTO entity_names_fts (name, entity_id) VALUES (?, ?)").run(alias, entityId);
      return true;
    }
    return false;
  }

  fillEntityType(id: number, type: string, now: number): void {
    this.db.prepare("UPDATE entities SET type = ?, updated_at = ? WHERE id = ? AND type IS NULL").run(type, now, id);
  }

  getEntities(ids: readonly number[]): Entity[] {
    if (ids.length === 0) return [];
    const rows = this.db.prepare(
      `SELECT * FROM entities WHERE id IN (${ids.map(() => "?").join(",")})`,
    ).all(...ids) as Row[];
    return rows.map((r) => ({
      id: Number(r.id),
      scope: String(r.scope),
      name: String(r.name),
      type: r.type === null ? null : String(r.type),
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    }));
  }

  findEntityByName(scope: string, name: string): number | null {
    const norm = normalizeName(name);
    const row = this.db.prepare(
      `SELECT e.id FROM entities e WHERE e.scope = ? AND e.norm = ?
       UNION SELECT a.entity_id FROM aliases a JOIN entities e ON e.id = a.entity_id
       WHERE e.scope = ? AND a.norm = ? LIMIT 1`,
    ).get(scope, norm, scope, norm) as Row | undefined;
    return row ? Number(row.id) : null;
  }

  /** Entities whose name or alias shares words with the query, best match first. */
  searchEntities(scope: string, ftsQuery: string, limit: number): number[] {
    const rows = this.db.prepare(
      `SELECT DISTINCT n.entity_id AS id FROM entity_names_fts n JOIN entities e ON e.id = n.entity_id
       WHERE entity_names_fts MATCH ? AND e.scope = ? ORDER BY bm25(entity_names_fts) LIMIT ?`,
    ).all(ftsQuery, scope, limit) as Row[];
    return rows.map((r) => Number(r.id));
  }

  // Facts

  insertFact(f: NewFact, now: number): number {
    const r = this.db.prepare(
      `INSERT INTO facts (scope, subject_id, predicate, object_id, value, text, positive, importance,
         trust, pinned, kind, valid_at, invalid_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      f.scope,
      f.subjectId,
      f.predicate,
      f.objectId,
      f.value,
      f.text,
      f.positive ? 1 : 0,
      f.importance,
      f.trust,
      f.pinned ? 1 : 0,
      f.kind,
      f.validAt,
      f.invalidAt,
      now,
    );
    return Number(r.lastInsertRowid);
  }

  linkFactEpisode(factId: number, episodeId: number, quote: string | null): void {
    this.db.prepare("INSERT OR IGNORE INTO fact_episodes (fact_id, episode_id, quote) VALUES (?, ?, ?)")
      .run(factId, episodeId, quote);
  }

  getFact(id: number): Fact | null {
    const row = this.db.prepare("SELECT * FROM facts WHERE id = ?").get(id) as Row | undefined;
    return row ? toFact(row) : null;
  }

  getFacts(ids: readonly number[]): Fact[] {
    if (ids.length === 0) return [];
    const rows = this.db.prepare(
      `SELECT * FROM facts WHERE id IN (${ids.map(() => "?").join(",")})`,
    ).all(...ids) as Row[];
    const byId = new Map(rows.map((r) => [Number(r.id), toFact(r)]));
    return ids.map((id) => byId.get(id)).filter((f): f is Fact => f !== undefined);
  }

  factEpisodeIds(factId: number): number[] {
    const rows = this.db.prepare("SELECT episode_id FROM fact_episodes WHERE fact_id = ? ORDER BY episode_id")
      .all(factId) as Row[];
    return rows.map((r) => Number(r.episode_id));
  }

  expireFact(id: number, now: number, invalidAt: number | null, supersededBy: number | null): void {
    this.db.prepare(
      `UPDATE facts SET expired_at = ?, invalid_at = COALESCE(?, invalid_at), superseded_by = ?
       WHERE id = ? AND expired_at IS NULL`,
    ).run(now, invalidAt, supersededBy, id);
  }

  /** Ends a fact's validity in the world without retracting the belief that it was true. */
  closeFact(id: number, invalidAt: number): void {
    this.db.prepare("UPDATE facts SET invalid_at = ? WHERE id = ?").run(invalidAt, id);
  }

  raiseImportance(id: number, importance: number): void {
    this.db.prepare("UPDATE facts SET importance = MAX(importance, ?) WHERE id = ?").run(importance, id);
  }

  setPinned(id: number, pinned: boolean): void {
    this.db.prepare("UPDATE facts SET pinned = ? WHERE id = ?").run(pinned ? 1 : 0, id);
  }

  touchFacts(ids: readonly number[], now: number): void {
    const stmt = this.db.prepare(
      "UPDATE facts SET access_count = access_count + 1, last_accessed_at = ? WHERE id = ?",
    );
    for (const id of ids) stmt.run(now, id);
  }

  /** Current facts about any of the given entities, as subject or object. */
  factsAbout(filter: FactFilter, entityIds: readonly number[], limit: number): Fact[] {
    if (entityIds.length === 0) return [];
    const w = filterSql(filter);
    const marks = entityIds.map(() => "?").join(",");
    const rows = this.db.prepare(
      `SELECT * FROM facts f WHERE ${w.sql} AND (f.subject_id IN (${marks}) OR f.object_id IN (${marks}))
       ORDER BY f.importance DESC, f.created_at DESC LIMIT ?`,
    ).all(...w.params, ...entityIds, ...entityIds, limit) as Row[];
    return rows.map(toFact);
  }

  searchFacts(filter: FactFilter, ftsQuery: string, limit: number): number[] {
    const w = filterSql(filter);
    const rows = this.db.prepare(
      `SELECT f.id FROM facts_fts JOIN facts f ON f.id = facts_fts.rowid
       WHERE facts_fts MATCH ? AND ${w.sql} ORDER BY bm25(facts_fts) LIMIT ?`,
    ).all(ftsQuery, ...w.params, limit) as Row[];
    return rows.map((r) => Number(r.id));
  }

  /** Current facts supported by the given episodes, in episode order. */
  factsFromEpisodes(filter: FactFilter, episodeIds: readonly number[]): number[] {
    if (episodeIds.length === 0) return [];
    const w = filterSql(filter);
    const rows = this.db.prepare(
      `SELECT DISTINCT fe.fact_id AS id, fe.episode_id FROM fact_episodes fe JOIN facts f ON f.id = fe.fact_id
       WHERE fe.episode_id IN (${episodeIds.map(() => "?").join(",")}) AND ${w.sql}`,
    ).all(...episodeIds, ...w.params) as Row[];
    const order = new Map(episodeIds.map((id, i) => [id, i]));
    return rows
      .sort((a, b) => order.get(Number(a.episode_id))! - order.get(Number(b.episode_id))!)
      .map((r) => Number(r.id))
      .filter((id, i, all) => all.indexOf(id) === i);
  }

  /**
   * Breadth-first walk over current facts from the seed entities, up to maxHops edges away.
   * Returns entity ids with their hop distance; the seeds have distance 0.
   */
  neighborhood(filter: FactFilter, seeds: readonly number[], maxHops: number): Map<number, number> {
    const result = new Map<number, number>();
    if (seeds.length === 0) return result;
    const w = filterSql(filter);
    const rows = this.db.prepare(
      `WITH RECURSIVE
         edges(a, b) AS (
           SELECT f.subject_id, f.object_id FROM facts f WHERE f.object_id IS NOT NULL AND ${w.sql}
           UNION ALL
           SELECT f.object_id, f.subject_id FROM facts f WHERE f.object_id IS NOT NULL AND ${w.sql}
         ),
         walk(node, hops) AS (
           SELECT value, 0 FROM json_each(?)
           UNION
           SELECT edges.b, walk.hops + 1 FROM walk JOIN edges ON edges.a = walk.node WHERE walk.hops < ?
         )
       SELECT node, MIN(hops) AS hops FROM walk GROUP BY node`,
    ).all(...w.params, ...w.params, JSON.stringify(seeds), maxHops) as Row[];
    for (const r of rows) result.set(Number(r.node), Number(r.hops));
    return result;
  }

  listFacts(filter: FactFilter, options: { kind?: FactKind; limit: number; offset: number }): Fact[] {
    const w = filterSql(filter);
    const kindSql = options.kind ? "AND f.kind = ?" : "";
    const params: SQLInputValue[] = [...w.params];
    if (options.kind) params.push(options.kind);
    const rows = this.db.prepare(
      `SELECT * FROM facts f WHERE ${w.sql} ${kindSql} ORDER BY f.created_at DESC, f.id DESC LIMIT ? OFFSET ?`,
    ).all(...params, options.limit, options.offset) as Row[];
    return rows.map(toFact);
  }

  /** Facts worth keeping in the always-on profile: pinned first, then most important and recent. */
  profileFacts(filter: FactFilter, limit: number): Fact[] {
    const w = filterSql(filter);
    const rows = this.db.prepare(
      `SELECT * FROM facts f WHERE ${w.sql}
       ORDER BY f.pinned DESC, f.importance DESC, f.created_at DESC LIMIT ?`,
    ).all(...w.params, limit) as Row[];
    return rows.map(toFact);
  }

  // Embeddings

  putEmbedding(owner: "fact" | "episode", ownerId: number, model: string, vector: Float32Array): void {
    this.db.prepare(
      `INSERT OR REPLACE INTO embeddings (owner, owner_id, model, dimensions, vector) VALUES (?, ?, ?, ?, ?)`,
    ).run(owner, ownerId, model, vector.length, new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength));
  }

  factVectors(filter: FactFilter, model: string): Array<{ id: number; vector: Float32Array }> {
    const w = filterSql(filter);
    const rows = this.db.prepare(
      `SELECT f.id, v.vector FROM embeddings v JOIN facts f ON f.id = v.owner_id
       WHERE v.owner = 'fact' AND v.model = ? AND ${w.sql}`,
    ).all(model, ...w.params) as Row[];
    return rows.map((r) => {
      const bytes = r.vector as Uint8Array;
      const copy = bytes.slice();
      return { id: Number(r.id), vector: new Float32Array(copy.buffer, 0, copy.byteLength / 4) };
    });
  }

  factsMissingEmbedding(scope: string, model: string, limit: number): Fact[] {
    const rows = this.db.prepare(
      `SELECT f.* FROM facts f WHERE f.scope = ? AND f.expired_at IS NULL AND NOT EXISTS
         (SELECT 1 FROM embeddings v WHERE v.owner = 'fact' AND v.owner_id = f.id AND v.model = ?)
       ORDER BY f.id LIMIT ?`,
    ).all(scope, model, limit) as Row[];
    return rows.map(toFact);
  }

  // Profile, cache, log

  getProfile(scope: string): { content: string; updatedAt: number } | null {
    const row = this.db.prepare("SELECT content, updated_at FROM profiles WHERE scope = ?").get(scope) as
      | Row
      | undefined;
    return row ? { content: String(row.content), updatedAt: Number(row.updated_at) } : null;
  }

  setProfile(scope: string, content: string, now: number): void {
    this.db.prepare(
      `INSERT INTO profiles (scope, content, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(scope) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at`,
    ).run(scope, content, now);
  }

  cachedReply(hash: string): string | null {
    const row = this.db.prepare("SELECT reply FROM llm_cache WHERE hash = ?").get(hash) as Row | undefined;
    return row ? String(row.reply) : null;
  }

  cacheReply(hash: string, reply: string, now: number): void {
    this.db.prepare("INSERT OR REPLACE INTO llm_cache (hash, reply, created_at) VALUES (?, ?, ?)").run(
      hash,
      reply,
      now,
    );
  }

  logRecall(scope: string, query: string, factIds: readonly number[], now: number): void {
    this.db.prepare("INSERT INTO recall_log (scope, query, at, fact_ids) VALUES (?, ?, ?, ?)").run(
      scope,
      query,
      now,
      JSON.stringify(factIds),
    );
  }

  /** Deletes everything stored for a scope: episodes, entities, facts, vectors, profile and logs. */
  purgeScope(scope: string): void {
    this.db.prepare(
      `DELETE FROM embeddings WHERE owner = 'fact' AND owner_id IN (SELECT id FROM facts WHERE scope = ?)`,
    ).run(scope);
    this.db.prepare(
      `DELETE FROM embeddings WHERE owner = 'episode' AND owner_id IN (SELECT id FROM episodes WHERE scope = ?)`,
    ).run(scope);
    this.db.prepare("UPDATE facts SET superseded_by = NULL WHERE scope = ?").run(scope);
    this.db.prepare("DELETE FROM facts WHERE scope = ?").run(scope);
    this.db.prepare(
      "DELETE FROM entity_names_fts WHERE entity_id IN (SELECT id FROM entities WHERE scope = ?)",
    ).run(scope);
    this.db.prepare("DELETE FROM entities WHERE scope = ?").run(scope);
    this.db.prepare("DELETE FROM episodes WHERE scope = ?").run(scope);
    this.db.prepare("DELETE FROM profiles WHERE scope = ?").run(scope);
    this.db.prepare("DELETE FROM recall_log WHERE scope = ?").run(scope);
    // Cached replies hold extracted text and are not keyed by scope; it is only a cache.
    this.db.prepare("DELETE FROM llm_cache").run();
  }

  pruneRecallLog(olderThan: number): void {
    this.db.prepare("DELETE FROM recall_log WHERE at < ?").run(olderThan);
  }
}
