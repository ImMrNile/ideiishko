import { describe, expect, it } from "vitest";

import { compareModelHealth, getModelHealthTone, type ModelHealthSample } from "./modelHealth";

const sample = (status: ModelHealthSample["status"], elapsedMs: number) => ({
  status,
  elapsedMs,
  checkedAt: 1,
});

describe("model checks", () => {
  it("ranks successful responses by speed, with failed checks last", () => {
    const samples = [
      sample("failed", 100),
      sample("queued", 100),
      sample("succeeded", 9_000),
      sample("rateLimited", 10),
      sample("succeeded", 500),
      sample("succeeded", 200),
    ];
    expect(samples.toSorted(compareModelHealth).map(({ elapsedMs }) => elapsedMs)).toEqual([
      200, 500, 9_000, 10, 100, 100,
    ]);
    expect(getModelHealthTone(sample("queued", 100))).toBe("unknown");
    expect(getModelHealthTone(sample("failed", 100))).toBe("failed");
  });
});
