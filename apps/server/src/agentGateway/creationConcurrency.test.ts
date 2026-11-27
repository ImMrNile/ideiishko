import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import {
  creationProviderKey,
  groupCreationEntriesByProvider,
  restoreCreationResultOrder,
  runCreationEntriesInParallel,
} from "./creationConcurrency.ts";

const entry = (index: number, provider = "pi", instanceId?: string) => ({
  index,
  target: { provider, ...(instanceId ? { instanceId } : {}) },
});

describe("creation provider concurrency groups", () => {
  it("keeps thirty tasks for one account in one bounded group", () => {
    const entries = Array.from({ length: 30 }, (_, index) => entry(index));
    const groups = groupCreationEntriesByProvider(entries);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toHaveLength(30);
  });

  it("separates accounts of the same provider and different providers", () => {
    const entries = [entry(0, "pi", "work"), entry(1, "pi", "personal"), entry(2, "codex")];
    expect(entries.map(creationProviderKey)).toEqual(["pi:work", "pi:personal", "codex:default"]);
    expect(groupCreationEntriesByProvider(entries)).toEqual([
      [entries[0]],
      [entries[1]],
      [entries[2]],
    ]);
  });

  it("restores the requested order after parallel groups settle", () => {
    expect(
      restoreCreationResultOrder([[entry(2), entry(4)], [entry(0)], [entry(3), entry(1)]]),
    ).toEqual([entry(0), entry(1), entry(2), entry(3), entry(4)]);
  });

  it("runs thirty tasks with at most eight active starts for one provider account", async () => {
    let active = 0;
    let maxActive = 0;
    const entries = Array.from({ length: 30 }, (_, index) => entry(index));
    const results = await Effect.runPromise(
      runCreationEntriesInParallel(entries, (current) =>
        Effect.gen(function* () {
          active += 1;
          maxActive = Math.max(maxActive, active);
          yield* Effect.sleep(1);
          active -= 1;
          return { index: current.index };
        }),
      ),
    );
    expect(maxActive).toBe(8);
    expect(results.map((result) => result.index)).toEqual(
      Array.from({ length: 30 }, (_, index) => index),
    );
  });
});
