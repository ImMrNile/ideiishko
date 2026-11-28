import { afterEach, describe, expect, it, vi } from "vitest";

import { ProviderInstanceId } from "@iishko/contracts";
import {
  compareModelHealth,
  getModelHealthTone,
  MODEL_HEALTH_INTERVAL,
  refreshModelHealth,
  useModelHealthStore,
  type ModelHealthSample,
} from "./modelHealth";

const { checkModel } = vi.hoisted(() => ({ checkModel: vi.fn() }));
vi.mock("~/nativeApi", () => ({ ensureNativeApi: () => ({ provider: { checkModel } }) }));

afterEach(() => {
  useModelHealthStore.setState(useModelHealthStore.getInitialState(), true);
  useModelHealthStore.persist?.clearStorage();
  checkModel.mockReset();
  vi.useRealTimers();
});

const sample = (status: ModelHealthSample["status"], elapsedMs: number) => ({
  status,
  elapsedMs,
  checkedAt: 1,
});

describe("model checks", () => {
  it("permits manual checks with automation off and throttles automatic passes to two hours", async () => {
    vi.useFakeTimers();
    const targets = [
      {
        key: "text-model",
        input: {
          instanceId: ProviderInstanceId.makeUnsafe("pi"),
          modelId: "example",
          kind: "text" as const,
        },
      },
    ];
    checkModel.mockResolvedValue({ status: "succeeded", elapsedMs: 250 });
    await refreshModelHealth(targets, true);
    expect(checkModel).not.toHaveBeenCalled();
    await refreshModelHealth(targets);
    useModelHealthStore.getState().setAutoCheck(true);
    await refreshModelHealth(targets, true);
    await vi.advanceTimersByTimeAsync(MODEL_HEALTH_INTERVAL - 1);
    await refreshModelHealth(targets, true);
    expect(checkModel).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    await refreshModelHealth(targets, true);
    expect(checkModel).toHaveBeenCalledTimes(3);
    expect(useModelHealthStore.getState().results["text-model"]?.elapsedMs).toBe(250);
  });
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
