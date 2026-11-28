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
  it("starts four checks together and keeps going after one request fails", async () => {
    const targets = Array.from({ length: 6 }, (_, index) => ({
      key: String(index),
      input: {
        instanceId: ProviderInstanceId.makeUnsafe("pi"),
        modelId: String(index),
        kind: "text" as const,
      },
    }));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    checkModel.mockImplementation(async ({ modelId }) => {
      await gate;
      if (modelId === "0") throw new Error("Disconnected");
      return { status: "succeeded", elapsedMs: 20 };
    });
    const run = refreshModelHealth(targets);
    expect(checkModel).toHaveBeenCalledTimes(4);
    expect(useModelHealthStore.getState().activeKeys).toHaveLength(4);
    release();
    await expect(run).rejects.toThrow("Some model checks");
    expect(checkModel).toHaveBeenCalledTimes(6);
    expect(useModelHealthStore.getState().results["5"]?.status).toBe("succeeded");
    expect(useModelHealthStore.getState().activeKeys).toEqual([]);
  });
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
      200, 500, 9_000, 100, 10, 100,
    ]);
    expect(getModelHealthTone(sample("queued", 100))).toBe("slow");
    expect(getModelHealthTone(sample("failed", 100))).toBe("failed");
  });
});
