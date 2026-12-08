import { DatabaseSync } from "node:sqlite";
import { type FactFilter, SqliteStore } from "../data/sqlite_store.ts";
import {
  type ExtractedFact,
  type Extraction,
  ExtractionFormatError,
  findInformationUnits,
  isGrounded,
  parseExtraction,
} from "../domain/extraction.ts";
import { splitText } from "../domain/chunking.ts";
import { toFtsQuery } from "../domain/fts_query.ts";
import { type NameCandidate, normalizeName, normalizePredicate, resolveName } from "../domain/names.ts";
import { approximateTokens, type Clock, type Embedder, type Llm, type TokenCounter } from "../domain/ports.ts";
import {
  type Candidate,
  cosine,
  importanceFactor,
  recencyFactor,
  reciprocalRankFusion,
  selectDiverse,
} from "../domain/ranking.ts";
import { formatDay, resolveSupersede } from "../domain/temporal.ts";
import {
  type Episode,
  type Fact,
  type FactKind,
  type RecallResult,
  type ScoredFact,
  type Trust,
  TRUST_RANK,
  weakestTrust,
} from "../domain/types.ts";
import {
  type ExistingFactLine,
  EXTRACTION_SYSTEM,
  extractionPrompt,
  PROFILE_SYSTEM,
  profilePrompt,
  RETRY_NOTE,
} from "./prompts.ts";

/** Configuration for a Memory instance. */
export interface MemoryOptions {
  /** A path to the SQLite file, or an open database. */
  database: string | DatabaseSync;
  /** Needed for extract() and refreshProfile(); recall works without it. */
  llm?: Llm;
  /** Optional embeddings that add a semantic channel to recall. */
  embedder?: Embedder;
  /** Current time in ms. Defaults to Date.now; override for tests or imports. */
  clock?: Clock;
  /** Token estimator for batching and budgets. Defaults to approximateTokens. */
  countTokens?: TokenCounter;
  /** Recency half-life for ranking. Pinned facts never decay. Default 180 days. */
  halfLifeDays?: number;
  /**
   * Episode tokens per extraction call. Default 6000. The whole call stays below roughly
   * batchTokens + 3000 (instructions, known entities, candidate facts) + 4000 (reply).
   */
  batchTokens?: number;
  /** Extraction attempts per episode before it is skipped. Default 3. */
  maxAttempts?: number;
  /** Reuse model replies for identical prompts. Default true. */
  cacheLlm?: boolean;
  /**
   * Predicates a subject can only have one current value for. A new value retires the old one
   * even when the model forgets to say so. Default DEFAULT_SINGLE_VALUED_PREDICATES.
   */
  singleValuedPredicates?: readonly string[];
  /**
   * Extra, app-specific rules appended to the extraction instructions, for example how to keep
   * references like "image #12" that the app can resolve later.
   */
  extractionHints?: string;
}

/** Common one-value-at-a-time relations, in normalized snake_case form. */
export const DEFAULT_SINGLE_VALUED_PREDICATES: readonly string[] = [
  "lives_in",
  "lives_at",
  "based_in",
  "works_at",
  "works_for",
  "employed_at",
  "employed_by",
  "works_as",
  "job_title",
  "age",
  "married_to",
  "relationship_status",
];

/** A raw message or document to store as an episode. */
export interface NewEpisodeInput {
  /** Speaker or kind, for example "user", "assistant" or "web". */
  role: string;
  /** The text exactly as observed. */
  content: string;
  /** When it was said or written (ms). Relative dates resolve against it. Defaults to now. */
  observedAt?: number;
  /** How far the content can be trusted. Defaults to "user". */
  trust?: Trust;
  /** Free-form origin, for example a URL or a chat id. */
  source?: string;
}

/** An explicit note, stored without calling the model. */
export interface RememberInput {
  /** The note text. */
  text: string;
  /** Who or what the note is about. Default "user". */
  subject?: string;
  /** 1 (trivia) to 5 (core). Default 4. */
  importance?: number;
  /** Pinned notes never fade with age. Default false. */
  pinned?: boolean;
  /** Default "note". */
  kind?: FactKind;
  /** Source trust. Default "user". */
  trust?: Trust;
}

/** Options for recall(). */
export interface RecallOptions {
  /** Maximum number of facts. Default 12. */
  limit?: number;
  /** Token budget for facts and episodes together. Default 1500. */
  tokenBudget?: number;
  /** Graph expansion depth from entities named in the query. Default 1. */
  hops?: number;
  /** Also return the best matching raw episodes. Default 2. */
  maxEpisodes?: number;
  /** Evaluate validity at this world time instead of now. */
  asOf?: number;
  /** Least trusted source to include. Default "tool": untrusted content is never recalled automatically. */
  minTrust?: Trust;
  /** Record access counts and the recall log. Default true. */
  track?: boolean;
}

/** Options for extract(). */
export interface ExtractOptions {
  /** Stop after this many model calls. Default unlimited. */
  maxBatches?: number;
  /** The user's name, so "I" in user episodes becomes this entity instead of a new "user" entity. */
  userName?: string;
}

/** What one extract() run did. */
export interface ExtractReport {
  /** Model calls made. */
  batches: number;
  /** Episodes processed successfully. */
  episodes: number;
  /** New facts stored. */
  added: number;
  /** Extracted facts merged into existing ones. */
  duplicates: number;
  /** Existing facts retired by newer ones. */
  superseded: number;
  /** Why individual items were dropped, for logging. */
  rejected: string[];
  /** Batches where the model never produced usable output. */
  failedBatches: number;
}

/**
 * Long-term memory for one or more scopes (for example one per user), stored as a temporal
 * knowledge graph in SQLite. Episodes are kept verbatim; facts and entities are derived from
 * them by extract() and can always be rebuilt.
 */
export class Memory {
  /** @ignore Low-level storage for tests and debugging; not part of the stable API. */
  readonly store: SqliteStore;
  readonly #llm?: Llm;
  readonly #embedder?: Embedder;
  readonly #clock: Clock;
  readonly #tokens: TokenCounter;
  readonly #halfLifeDays: number;
  readonly #batchTokens: number;
  readonly #maxAttempts: number;
  readonly #cacheLlm: boolean;
  readonly #singleValued: ReadonlySet<string>;
  readonly #extractionSystem: string;
  readonly #ownsDb: boolean;
  #queue: Promise<unknown> = Promise.resolve();

  /** Opens the database and brings its schema up to date. */
  constructor(options: MemoryOptions) {
    this.#ownsDb = typeof options.database === "string";
    const db = typeof options.database === "string" ? new DatabaseSync(options.database) : options.database;
    this.store = new SqliteStore(db);
    this.#llm = options.llm;
    this.#embedder = options.embedder;
    this.#clock = options.clock ?? Date.now;
    this.#tokens = options.countTokens ?? approximateTokens;
    this.#halfLifeDays = options.halfLifeDays ?? 180;
    this.#batchTokens = options.batchTokens ?? 6000;
    this.#maxAttempts = options.maxAttempts ?? 3;
    this.#cacheLlm = options.cacheLlm ?? true;
    this.#extractionSystem = options.extractionHints?.trim()
      ? `${EXTRACTION_SYSTEM}\n\nApp-specific rules:\n${options.extractionHints.trim()}`
      : EXTRACTION_SYSTEM;
    this.#singleValued = new Set(
      (options.singleValuedPredicates ?? DEFAULT_SINGLE_VALUED_PREDICATES).map(normalizePredicate),
    );
  }

  /** Closes the database if this instance opened it from a path. */
  close(): void {
    if (this.#ownsDb) this.store.db.close();
  }

  /** Runs async work one at a time, so concurrent extract/embed calls never interleave writes. */
  #serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(fn, fn);
    this.#queue = run.catch(() => undefined);
    return run;
  }

  /**
   * Stores raw input. Cheap and synchronous; call extract() later to derive facts.
   * Content longer than half a batch is split into several episodes, so no single extraction
   * prompt can outgrow the model's context. Returns the id of the first (or only) episode.
   */
  addEpisode(scope: string, input: NewEpisodeInput): number {
    if (!input.content.trim()) throw new RangeError("episode content is empty");
    const now = this.#clock();
    const parts = splitText(input.content, Math.max(1, Math.floor(this.#batchTokens / 2)), this.#tokens);
    return this.store.transaction(() => {
      const ids = parts.map((content, i) =>
        this.store.insertEpisode({
          scope,
          role: input.role,
          content,
          observedAt: input.observedAt ?? now,
          trust: input.trust ?? "user",
          source: parts.length > 1 ? `${input.source ?? ""}#part${i + 1}/${parts.length}` : input.source ?? null,
        }, now)
      );
      return ids[0];
    });
  }

  /** Number of episodes still waiting for extraction. */
  pendingCount(scope: string): number {
    return this.store.pendingEpisodes(scope, this.#maxAttempts, 1_000_000).length;
  }

  /**
   * Saves an explicit note without calling the model, for example from a /note command.
   * Returns the fact id.
   */
  remember(scope: string, input: RememberInput): number {
    const text = input.text.trim();
    if (!text) throw new RangeError("note text is empty");
    const now = this.#clock();
    const trust = input.trust ?? "user";
    return this.store.transaction(() => {
      const episodeId = this.store.insertEpisode(
        { scope, role: "note", content: text, observedAt: now, trust, source: null },
        now,
      );
      this.store.markExtracted([episodeId]);
      const subjectId = this.#entityId(scope, input.subject ?? "user", null, now);
      const factId = this.store.insertFact({
        scope,
        subjectId,
        predicate: "noted",
        objectId: null,
        value: null,
        text,
        positive: true,
        importance: clampImportance(input.importance ?? 4),
        trust,
        pinned: input.pinned ?? false,
        kind: input.kind ?? "note",
        validAt: now,
        invalidAt: null,
      }, now);
      this.store.linkFactEpisode(factId, episodeId, text);
      return factId;
    });
  }

  /**
   * Retracts a fact: it stays in history but is no longer recalled. Pass the scope whenever
   * the id comes from user input, so one user can never retract another user's facts.
   */
  forget(factId: number, scope?: string): boolean {
    const fact = this.store.getFact(factId);
    if (!fact || fact.expiredAt !== null) return false;
    if (scope !== undefined && fact.scope !== scope) return false;
    this.store.expireFact(factId, this.#clock(), null, null);
    return true;
  }

  /**
   * Permanently deletes everything stored for a scope, for example when a user asks to erase
   * their data. Cached model replies are kept; they are keyed by content hash, not by scope.
   */
  purgeScope(scope: string): void {
    this.store.transaction(() => this.store.purgeScope(scope));
  }

  /** Pins or unpins a fact. Pinned facts never fade with age. */
  pin(factId: number, pinned = true): void {
    this.store.setPinned(factId, pinned);
  }

  /** Removes an episode and every fact that came only from it (for "delete what I said"). */
  deleteEpisode(episodeId: number): void {
    this.store.transaction(() => this.store.deleteEpisode(episodeId));
  }

  /** Lists current facts, newest first; includeHistory adds retired ones. */
  facts(
    scope: string,
    options: { kind?: FactKind; limit?: number; offset?: number; includeHistory?: boolean; minTrust?: Trust } = {},
  ): Fact[] {
    return this.store.listFacts(this.#filter(scope, options), {
      kind: options.kind,
      limit: options.limit ?? 50,
      offset: options.offset ?? 0,
    });
  }

  /** Everything ever believed about an entity, including superseded facts, newest first. */
  history(scope: string, entityName: string, limit = 50): Fact[] {
    const id = this.store.findEntityByName(scope, entityName);
    if (id === null) return [];
    return this.store.factsAbout(this.#filter(scope, { includeHistory: true, minTrust: "untrusted" }), [id], limit);
  }

  /** The always-on profile text, or null if none was written yet. */
  getProfile(scope: string): string | null {
    return this.store.getProfile(scope)?.content ?? null;
  }

  /** Replaces the profile text by hand. */
  setProfile(scope: string, content: string): void {
    this.store.setProfile(scope, content.trim(), this.#clock());
  }

  /** Rewrites the always-on profile from the most important current facts. One model call. */
  refreshProfile(scope: string, maxChars = 1500): Promise<string> {
    return this.#serial(async () => {
      const llm = this.#requireLlm();
      const facts = this.store.profileFacts(this.#filter(scope, {}), 60).map((f) => f.text);
      const profile = await this.#complete(
        llm,
        PROFILE_SYSTEM,
        profilePrompt(this.getProfile(scope), facts, maxChars),
        800,
        (reply) => reply.trim().slice(0, maxChars),
      );
      this.store.setProfile(scope, profile, this.#clock());
      return profile;
    });
  }

  /**
   * Turns pending episodes into entities and facts, one model call per batch.
   * Safe to call often; does nothing when there is nothing pending.
   */
  extract(scope: string, options: ExtractOptions = {}): Promise<ExtractReport> {
    return this.#serial(async () => {
      const llm = this.#requireLlm();
      const report: ExtractReport = {
        batches: 0,
        episodes: 0,
        added: 0,
        duplicates: 0,
        superseded: 0,
        rejected: [],
        failedBatches: 0,
      };
      const maxBatches = options.maxBatches ?? Infinity;
      while (report.batches < maxBatches) {
        const batch = this.#nextBatch(scope);
        if (batch.length === 0) break;
        report.batches++;
        const newFactIds = await this.#extractBatch(llm, scope, batch, report, options.userName);
        if (newFactIds === null) {
          report.failedBatches++;
          continue;
        }
        report.episodes += batch.length;
        await this.#embedFacts(newFactIds);
      }
      return report;
    });
  }

  /** Embeds current facts that have no vector for the configured model yet. */
  embedPending(scope: string, batchSize = 32): Promise<number> {
    return this.#serial(async () => {
      if (!this.#embedder) return 0;
      let total = 0;
      while (true) {
        const facts = this.store.factsMissingEmbedding(scope, this.#embedder.model, batchSize);
        if (facts.length === 0) return total;
        await this.#embedFacts(facts.map((f) => f.id));
        total += facts.length;
      }
    });
  }

  /** Finds the facts most relevant to a query, fused from text, episode, graph and vector search. */
  async recall(scope: string, query: string, options: RecallOptions = {}): Promise<RecallResult> {
    const now = this.#clock();
    const limit = options.limit ?? 12;
    const tokenBudget = options.tokenBudget ?? 1500;
    const filter = this.#filter(scope, options);
    const fts = toFtsQuery(query);
    const channels: Array<{ ids: number[]; weight: number }> = [];
    let episodeIds: number[] = [];

    if (fts) {
      channels.push({ ids: this.store.searchFacts(filter, fts, 50), weight: 1 });
      episodeIds = this.store.searchEpisodes(scope, fts, filter.minTrust, 15);
      channels.push({ ids: this.store.factsFromEpisodes(filter, episodeIds), weight: 0.7 });
      const seeds = this.store.searchEntities(scope, fts, 8);
      const hood = this.store.neighborhood(filter, seeds, options.hops ?? 1);
      if (hood.size) {
        const byDistance = [...hood].sort((a, b) => a[1] - b[1]).map(([id]) => id);
        const graphFacts = this.store.factsAbout(filter, byDistance, 60);
        const distance = (f: Fact) =>
          Math.min(hood.get(f.subjectId) ?? 99, f.objectId === null ? 99 : hood.get(f.objectId) ?? 99);
        graphFacts.sort((a, b) => distance(a) - distance(b) || b.importance - a.importance);
        channels.push({ ids: graphFacts.map((f) => f.id), weight: 0.8 });
      }
    }
    if (this.#embedder) {
      const qv = this.#embedder.embedQuery
        ? await this.#embedder.embedQuery(query)
        : (await this.#embedder.embed([query]))[0];
      const ranked = this.store.factVectors(filter, this.#embedder.model)
        .map(({ id, vector }) => ({ id, score: cosine(qv, vector) }))
        .filter((x) => x.score > 0.2)
        .sort((a, b) => b.score - a.score)
        .slice(0, 50);
      channels.push({ ids: ranked.map((x) => x.id), weight: 1 });
    }

    const fused = reciprocalRankFusion(channels);
    const facts = this.store.getFacts([...fused.keys()]);
    const names = this.#names(facts);
    const candidates: Candidate[] = [];
    const scored = new Map<number, ScoredFact>();
    for (const fact of facts) {
      const age = now - (fact.validAt ?? fact.createdAt);
      const recency = fact.pinned ? 1 : recencyFactor(age, this.#halfLifeDays);
      const score = fused.get(fact.id)! * recency * importanceFactor(fact.importance);
      const sf: ScoredFact = {
        ...fact,
        score,
        subjectName: names.get(fact.subjectId) ?? "?",
        objectName: fact.objectId === null ? null : names.get(fact.objectId) ?? null,
      };
      scored.set(fact.id, sf);
      candidates.push({ id: fact.id, score, text: fact.text, tokens: this.#tokens(renderFact(sf)) });
    }

    const maxEpisodes = options.maxEpisodes ?? 2;
    const episodeBudget = maxEpisodes > 0 ? Math.floor(tokenBudget * 0.3) : 0;
    const picked = selectDiverse(candidates, { limit, tokenBudget: tokenBudget - episodeBudget });
    const resultFacts = picked.map((c) => scored.get(c.id)!);
    let tokens = picked.reduce((sum, c) => sum + c.tokens, 0);

    const episodes: Episode[] = [];
    let episodeTokens = 0;
    for (const episode of this.store.getEpisodes(episodeIds.slice(0, 10))) {
      if (episodes.length >= maxEpisodes) break;
      const cost = this.#tokens(renderEpisode(episode));
      if (episodeTokens + cost > episodeBudget) continue;
      episodes.push(episode);
      episodeTokens += cost;
    }
    tokens += episodeTokens;

    if (options.track ?? true) {
      this.store.touchFacts(resultFacts.map((f) => f.id), now);
      this.store.logRecall(scope, query, resultFacts.map((f) => f.id), now);
    }
    return { query, facts: resultFacts, episodes, tokens };
  }

  #filter(scope: string, o: { asOf?: number; includeHistory?: boolean; minTrust?: Trust }): FactFilter {
    return {
      scope,
      now: this.#clock(),
      asOf: o.asOf,
      includeHistory: o.includeHistory,
      minTrust: o.minTrust ?? "tool",
    };
  }

  #names(facts: readonly Fact[]): Map<number, string> {
    const ids = new Set<number>();
    for (const f of facts) {
      ids.add(f.subjectId);
      if (f.objectId !== null) ids.add(f.objectId);
    }
    return new Map(this.store.getEntities([...ids]).map((e) => [e.id, e.name]));
  }

  #requireLlm(): Llm {
    if (!this.#llm) throw new Error("this operation needs an llm in MemoryOptions");
    return this.#llm;
  }

  /** Calls the model, reusing a cached reply for an identical request. Only accepted replies are cached. */
  async #complete<T>(
    llm: Llm,
    system: string,
    prompt: string,
    maxTokens: number,
    accept: (reply: string) => T,
  ): Promise<T> {
    const hash = await sha256(`${system}\u0000${prompt}\u0000${maxTokens}`);
    if (this.#cacheLlm) {
      const cached = this.store.cachedReply(hash);
      if (cached !== null) return accept(cached);
    }
    const reply = await llm.complete({ system, prompt, maxTokens });
    const value = accept(reply);
    if (this.#cacheLlm) this.store.cacheReply(hash, reply, this.#clock());
    return value;
  }

  #nextBatch(scope: string): Episode[] {
    const pending = this.store.pendingEpisodes(scope, this.#maxAttempts, 200);
    const batch: Episode[] = [];
    let tokens = 0;
    for (const episode of pending) {
      const cost = this.#tokens(episode.content);
      if (batch.length > 0 && tokens + cost > this.#batchTokens) break;
      batch.push(episode);
      tokens += cost;
    }
    return batch;
  }

  /** Returns ids of newly inserted facts, or null if the model never produced usable output. */
  async #extractBatch(
    llm: Llm,
    scope: string,
    batch: Episode[],
    report: ExtractReport,
    userName: string | undefined,
  ): Promise<number[] | null> {
    const filter = this.#filter(scope, { minTrust: "untrusted" });
    const text = batch.map((e) => e.content).join("\n");
    const fts = toFtsQuery(text.slice(0, 4000));
    const knownIds = fts ? this.store.searchEntities(scope, fts, 30) : [];
    const userId = userName ? this.store.findEntityByName(scope, userName) : null;
    if (userId !== null && !knownIds.includes(userId)) knownIds.unshift(userId);
    const knownEntities = this.store.getEntities(knownIds).map((e) => e.name);
    if (userName && userId === null) knownEntities.unshift(userName);
    // Candidates the new episodes might restate or contradict. Core facts are always included,
    // because "I moved" names neither the user nor the old city.
    const related = new Map<number, Fact>();
    for (const f of this.store.factsAbout(filter, knownIds, 40)) related.set(f.id, f);
    if (fts) { for (const f of this.store.getFacts(this.store.searchFacts(filter, fts, 20))) related.set(f.id, f); }
    for (const f of this.store.profileFacts(filter, 20)) related.set(f.id, f);
    const existing = [...related.values()];
    const labels = new Map(existing.map((f, i) => [`F${i + 1}`, f]));
    const existingLines: ExistingFactLine[] = existing.map((f, i) => ({
      label: `F${i + 1}`,
      text: f.text,
      validAt: f.validAt,
    }));
    const prompt = extractionPrompt({
      userName,
      episodes: batch,
      knownEntities,
      existingFacts: existingLines,
      informationUnits: findInformationUnits(text),
    });
    const maxTokens = 4000;

    let extraction: Extraction | null = null;
    for (const attempt of [prompt, `${prompt}\n\n${RETRY_NOTE}`]) {
      try {
        extraction = await this.#complete(
          llm,
          this.#extractionSystem,
          attempt,
          maxTokens,
          (reply) => parseExtraction(reply, batch.length),
        );
        break;
      } catch (e) {
        if (e instanceof ExtractionFormatError) continue;
        // Server errors (context exceeded, timeouts) count as an attempt, so a batch that can
        // never succeed is eventually skipped instead of blocking every later extract() call.
        this.store.recordAttempt(batch.map((ep) => ep.id));
        throw e;
      }
    }
    if (!extraction) {
      this.store.recordAttempt(batch.map((e) => e.id));
      return null;
    }
    report.rejected.push(...extraction.rejected);
    const result = extraction;
    return this.store.transaction(() => this.#apply(scope, batch, result, labels, report));
  }

  #apply(
    scope: string,
    batch: Episode[],
    extraction: Extraction,
    labels: Map<string, Fact>,
    report: ExtractReport,
  ): number[] {
    // The model call took a while: if the scope was purged (or the episodes deleted) meanwhile,
    // nothing may be written back, and stale ids must not touch rows that now belong to others.
    const live = this.store.getEpisodes(batch.map((e) => e.id)).filter((e) => e.scope === scope);
    if (live.length !== batch.length) return [];
    const now = this.#clock();
    const candidates = this.store.entityCandidates(scope);
    const resolve = (name: string, type: string | null): number => {
      const id = resolveName(name, candidates);
      if (id !== null) {
        if (type) this.store.fillEntityType(id, type, now);
        return id;
      }
      const created = this.store.insertEntity(scope, name, type, now);
      candidates.push({ id: created, forms: [normalizeName(name)] });
      return created;
    };
    for (const entity of extraction.entities) {
      if (!normalizeName(entity.name)) continue;
      const id = resolve(entity.name, entity.type);
      for (const alias of entity.aliases) {
        if (this.store.addAlias(id, alias)) addForm(candidates, id, normalizeName(alias));
      }
    }

    const inserted: number[] = [];
    for (const fact of extraction.facts) {
      const cited = fact.episodes.length ? fact.episodes.map((i) => batch[i]) : batch;
      if (!isGrounded(fact.quote, cited.map((e) => e.content))) {
        report.rejected.push(`ungrounded quote: ${fact.quote.slice(0, 80)}`);
        continue;
      }
      const sources = fact.episodes.length ? cited : batch.filter((e) => isGrounded(fact.quote, [e.content]));
      if (!normalizeName(fact.subject)) {
        report.rejected.push(`fact without usable subject: ${fact.text.slice(0, 80)}`);
        continue;
      }
      const subjectId = resolve(fact.subject, null);
      const objectId = fact.object && normalizeName(fact.object) ? resolve(fact.object, null) : null;
      const predicate = normalizePredicate(fact.predicate) || "related_to";
      const trust = weakestTrust(sources.map((e) => e.trust));
      const observedAt = Math.max(...sources.map((e) => e.observedAt));

      const duplicate = this.#findDuplicate(scope, fact, subjectId, objectId, predicate, labels);
      if (duplicate) {
        for (const e of sources) this.store.linkFactEpisode(duplicate.id, e.id, fact.quote);
        this.store.raiseImportance(duplicate.id, fact.importance);
        report.duplicates++;
        continue;
      }

      const factId = this.store.insertFact({
        scope,
        subjectId,
        predicate,
        objectId,
        value: fact.value,
        text: fact.text,
        positive: fact.positive,
        importance: fact.importance,
        trust,
        pinned: false,
        kind: "fact",
        validAt: fact.validAt,
        invalidAt: fact.invalidAt,
      }, now);
      for (const e of sources) this.store.linkFactEpisode(factId, e.id, fact.quote);
      inserted.push(factId);
      report.added++;

      const targets = new Set<number>();
      for (const label of fact.replaces) {
        const old = labels.get(label);
        if (old) targets.add(old.id);
      }
      if (this.#singleValued.has(predicate) && fact.positive) {
        for (const other of this.store.factsAbout(this.#filter(scope, { minTrust: "untrusted" }), [subjectId], 200)) {
          if (other.id !== factId && other.subjectId === subjectId && other.predicate === predicate && other.positive) {
            targets.add(other.id);
          }
        }
      }
      for (const targetId of targets) {
        const current = this.store.getFact(targetId);
        if (!current || current.scope !== scope || current.expiredAt !== null || current.id === factId) continue;
        // Only facts about the same subject can be retired, and never by less trusted evidence.
        if (current.subjectId !== subjectId || TRUST_RANK[trust] > TRUST_RANK[current.trust]) continue;
        const action = resolveSupersede(current, { validAt: fact.validAt, invalidAt: fact.invalidAt }, observedAt);
        if (action.kind === "expire_old") {
          this.store.expireFact(current.id, now, action.oldInvalidAt, factId);
          report.superseded++;
        } else if (action.kind === "bound_new") {
          this.store.closeFact(factId, action.newInvalidAt);
        }
      }
    }
    this.store.markExtracted(batch.map((e) => e.id));
    return inserted;
  }

  #findDuplicate(
    scope: string,
    fact: ExtractedFact,
    subjectId: number,
    objectId: number | null,
    predicate: string,
    labels: Map<string, Fact>,
  ): Fact | null {
    const labelled = fact.duplicateOf ? labels.get(fact.duplicateOf) : undefined;
    if (labelled && labelled.subjectId === subjectId && labelled.positive === fact.positive) {
      const current = this.store.getFact(labelled.id);
      if (current && current.scope === scope && current.expiredAt === null) return current;
    }
    const same = this.store.factsAbout(this.#filter(scope, { minTrust: "untrusted" }), [subjectId], 200).find((f) =>
      f.subjectId === subjectId &&
      f.predicate === predicate &&
      f.objectId === objectId &&
      f.positive === fact.positive &&
      normalizeName(f.value ?? "") === normalizeName(fact.value ?? "") &&
      (objectId !== null || f.value !== null || normalizeName(f.text) === normalizeName(fact.text))
    );
    return same ?? null;
  }

  async #embedFacts(ids: readonly number[]): Promise<void> {
    if (!this.#embedder || ids.length === 0) return;
    const facts = this.store.getFacts(ids);
    const vectors = await this.#embedder.embed(facts.map((f) => f.text));
    if (vectors.length !== facts.length) throw new Error("embedder returned the wrong number of vectors");
    for (let i = 0; i < facts.length; i++) {
      if (vectors[i].length !== this.#embedder.dimensions) {
        throw new Error(`embedder returned ${vectors[i].length} dimensions, expected ${this.#embedder.dimensions}`);
      }
      this.store.putEmbedding("fact", facts[i].id, this.#embedder.model, vectors[i]);
    }
  }

  #entityId(scope: string, name: string, type: string | null, now: number): number {
    return this.store.findEntityByName(scope, name) ?? this.store.insertEntity(scope, name, type, now);
  }
}

function addForm(candidates: NameCandidate[], id: number, form: string): void {
  const i = candidates.findIndex((c) => c.id === id);
  if (i >= 0) candidates[i] = { id, forms: [...candidates[i].forms, form] };
}

function clampImportance(n: number): number {
  return Math.min(5, Math.max(1, Math.round(n)));
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** One line per fact with its validity period and source trust, ready for a prompt. */
export function renderFact(f: ScoredFact | Fact): string {
  const period = [
    f.validAt !== null ? `${f.validAt > f.createdAt ? "starting" : "since"} ${formatDay(f.validAt)}` : "",
    f.invalidAt !== null ? `until ${formatDay(f.invalidAt)}` : "",
  ].filter(Boolean).join(", ");
  const meta = [period, `noted ${formatDay(f.createdAt)}`, f.trust !== "user" ? `source: ${f.trust}` : ""]
    .filter(Boolean)
    .join("; ");
  return `- ${f.text} (${meta})`;
}

/** One line for a raw episode, with its date and role, truncated to maxChars. */
export function renderEpisode(e: Episode, maxChars = 600): string {
  const body = e.content.length > maxChars ? `${e.content.slice(0, maxChars)}...` : e.content;
  return `[${formatDay(e.observedAt)} ${e.role}] ${body}`;
}

/** Formats a recall result as a compact memory block for a system prompt. */
export function formatRecall(result: RecallResult): string {
  const parts: string[] = [];
  if (result.facts.length) parts.push("Relevant memories:\n" + result.facts.map(renderFact).join("\n"));
  if (result.episodes.length) {
    parts.push("Related past messages:\n" + result.episodes.map((e) => renderEpisode(e)).join("\n"));
  }
  return parts.join("\n\n");
}
