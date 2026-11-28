import { useQuery } from "@tanstack/react-query";
import { useEffect, useEffectEvent } from "react";
import { getProviderInstanceOptions, useAppSettings } from "~/appSettings";
import { useProviderModelCatalog } from "~/hooks/useProviderModelCatalog";
import { modelHealthKey, refreshModelHealth, useModelHealthStore } from "~/lib/modelHealth";
import { disabledModelIdsForInstance } from "~/lib/providerModelVisibility";
import { serverConfigQueryOptions } from "~/lib/serverReactQuery";

export function ModelHealthScheduler() {
  const enabled = useModelHealthStore((store) => store.autoCheck);
  return enabled ? <EnabledModelHealthScheduler /> : null;
}

function EnabledModelHealthScheduler() {
  const { settings } = useAppSettings();
  const config = useQuery(serverConfigQueryOptions());
  const { runtimeModelsByProviderInstance } = useProviderModelCatalog({
    selectedProvider: "pi",
    discoveryEnabled: true,
    observeInstanceDiscovery: true,
    cwd: config.data?.cwd ?? null,
  });
  const tick = useEffectEvent(() => {
    if (!navigator.onLine) return;
    const targets = getProviderInstanceOptions(settings).flatMap(({ instanceId, enabled }) => {
      if (!enabled) return [];
      const disabled = disabledModelIdsForInstance(settings, instanceId);
      return (runtimeModelsByProviderInstance[instanceId] ?? [])
        .filter((model) => !disabled.has(model.slug))
        .map((model) => ({
          key: modelHealthKey(instanceId, "text", model.slug),
          input: { instanceId, kind: "text" as const, modelId: model.resolvedModel ?? model.slug },
        }));
    });
    void refreshModelHealth(targets, true).catch(() => undefined);
  });
  useEffect(() => {
    tick();
    const timer = setInterval(() => tick(), 30_000);
    return () => clearInterval(timer);
  }, []);
  return null;
}
