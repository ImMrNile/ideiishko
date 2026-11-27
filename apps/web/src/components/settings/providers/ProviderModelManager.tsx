// FILE: ProviderModelManager.tsx
// Purpose: Inline discovered coding/media model management for each provider instance.
// Layer: Settings provider catalog UI

import type { MediaModelDescriptor, ProviderInstanceId } from "@iishko/contracts";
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
import { serverConfigQueryOptions } from "~/lib/serverReactQuery";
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
  const instances = useMemo(
    () => getProviderInstanceOptions(settings).filter((instance) => instance.enabled),
    [settings],
  );
  const [expandedInstanceId, setExpandedInstanceId] = useState<ProviderInstanceId | null>();
  const [refreshing, setRefreshing] = useState(false);
  const [errorByInstance, setErrorByInstance] = useState<Partial<Record<string, string>>>({});
  const serverConfigQuery = useQuery(serverConfigQueryOptions());
  const { runtimeModelsByProviderInstance, instanceModelDiscovery, refreshModels } =
    useProviderModelCatalog({
      selectedProvider: "pi",
      discoveryEnabled: true,
      cwd: serverConfigQuery.data?.cwd ?? null,
      observeInstanceDiscovery: true,
    });
  const mediaQuery = useQuery({
    queryKey: ["provider-media-model-catalog"],
    queryFn: () => ensureNativeApi().media.listModels({}),
    staleTime: 30_000,
  });
  const mediaModelsByInstance = new Map<ProviderInstanceId, MediaModelDescriptor[]>();
  for (const model of mediaQuery.data?.models ?? []) {
    const models = mediaModelsByInstance.get(model.providerInstanceId);
    if (models) models.push(model);
    else mediaModelsByInstance.set(model.providerInstanceId, [model]);
  }
  const rows = instances.flatMap((instance) => {
    const codingModels = runtimeModelsByProviderInstance[instance.instanceId] ?? [];
    const mediaModels = mediaModelsByInstance.get(instance.instanceId) ?? [];
    const total = codingModels.length + mediaModels.length;
    return total > 0 ? [{ instance, codingModels, mediaModels, total }] : [];
  });
  const openInstanceId =
    expandedInstanceId === undefined ? rows[0]?.instance.instanceId : expandedInstanceId;

  const refreshCatalogs = async (instanceId?: ProviderInstanceId) => {
    if (refreshing) return;
    setRefreshing(true);
    const targets = instances.filter(
      (instance) => !instanceId || instance.instanceId === instanceId,
    );
    try {
      await Promise.all([
        ...targets.map(async (instance) => {
          let detail: string | undefined;
          try {
            await refreshModels(instance.provider, instance.instanceId, "now");
          } catch (error) {
            detail = error instanceof Error ? error.message : String(error);
          }
          setErrorByInstance((current) => ({ ...current, [instance.instanceId]: detail }));
        }),
        ...(!instanceId || targets.some((instance) => instance.provider === "pi")
          ? [mediaQuery.refetch({ cancelRefetch: false })]
          : []),
      ]);
    } finally {
      setRefreshing(false);
    }
  };

  const setAllModels = (instanceId: ProviderInstanceId, enabled: boolean) => {
    if (enabled) {
      updateSettings(patchInstanceDisabledModels(settings, instanceId, new Set()));
      return;
    }
    const disabled = new Set<string>([
      ...(runtimeModelsByProviderInstance[instanceId]?.map((model) => model.slug) ?? []),
      ...(mediaModelsByInstance.get(instanceId)?.map((model) => model.modelId) ?? []),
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
          onClick={() => void refreshCatalogs()}
          disabled={refreshing}
        >
          <RefreshCwIcon aria-hidden />
          {t("settings:refreshModelCatalogs")}
        </Button>
      </div>

      {mediaQuery.isError ? (
        <p role="alert" className="text-ui-sm text-destructive">
          {mediaQuery.error.message}
        </p>
      ) : null}
      {instances.flatMap((instance) => {
        const errors = [
          errorByInstance[instance.instanceId] ??
            instanceModelDiscovery?.errors[instance.instanceId],
          ...(mediaQuery.data?.errors ?? [])
            .filter((error) => error.providerInstanceId === instance.instanceId)
            .map((error) => error.message),
        ].filter(Boolean);
        return errors.length > 0
          ? [
              <p key={instance.instanceId} role="alert" className="text-ui-sm text-destructive">
                {instance.label}: {errors.join(" ")}
              </p>,
            ]
          : [];
      })}
      {rows.length === 0 ? (
        <p role="status" className="text-ui-sm text-muted-foreground">
          {t(
            refreshing || instanceModelDiscovery?.isFetching || mediaQuery.isFetching
              ? "settings:refreshingModelCatalogs"
              : "settings:noDiscoveredModels",
          )}
        </p>
      ) : null}

      {rows.map(({ instance, codingModels, mediaModels, total }) => {
        const expanded = openInstanceId === instance.instanceId;
        const disabled = disabledModelIdsForInstance(settings, instance.instanceId);
        const enabled =
          codingModels.filter((model) => !disabled.has(model.slug)).length +
          mediaModels.filter((model) => !disabled.has(model.modelId)).length;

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
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void refreshCatalogs(instance.instanceId)}
                disabled={refreshing}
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
                {codingModels.length > 0 ? (
                  <div>
                    <h4 className="mb-2 text-ui-xs font-semibold text-muted-foreground">
                      {t("settings:modelsChat")}
                    </h4>
                    <div className="flex flex-col gap-1.5">
                      {codingModels.map((model) => {
                        const checked = !disabled.has(model.slug);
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
                            {model.supportsImageInput === true ? (
                              <span className="rounded-full border border-border px-1.5 text-ui-xs">
                                {t("settings:modelVision")}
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
                    ["image", t("settings:modelsImageGeneration")],
                    ["video", t("settings:modelsVideoGeneration")],
                    ["audio", t("settings:modelsAudioGeneration")],
                  ] satisfies ReadonlyArray<readonly [MediaModelDescriptor["kind"], string]>
                ).map(([kind, title]) => {
                  const models = mediaModels.filter((model) => model.kind === kind);
                  return models.length > 0 ? (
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
                          </label>
                        ))}
                      </div>
                    </div>
                  ) : null;
                })}
              </div>
            </DisclosureRegion>
          </section>
        );
      })}
    </div>
  );
}
