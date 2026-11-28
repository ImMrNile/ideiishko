import type { ProviderCheckModelInput, ProviderCheckModelResult } from "@iishko/contracts";
import { ensureNativeApi } from "~/nativeApi";
import { create } from "zustand";
import { persist } from "zustand/middleware";

export type ModelHealthSample = ProviderCheckModelResult & {
  checkedAt: number;
  attempts?: number;
  successes?: number;
};
export type ModelHealthTone = "healthy" | "slow" | "unknown" | "failed";
export const modelHealthKey = (instanceId: string, kind: string, modelId: string) =>
  JSON.stringify([instanceId, kind, modelId]);

export const MODEL_HEALTH_INTERVAL = 2 * 60 * 60 * 1000;
export const MODEL_HEALTH_BATCH_LIMIT = 12;
export const MODEL_HEALTH_CONCURRENCY = 4;
export type ModelHealthTarget = { key: string; input: ProviderCheckModelInput };

export function getModelHealthTone(sample?: ModelHealthSample): ModelHealthTone {
  if (sample?.status === "succeeded") return sample.elapsedMs >= 8_000 ? "slow" : "healthy";
  if (
    sample?.status === "rateLimited" ||
    sample?.status === "queued" ||
    sample?.status === "unconfirmed" ||
    (sample?.status === "unknown" && sample.elapsedMs >= 24_000)
  )
    return "slow";
  if (sample?.status === "failed") return "failed";
  return "unknown";
}

export function compareModelHealth(a?: ModelHealthSample, b?: ModelHealthSample): number {
  const order = { healthy: 0, slow: 1, unknown: 2, failed: 3 };
  const rank = order[getModelHealthTone(a)] - order[getModelHealthTone(b)];
  if (rank) return rank;
  if (a?.status === "succeeded") return b?.status === "succeeded" ? a.elapsedMs - b.elapsedMs : -1;
  return b?.status === "succeeded" ? 1 : 0;
}

export const MODEL_HEALTH_DOT: Record<ModelHealthTone, string> = {
  healthy: "bg-emerald-500",
  slow: "bg-orange-400",
  failed: "bg-red-500",
  unknown: "bg-muted-foreground/50",
};

export const useModelHealthStore = create<{
  results: Record<string, ModelHealthSample>;
  autoCheck: boolean;
  lastAutoCheck: number;
  runningKey: string | null;
  activeKeys: readonly string[];
  setAutoCheck: (enabled: boolean) => void;
  record: (key: string, result: ProviderCheckModelResult) => void;
}>()(
  persist(
    (set) => ({
      results: {},
      autoCheck: false,
      lastAutoCheck: 0,
      runningKey: null,
      activeKeys: [],
      setAutoCheck: (autoCheck) => set({ autoCheck }),
      record: (key, result) =>
        set(({ results }) => ({
          results: Object.fromEntries(
            Object.entries({
              ...results,
              [key]: {
                ...result,
                checkedAt: Date.now(),
                attempts:
                  (results[key]?.attempts ?? 0) +
                  (result.status === "succeeded" ||
                  result.status === "failed" ||
                  result.status === "rateLimited"
                    ? 1
                    : 0),
                successes: (results[key]?.successes ?? 0) + (result.status === "succeeded" ? 1 : 0),
              },
            })
              .sort(([, a], [, b]) => b.checkedAt - a.checkedAt)
              .slice(0, 1000),
          ),
        })),
    }),
    {
      name: "iishko-model-health",
      partialize: ({ results, autoCheck, lastAutoCheck }) => ({
        results,
        autoCheck,
        lastAutoCheck,
      }),
    },
  ),
);

export function pickModelHealthTargets(
  targets: readonly ModelHealthTarget[],
  results: Record<string, ModelHealthSample>,
) {
  return [...new Map(targets.map((target) => [target.key, target])).values()]
    .toSorted((a, b) => (results[a.key]?.checkedAt ?? 0) - (results[b.key]?.checkedAt ?? 0))
    .slice(0, MODEL_HEALTH_BATCH_LIMIT);
}

export async function refreshModelHealth(
  targets: readonly ModelHealthTarget[],
  automatic = false,
): Promise<void> {
  const store = useModelHealthStore.getState();
  if (
    store.runningKey !== null ||
    (automatic && (!store.autoCheck || Date.now() - store.lastAutoCheck < MODEL_HEALTH_INTERVAL))
  )
    return;
  const api = ensureNativeApi().provider;
  if (!api.checkModel) throw new Error("Model checks are not supported");
  const batch =
    automatic || targets.length > 1 ? pickModelHealthTargets(targets, store.results) : targets;
  if (!batch.length) return;
  useModelHealthStore.setState({
    runningKey: batch[0]!.key,
    ...(automatic ? { lastAutoCheck: Date.now() } : {}),
  });
  try {
    let next = 0;
    let rejected = false;
    await Promise.all(
      Array.from({ length: Math.min(batch.length, MODEL_HEALTH_CONCURRENCY) }, async () => {
        while (next < batch.length && (!automatic || useModelHealthStore.getState().autoCheck)) {
          const { key, input } = batch[next++]!;
          useModelHealthStore.setState(({ activeKeys }) => ({ activeKeys: [...activeKeys, key] }));
          try {
            store.record(key, await api.checkModel!(input));
          } catch {
            rejected = true;
          } finally {
            useModelHealthStore.setState(({ activeKeys }) => ({
              activeKeys: activeKeys.filter((active) => active !== key),
            }));
          }
        }
      }),
    );
    if (rejected) throw new Error("Some model checks could not be completed");
  } finally {
    useModelHealthStore.setState({ runningKey: null });
  }
}
