// FILE: ProviderModelManager.tsx
// Purpose: Inline discovered coding/media model management for each provider instance.
// Layer: Settings provider catalog UI

import type { ProviderInstanceId } from "@iishko/contracts";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import { getProviderInstanceOptions, type AppSettingsBinding } from "~/appSettings";
import { useProviderModelCatalog } from "~/hooks/useProviderModelCatalog";
import { useTranslation } from "~/i18n";
import { ensureNativeApi } from "~/nativeApi";
import {
  disabledModelIdsForInstance,
  patchInstanceDisabledModels,
} from "~/lib/providerModelVisibility";
import { ChevronDownIcon, RefreshCwIcon } from "~/lib/icons";
import { Button } from "~/components/ui/button";
import { DisclosureRegion } from "~/components/ui/DisclosureRegion";

function ModelCheckbox({
  checked,
  label,
  onChange,
}: {
  checked: boolean;
  label: string;
  onChange: () => void;
}) {
  return (
    <input
      type="checkbox"
      className="size-4 shrink-0 accent-[var(--iishko-accent)]"
      checked={checked}
      onChange={onChange}
      aria-label={label}
    />
  );
}

export function ProviderModelManager({ settings, updateSettings }: AppSettingsBinding) {
  const { t } = useTranslation();
  const instances = useMemo(() => getProviderInstanceOptions(settings), [settings]);
  const [expandedInstanceId, setExpandedInstanceId] = useState<ProviderInstanceId | null>(
    instances[0]?.instanceId ?? null,
  );
  const [latencyByInstance, setLatencyByInstance] = useState<Partial<Record<string, number>>>({});
  const [errorByInstance, setErrorByInstance] = useState<Partial<Record<string, string>>>({});
  const { runtimeModelsByProviderInstance, refreshModels } = useProviderModelCatalog({
    selectedProvider: "pi",
    discoveryEnabled: true,
  });
  const mediaQuery = useQuery({
    queryKey: ["provider-media-model-catalog"],
    queryFn: () => ensureNativeApi().media.listModels({}),
    staleTime: 30_000,
  });
  const mediaModels = mediaQuery.data?.models ?? [];

  const measureLatency = async (instanceId: ProviderInstanceId) => {
    const instance = instances.find((candidate) => candidate.instanceId === instanceId);
    if (!instance) return;
    const started = performance.now();
    try {
      await refreshModels(instance.provider, instanceId, "now");
      setLatencyByInstance((current) => ({
        ...current,
        [instanceId]: Math.round(performance.now() - started),
      }));
      setErrorByInstance((current) => ({ ...current, [instanceId]: "" }));
    } catch (error) {
      setErrorByInstance((current) => ({
        ...current,
        [instanceId]: error instanceof Error ? error.message : String(error),
      }));
    }
  };

  const setAllModels = (instanceId: ProviderInstanceId, enabled: boolean) => {
    if (enabled) {
      updateSettings(patchInstanceDisabledModels(settings, instanceId, new Set()));
      return;
    }
    const disabled = new Set<string>([
      ...(runtimeModelsByProviderInstance[instanceId]?.map((model) => model.slug) ?? []),
      ...mediaModels
        .filter((model) => model.providerInstanceId === instanceId)
        .map((model) => model.modelId),
    ]);
    updateSettings(patchInstanceDisabledModels(settings, instanceId, disabled));
  };

  const toggleModel = (instanceId: ProviderInstanceId, modelId: string) => {
    const disabled = new Set(disabledModelIdsForInstance(settings, instanceId));
    if (disabled.has(modelId)) disabled.delete(modelId);
    else disabled.add(modelId);
    updateSettings(patchInstanceDisabledModels(settings, instanceId, disabled));
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-ui-sm text-muted-foreground">
          {t("settings:discoveredModelsDescription")}
        </p>
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            void instances.reduce(
              (promise, instance) => promise.then(() => measureLatency(instance.instanceId)),
              Promise.resolve(),
            )
          }
        >
          <RefreshCwIcon aria-hidden />
          {t("settings:measureLatencies")}
        </Button>
      </div>

      {instances.map((instance) => {
        const expanded = expandedInstanceId === instance.instanceId;
        const disabled = disabledModelIdsForInstance(settings, instance.instanceId);
        const codingModels = runtimeModelsByProviderInstance[instance.instanceId] ?? [];
        const imageModels = mediaModels.filter(
          (model) => model.providerInstanceId === instance.instanceId && model.kind === "image",
        );
        const videoModels = mediaModels.filter(
          (model) => model.providerInstanceId === instance.instanceId && model.kind === "video",
        );
        const total = codingModels.length + imageModels.length + videoModels.length;
        const enabled = Math.max(0, total - disabled.size);
        const latency = latencyByInstance[instance.instanceId];
        const error = errorByInstance[instance.instanceId];

        return (
          <section key={instance.instanceId} className="rounded-xl border border-border bg-card/30">
            <div className="flex flex-wrap items-center gap-2 px-3 py-2">
              <button
                type="button"
                className="flex min-w-0 flex-1 items-center gap-2 text-left"
                aria-expanded={expanded}
                onClick={() => setExpandedInstanceId(expanded ? null : instance.instanceId)}
              >
                <ChevronDownIcon
                  className={`size-3.5 shrink-0 transition-transform ${expanded ? "rotate-180" : ""}`}
                  aria-hidden
                />
                <span className="truncate text-ui-sm font-medium text-foreground">
                  {instance.label}
                </span>
                <span className="shrink-0 text-ui-xs text-muted-foreground">
                  {enabled}/{total}
                </span>
              </button>
              {latency !== undefined ? (
                <span
                  className="text-ui-xs text-muted-foreground"
                  title={t("settings:catalogLatency")}
                >
                  {latency} ms
                </span>
              ) : null}
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void measureLatency(instance.instanceId)}
              >
                {t("settings:refreshModels")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setAllModels(instance.instanceId, true)}
              >
                {t("settings:enableAllModels")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setAllModels(instance.instanceId, false)}
              >
                {t("settings:disableAllModels")}
              </Button>
            </div>
            <DisclosureRegion open={expanded}>
              <div className="flex flex-col gap-3 border-t border-border px-3 py-3">
                {error ? (
                  <p role="alert" className="text-ui-sm text-destructive">
                    {error}
                  </p>
                ) : null}
                {total === 0 ? (
                  <p className="text-ui-sm text-muted-foreground">
                    {t("settings:noDiscoveredModels")}
                  </p>
                ) : null}

                {codingModels.length > 0 ? (
                  <div>
                    <h4 className="mb-2 text-ui-xs font-semibold text-muted-foreground">
                      {t("settings:modelsChat")}
                    </h4>
                    <div className="flex flex-col gap-1.5">
                      {codingModels.map((model) => {
                        const checked = !disabled.has(model.slug);
                        const vision =
                          /claude|gpt|gemini|kimi|glm|qwen|deepseek|llama|vision|\bvl\b/iu.test(
                            model.slug,
                          );
                        return (
                          <label
                            key={model.slug}
                            className="flex min-w-0 items-center gap-2 text-ui-sm"
                          >
                            <ModelCheckbox
                              checked={checked}
                              label={`${instance.label}: ${model.name}`}
                              onChange={() => toggleModel(instance.instanceId, model.slug)}
                            />
                            <span className="min-w-0 flex-1 truncate text-foreground">
                              {model.name}
                            </span>
                            <code className="hidden truncate text-ui-xs text-muted-foreground sm:inline">
                              {model.slug}
                            </code>
                            {vision ? (
                              <span className="rounded-full border border-border px-1.5 text-ui-xs">
                                Vision
                              </span>
                            ) : null}
                          </label>
                        );
                      })}
                    </div>
                  </div>
                ) : null}

                {(
                  [
                    [t("settings:modelsImageGeneration"), imageModels],
                    [t("settings:modelsVideoGeneration"), videoModels],
                  ] as const
                ).map(([title, models]) =>
                  models.length > 0 ? (
                    <div key={title}>
                      <h4 className="mb-2 text-ui-xs font-semibold text-muted-foreground">
                        {title}
                      </h4>
                      <div className="flex flex-col gap-1.5">
                        {models.map((model) => (
                          <label
                            key={model.modelId}
                            className="flex min-w-0 items-center gap-2 text-ui-sm"
                          >
                            <ModelCheckbox
                              checked={!disabled.has(model.modelId)}
                              label={`${instance.label}: ${model.name}`}
                              onChange={() => toggleModel(instance.instanceId, model.modelId)}
                            />
                            <span className="min-w-0 flex-1 truncate text-foreground">
                              {model.name}
                            </span>
                            {model.tokensPerSecond != null ? (
                              <span className="text-ui-xs text-muted-foreground">
                                {model.tokensPerSecond} TPS
                              </span>
                            ) : null}
                          </label>
                        ))}
                      </div>
                    </div>
                  ) : null,
                )}
              </div>
            </DisclosureRegion>
          </section>
        );
      })}
    </div>
  );
}
