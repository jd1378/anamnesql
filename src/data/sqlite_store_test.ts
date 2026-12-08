import { assert, assertEquals, assertStringIncludes, assertThrows } from "@std/assert";
import { DatabaseSync } from "node:sqlite";
import { type FactFilter, type NewFact, SqliteStore } from "./sqlite_store.ts";
import { migrate, SCHEMA_VERSION } from "./schema.ts";

const NOW = Date.UTC(2026, 11, 8);

function setup() {
  const store = new SqliteStore(new DatabaseSync(":memory:"));
  const javad = store.insertEntity("u1", "Javad", "person", NOW);
  const deno = store.insertEntity("u1", "Deno", "thing", NOW);
  const node = store.insertEntity("u1", "Node", "thing", NOW);
  return { store, javad, deno, node };
}

function fact(over: Partial<NewFact> & Pick<NewFact, "subjectId" | "text">): NewFact {
  return {
    scope: "u1",
    predicate: "likes",
    objectId: null,
    value: null,
    positive: true,
    importance: 3,
    trust: "user",
    pinned: false,
    kind: "fact",
    validAt: null,
    invalidAt: null,
    ...over,
  };
}

const filter = (over: Partial<FactFilter> = {}): FactFilter => ({ scope: "u1", now: NOW, minTrust: "tool", ...over });

Deno.test("migrate is idempotent and records the version", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  migrate(db);
  assertEquals((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, SCHEMA_VERSION);
});

Deno.test("migrate refuses a database from a newer library", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA user_version = 999");
  assertThrows(() => migrate(db), Error, "newer");
});

Deno.test("episodes round-trip and pending ones respect attempts", () => {
  const { store } = setup();
  const id = store.insertEpisode({
    scope: "u1",
    role: "user",
    content: "hi",
    observedAt: 1,
    trust: "user",
    source: null,
  }, NOW);
  assertEquals(store.getEpisodes([id])[0].content, "hi");
  assertEquals(store.pendingEpisodes("u1", 2, 10).length, 1);
  store.recordAttempt([id]);
  store.recordAttempt([id]);
  assertEquals(store.pendingEpisodes("u1", 2, 10).length, 0);
  assertEquals(store.pendingEpisodes("u1", 3, 10).length, 1);
  store.markExtracted([id]);
  assertEquals(store.pendingEpisodes("u1", 3, 10).length, 0);
});

Deno.test("entity names are unique per scope after normalization", () => {
  const { store } = setup();
  assertThrows(() => store.insertEntity("u1", " javad ", null, NOW));
  store.insertEntity("u2", "Javad", null, NOW);
});

Deno.test("aliases resolve and are searchable, own name is not an alias", () => {
  const { store, javad } = setup();
  assert(store.addAlias(javad, "JD"));
  assert(!store.addAlias(javad, "JD"));
  assert(!store.addAlias(javad, "javad"));
  assert(!store.addAlias(javad, "!!!"));
  assertEquals(store.findEntityByName("u1", "jd"), javad);
  assertEquals(store.findEntityByName("u2", "jd"), null);
  assertEquals(store.searchEntities("u1", '"jd"', 5), [javad]);
  const candidate = store.entityCandidates("u1").find((c) => c.id === javad)!;
  assertEquals([...candidate.forms].sort(), ["javad", "jd"]);
});

Deno.test("fillEntityType only fills a missing type", () => {
  const { store, javad } = setup();
  const x = store.insertEntity("u1", "Toronto", null, NOW);
  store.fillEntityType(x, "place", NOW);
  store.fillEntityType(javad, "robot", NOW);
  assertEquals(store.getEntities([x])[0].type, "place");
  assertEquals(store.getEntities([javad])[0].type, "person");
});

Deno.test("facts are searchable by FTS with porter stemming", () => {
  const { store, javad, deno } = setup();
  const id = store.insertFact(
    fact({ subjectId: javad, objectId: deno, text: "Javad prefers Deno for scripting" }),
    NOW,
  );
  assertEquals(store.searchFacts(filter(), '"prefer"', 10), [id]);
  assertEquals(store.searchFacts(filter(), '"scripts"', 10), [id]);
  assertEquals(store.searchFacts(filter({ scope: "u2" }), '"deno"', 10), []);
});

Deno.test("expired and ended facts are hidden unless history is requested", () => {
  const { store, javad } = setup();
  const old = store.insertFact(fact({ subjectId: javad, text: "Javad lives in Tehran" }), NOW);
  const ended = store.insertFact(fact({ subjectId: javad, text: "Javad worked at Acme", invalidAt: NOW - 1 }), NOW);
  store.expireFact(old, NOW, NOW - 10, null);
  assertEquals(store.searchFacts(filter(), '"tehran"', 10), []);
  assertEquals(store.searchFacts(filter(), '"acme"', 10), []);
  assertEquals(
    store.searchFacts(filter({ includeHistory: true }), '"tehran" OR "acme"', 10).sort(),
    [old, ended].sort(),
  );
  assertEquals(store.getFact(old)!.invalidAt, NOW - 10);
});

Deno.test("asOf evaluates validity at a past moment", () => {
  const { store, javad } = setup();
  const id = store.insertFact(
    fact({ subjectId: javad, text: "Javad worked at Acme", validAt: 100, invalidAt: 200 }),
    NOW,
  );
  assertEquals(store.searchFacts(filter({ asOf: 150 }), '"acme"', 10), [id]);
  assertEquals(store.searchFacts(filter({ asOf: 250 }), '"acme"', 10), []);
});

Deno.test("trust filter excludes less trusted facts", () => {
  const { store, javad } = setup();
  store.insertFact(fact({ subjectId: javad, text: "web says Javad is a pirate", trust: "untrusted" }), NOW);
  assertEquals(store.searchFacts(filter({ minTrust: "tool" }), '"pirate"', 10), []);
  assertEquals(store.searchFacts(filter({ minTrust: "untrusted" }), '"pirate"', 10).length, 1);
});

Deno.test("expireFact does not re-expire an already expired fact", () => {
  const { store, javad } = setup();
  const id = store.insertFact(fact({ subjectId: javad, text: "x fact" }), NOW);
  store.expireFact(id, 5, null, null);
  store.expireFact(id, 9, null, null);
  assertEquals(store.getFact(id)!.expiredAt, 5);
});

Deno.test("factsAbout finds facts by subject or object", () => {
  const { store, javad, deno, node } = setup();
  const a = store.insertFact(fact({ subjectId: javad, objectId: deno, text: "Javad likes Deno" }), NOW);
  const b = store.insertFact(fact({ subjectId: deno, objectId: node, text: "Deno is compatible with Node" }), NOW);
  assertEquals(store.factsAbout(filter(), [deno], 10).map((f) => f.id).sort(), [a, b]);
  assertEquals(store.factsAbout(filter(), [], 10), []);
});

Deno.test("neighborhood walks edges both ways up to the hop limit", () => {
  const { store, javad, deno, node } = setup();
  store.insertFact(fact({ subjectId: javad, objectId: deno, text: "Javad likes Deno" }), NOW);
  store.insertFact(fact({ subjectId: deno, objectId: node, text: "Deno runs Node packages" }), NOW);
  const one = store.neighborhood(filter(), [javad], 1);
  assertEquals(one.get(javad), 0);
  assertEquals(one.get(deno), 1);
  assertEquals(one.has(node), false);
  const two = store.neighborhood(filter(), [node], 2);
  assertEquals(two.get(javad), 2);
});

Deno.test("neighborhood ignores expired edges and handles cycles", () => {
  const { store, javad, deno } = setup();
  const e = store.insertFact(fact({ subjectId: javad, objectId: deno, text: "a" }), NOW);
  store.insertFact(fact({ subjectId: deno, objectId: javad, text: "b" }), NOW);
  assertEquals(store.neighborhood(filter(), [javad], 5).get(deno), 1);
  store.expireFact(e, NOW, null, null);
  assertEquals(store.neighborhood(filter(), [javad], 5).get(deno), 1);
});

Deno.test("deleteEpisode removes facts that lose their only source", () => {
  const { store, javad } = setup();
  const ep1 = store.insertEpisode({
    scope: "u1",
    role: "user",
    content: "a",
    observedAt: 1,
    trust: "user",
    source: null,
  }, NOW);
  const ep2 = store.insertEpisode({
    scope: "u1",
    role: "user",
    content: "b",
    observedAt: 1,
    trust: "user",
    source: null,
  }, NOW);
  const solo = store.insertFact(fact({ subjectId: javad, text: "solo" }), NOW);
  const shared = store.insertFact(fact({ subjectId: javad, text: "shared" }), NOW);
  store.linkFactEpisode(solo, ep1, "a");
  store.linkFactEpisode(shared, ep1, "a");
  store.linkFactEpisode(shared, ep2, "b");
  store.deleteEpisode(ep1);
  assertEquals(store.getFact(solo), null);
  assertEquals(store.factEpisodeIds(shared), [ep2]);
  assertEquals(store.searchEpisodes("u1", '"a"', "untrusted", 5), []);
});

Deno.test("factsFromEpisodes keeps episode order and dedupes", () => {
  const { store, javad } = setup();
  const e1 = store.insertEpisode({
    scope: "u1",
    role: "user",
    content: "x",
    observedAt: 1,
    trust: "user",
    source: null,
  }, NOW);
  const e2 = store.insertEpisode({
    scope: "u1",
    role: "user",
    content: "y",
    observedAt: 1,
    trust: "user",
    source: null,
  }, NOW);
  const f1 = store.insertFact(fact({ subjectId: javad, text: "one" }), NOW);
  const f2 = store.insertFact(fact({ subjectId: javad, text: "two" }), NOW);
  store.linkFactEpisode(f1, e1, null);
  store.linkFactEpisode(f2, e2, null);
  store.linkFactEpisode(f2, e1, null);
  assertEquals(store.factsFromEpisodes(filter(), [e2, e1]), [f2, f1]);
});

Deno.test("embeddings round-trip and are filtered by model", () => {
  const { store, javad } = setup();
  const id = store.insertFact(fact({ subjectId: javad, text: "v" }), NOW);
  store.putEmbedding("fact", id, "m1", new Float32Array([0.5, -1]));
  assertEquals([...store.factVectors(filter(), "m1")[0].vector], [0.5, -1]);
  assertEquals(store.factVectors(filter(), "m2"), []);
  assertEquals(store.factsMissingEmbedding("u1", "m1", 10), []);
  assertEquals(store.factsMissingEmbedding("u1", "m2", 10).length, 1);
});

Deno.test("profile, cache and recall log round-trip", () => {
  const { store } = setup();
  assertEquals(store.getProfile("u1"), null);
  store.setProfile("u1", "likes tea", 1);
  store.setProfile("u1", "likes coffee", 2);
  assertEquals(store.getProfile("u1"), { content: "likes coffee", updatedAt: 2 });
  assertEquals(store.cachedReply("h"), null);
  store.cacheReply("h", "r", 1);
  assertEquals(store.cachedReply("h"), "r");
  store.logRecall("u1", "q", [1, 2], 5);
  store.pruneRecallLog(10);
  assertEquals((store.db.prepare("SELECT COUNT(*) AS n FROM recall_log").get() as { n: number }).n, 0);
});

Deno.test("transaction rolls back on error", () => {
  const { store, javad } = setup();
  assertThrows(() =>
    store.transaction(() => {
      store.insertFact(fact({ subjectId: javad, text: "rolled back" }), NOW);
      throw new Error("boom");
    })
  );
  assertEquals(store.searchFacts(filter(), '"rolled"', 5), []);
});

Deno.test("listFacts filters by kind and paginates", () => {
  const { store, javad } = setup();
  store.insertFact(fact({ subjectId: javad, text: "n1", kind: "note" }), NOW);
  store.insertFact(fact({ subjectId: javad, text: "f1" }), NOW + 1);
  store.insertFact(fact({ subjectId: javad, text: "n2", kind: "note" }), NOW + 2);
  assertEquals(store.listFacts(filter(), { kind: "note", limit: 10, offset: 0 }).map((f) => f.text), ["n2", "n1"]);
  assertEquals(store.listFacts(filter(), { limit: 1, offset: 1 }).map((f) => f.text), ["f1"]);
});

Deno.test("profileFacts ranks pinned then important", () => {
  const { store, javad } = setup();
  store.insertFact(fact({ subjectId: javad, text: "trivia", importance: 1 }), NOW);
  store.insertFact(fact({ subjectId: javad, text: "core", importance: 5 }), NOW);
  const pinned = store.insertFact(fact({ subjectId: javad, text: "pinned", importance: 2 }), NOW);
  store.setPinned(pinned, true);
  assertEquals(store.profileFacts(filter(), 3).map((f) => f.text), ["pinned", "core", "trivia"]);
});

Deno.test("a v1 database is upgraded to ids that are never reused, keeping its data", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  // Recreate the old v1 shape: plain INTEGER PRIMARY KEY.
  db.exec("PRAGMA foreign_keys = OFF");
  for (const t of ["episodes", "entities", "facts", "recall_log"]) {
    const sql = (db.prepare("SELECT sql FROM sqlite_master WHERE name = ?").get(t) as { sql: string }).sql;
    const extras = db.prepare(
      "SELECT sql FROM sqlite_master WHERE tbl_name = ? AND type IN ('index','trigger') AND sql IS NOT NULL",
    ).all(t) as Array<{ sql: string }>;
    db.exec(`DROP TABLE ${t}`);
    db.exec(sql.replace(" AUTOINCREMENT", ""));
    for (const e of extras) db.exec(e.sql);
  }
  db.exec("PRAGMA user_version = 1");
  db.exec(
    "INSERT INTO episodes (scope, role, content, trust, observed_at, created_at) VALUES ('u', 'user', 'hello world', 'user', 0, 0)",
  );
  migrate(db);
  assertEquals((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, SCHEMA_VERSION);
  assertStringIncludes(
    (db.prepare("SELECT sql FROM sqlite_master WHERE name = 'episodes'").get() as { sql: string }).sql,
    "AUTOINCREMENT",
  );
  assertEquals(
    (db.prepare("SELECT COUNT(*) AS n FROM episodes_fts WHERE episodes_fts MATCH 'hello'").get() as { n: number }).n,
    1,
  );
});
