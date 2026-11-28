import type { ProviderCheckModelResult } from "@iishko/contracts";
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

export function getModelHealthTone(sample?: ModelHealthSample): ModelHealthTone {
  if (sample?.status === "succeeded") return sample.elapsedMs >= 8_000 ? "slow" : "healthy";
  if (sample?.status === "rateLimited") return "slow";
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
  record: (key: string, result: ProviderCheckModelResult) => void;
}>()(
  persist(
    (set) => ({
      results: {},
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
    { name: "iishko-model-health", partialize: ({ results }) => ({ results }) },
  ),
);
