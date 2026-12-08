import { assert, assertEquals } from "@std/assert";
import { formatDay, isValidAt, parseModelDate, resolveSupersede } from "./temporal.ts";

const d = (s: string) => Date.parse(s);

Deno.test("a newer contradicting fact expires the old one at its start", () => {
  const action = resolveSupersede(
    { validAt: d("2024-01-01"), invalidAt: null },
    { validAt: d("2026-06-01"), invalidAt: null },
    d("2026-12-01"),
  );
  assertEquals(action, { kind: "expire_old", oldInvalidAt: d("2026-06-01") });
});

Deno.test("without an explicit start, the observation time is used", () => {
  const action = resolveSupersede(
    { validAt: null, invalidAt: null },
    { validAt: null, invalidAt: null },
    d("2026-12-01"),
  );
  assertEquals(action, { kind: "expire_old", oldInvalidAt: d("2026-12-01") });
});

Deno.test("a fact about an earlier period is bounded instead of expiring the current one", () => {
  const action = resolveSupersede(
    { validAt: d("2025-01-01"), invalidAt: null },
    { validAt: d("2020-01-01"), invalidAt: null },
    d("2026-12-01"),
  );
  assertEquals(action, { kind: "bound_new", newInvalidAt: d("2025-01-01") });
});

Deno.test("an old fact that already ended is not touched", () => {
  const action = resolveSupersede(
    { validAt: d("2020-01-01"), invalidAt: d("2021-01-01") },
    { validAt: d("2026-01-01"), invalidAt: null },
    d("2026-12-01"),
  );
  assertEquals(action, { kind: "none" });
});

Deno.test("a new fact that ended before the old one started is not a conflict", () => {
  const action = resolveSupersede(
    { validAt: d("2025-01-01"), invalidAt: null },
    { validAt: d("2019-01-01"), invalidAt: d("2020-01-01") },
    d("2026-12-01"),
  );
  assertEquals(action, { kind: "none" });
});

Deno.test("isValidAt respects open and closed bounds", () => {
  const f = { validAt: d("2024-01-01"), invalidAt: d("2025-01-01") };
  assert(isValidAt(f, d("2024-06-01")));
  assert(!isValidAt(f, d("2023-06-01")));
  assert(!isValidAt(f, d("2025-01-01")));
  assert(isValidAt({ validAt: null, invalidAt: null }, 0));
});

Deno.test("parseModelDate accepts partial and full ISO dates", () => {
  assertEquals(parseModelDate("2026"), d("2026-01-01T00:00:00Z"));
  assertEquals(parseModelDate("2026-03"), d("2026-03-01T00:00:00Z"));
  assertEquals(parseModelDate(" 2026-03-14 "), d("2026-03-14T00:00:00Z"));
  assertEquals(parseModelDate("2026-03-14T10:00:00Z"), d("2026-03-14T10:00:00Z"));
});

Deno.test("parseModelDate rejects vague, invalid and non-string values", () => {
  assertEquals(parseModelDate("last tuesday"), null);
  assertEquals(parseModelDate("2026-13-01"), null);
  assertEquals(parseModelDate("2026-02-30"), null);
  assertEquals(parseModelDate(""), null);
  assertEquals(parseModelDate(null), null);
  assertEquals(parseModelDate(20260101), null);
  assertEquals(parseModelDate("March 2026"), null);
});

Deno.test("formatDay renders UTC day", () => {
  assertEquals(formatDay(d("2026-12-08T23:59:00Z")), "2026-12-08");
});
