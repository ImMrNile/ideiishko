// FILE: providerModelVisibility.ts
// Purpose: Shared per-instance model visibility for Settings, coding picker and media Workflow.
// Layer: Provider model settings helpers

import type { ProviderInstanceId } from "@iishko/contracts";
import type { AppSettings } from "~/appSettings";

export function disabledModelIdsForInstance(
  settings: AppSettings,
  instanceId: ProviderInstanceId,
): ReadonlySet<string> {
  const config = settings.providerInstances[instanceId]?.config;
  if (!config || typeof config !== "object" || Array.isArray(config)) return new Set();
  const disabled = (config as Record<string, unknown>).disabledModels;
  return new Set(
    Array.isArray(disabled) ? disabled.filter((id): id is string => typeof id === "string") : [],
  );
}

export function patchInstanceDisabledModels(
  settings: AppSettings,
  instanceId: ProviderInstanceId,
  disabled: ReadonlySet<string>,
): Partial<AppSettings> {
  const existing = settings.providerInstances[instanceId];
  if (!existing) return {};
  const existingConfig =
    existing.config && typeof existing.config === "object" && !Array.isArray(existing.config)
      ? existing.config
      : {};
  return {
    providerInstances: {
      ...settings.providerInstances,
      [instanceId]: {
        ...existing,
        config: {
          ...existingConfig,
          disabledModels: [...disabled].sort(),
        },
      },
    },
  };
}
