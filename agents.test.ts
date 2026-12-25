import { expect, test } from "bun:test";
import { accounting } from "./agents";

test("handoffs and retries count once, even when usage arrives late", () => {
  const store = accounting(":memory:");
  const run = ["run", "codex", "a".repeat(64), 90, "completed", 22, 2];
  const turn = ["turn", "codex", "b".repeat(64), 89];
  const missing = [...turn, null, null, null, "unavailable"];
  const full = [...turn, 100, 20, 60, "complete"];
  store.ingest([run, missing], 100);
  expect(store.summary(0, 100)[0]).toMatchObject({ input: null, complete: 0 });
  store.ingest([run, full], 100);
  store.ingest([full, missing, run], 100);
  expect(store.summary(0, 100)).toEqual([
    {
      agent: "codex",
      runs: 1,
      turns: 1,
      failed: 0,
      complete: 1,
      input: 100,
      cached: 60,
      output: 20,
      duration: 22,
      wait: 2,
    },
  ]);
  expect(store.summary(89, 100)[0]).toMatchObject({ runs: 1, turns: null });
  store.prune(91);
  expect(store.summary(0, 100)).toEqual([]);
});
