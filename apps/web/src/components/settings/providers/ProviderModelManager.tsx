// FILE: ProviderModelManager.tsx
// Purpose: Inline discovered coding/media model management for each provider instance.
// Layer: Settings provider catalog UI

import type { MediaModelDescriptor, ProviderInstanceId } from "@iishko/contracts";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import { getProviderInstanceOptions, type AppSettingsBinding } from "~/appSettings";
import { useProviderModelCatalog } from "~/hooks/useProviderModelCatalog";
import { useTranslation } from "~/i18n";
import { mediaModelCatalogOptions } from "~/lib/mediaModelCatalog";
import {
  disabledModelIdsForInstance,
  patchInstanceDisabledModels,
} from "~/lib/providerModelVisibility";
import { ChevronDownIcon, RefreshCwIcon } from "~/lib/icons";
import { serverConfigQueryOptions } from "~/lib/serverReactQuery";
import { Button } from "~/components/ui/button";
import { DisclosureRegion } from "~/components/ui/DisclosureRegion";
import { SearchInput } from "~/components/ui/search-input";
import {
  compareModelHealth,
  getModelHealthTone,
  modelHealthKey,
  MODEL_HEALTH_DOT,
  type ModelHealthSample,
  refreshModelHealth,
  useModelHealthStore,
} from "~/lib/modelHealth";

function catalogIssue(error: string) {
  if (
    /not installed|not executable|command not found|childprocess\.spawn|failed to spawn/i.test(
      error,
    )
  )
    return "settings:modelCatalogMissingCli";
  if (/dns|enotfound|eai_again/i.test(error)) return "settings:modelCatalogDns";
  if (/\b(?:401|403)\b/i.test(error)) return "settings:modelCatalogAuth";
  return "settings:modelCatalogFailed";
}

function modelHealthStatus(sample?: ModelHealthSample) {
  const tone = getModelHealthTone(sample);
  return sample?.status === "rateLimited" ||
    sample?.status === "queued" ||
    sample?.status === "unconfirmed" ||
    sample?.status === "unsupported"
    ? sample.status
    : tone;
}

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

export function ProviderModelManager({
  settings,
  updateSettings,
  view = "providers",
}: AppSettingsBinding & { view?: "models" | "providers" }) {
  const { t } = useTranslation();
  const instances = useMemo(
    () => getProviderInstanceOptions(settings).filter((instance) => instance.enabled),
    [settings],
  );
  const [expandedInstanceId, setExpandedInstanceId] = useState<ProviderInstanceId | null>();
  const [refreshing, setRefreshing] = useState(false);
  const checking = useModelHealthStore((state) => state.runningKey);
  const activeKeys = useModelHealthStore((state) => state.activeKeys);
  const autoCheck = useModelHealthStore((state) => state.autoCheck);
  const setAutoCheck = useModelHealthStore((state) => state.setAutoCheck);
  const [checkFailed, setCheckFailed] = useState(false);
  const results = useModelHealthStore((state) => state.results);
  const [errorByInstance, setErrorByInstance] = useState<Partial<Record<string, string>>>({});
  const [searchByInstance, setSearchByInstance] = useState<Partial<Record<string, string>>>({});
  const serverConfigQuery = useQuery(serverConfigQueryOptions());
  const { runtimeModelsByProviderInstance, instanceModelDiscovery, refreshModels } =
    useProviderModelCatalog({
      selectedProvider: "pi",
      discoveryEnabled: true,
      cwd: serverConfigQuery.data?.cwd ?? null,
      observeInstanceDiscovery: true,
    });
  const mediaQuery = useQuery(mediaModelCatalogOptions());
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

  const check = async (
    instanceId: ProviderInstanceId,
    kind: "text" | "image" | "video",
    modelId: string,
    key: string,
  ) => {
    if (checking) return;
    setCheckFailed(false);
    try {
      await refreshModelHealth([{ key, input: { instanceId, kind, modelId } }]);
    } catch {
      setCheckFailed(true);
    }
  };

  const modelRows = rows
    .flatMap(({ instance, codingModels, mediaModels }) => [
      ...codingModels.map((model) => ({
        instance,
        kind: "text" as const,
        slug: model.slug,
        id: model.resolvedModel ?? model.slug,
        name: model.name,
        vision: model.supportsImageInput,
      })),
      ...mediaModels.map((model) => ({
        instance,
        kind: model.kind,
        slug: model.modelId,
        id: model.modelId,
        name: model.name,
        vision: undefined,
      })),
    ])
    .map((row) => {
      const key = modelHealthKey(row.instance.instanceId, row.kind, row.slug);
      return { ...row, key, sample: results[key] };
    })
    .sort((a, b) => compareModelHealth(a.sample, b.sample));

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
    setExpandedInstanceId(instanceId);
    const disabled = new Set(disabledModelIdsForInstance(settings, instanceId));
    if (disabled.has(modelId)) disabled.delete(modelId);
    else disabled.add(modelId);
    updateSettings(patchInstanceDisabledModels(settings, instanceId, disabled));
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border px-4 py-3">
        <p className="min-w-0 flex-[1_1_16rem] text-ui-sm text-muted-foreground">
          {t(
            view === "models"
              ? "settings:modelHealthDescription"
              : "settings:discoveredModelsDescription",
          )}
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
      {view === "models" ? (
        <div className="flex flex-wrap items-center gap-3 px-3 pb-2">
          <label className="flex items-center gap-2 text-ui-sm">
            <input
              type="checkbox"
              checked={autoCheck}
              onChange={(event) => setAutoCheck(event.target.checked)}
            />
            {t("settings:modelHealthAuto")}
          </label>
          <Button
            size="sm"
            disabled={
              checking !== null ||
              !modelRows.some(
                (row) =>
                  row.kind === "text" &&
                  !disabledModelIdsForInstance(settings, row.instance.instanceId).has(row.slug),
              )
            }
            onClick={() => {
              setCheckFailed(false);
              void refreshModelHealth(
                modelRows.flatMap(({ instance, kind, id, slug, key }) =>
                  kind === "text" &&
                  !disabledModelIdsForInstance(settings, instance.instanceId).has(slug)
                    ? [{ key, input: { instanceId: instance.instanceId, kind, modelId: id } }]
                    : [],
                ),
              ).catch(() => setCheckFailed(true));
            }}
          >
            {t("settings:modelHealthRefresh")}
          </Button>
          <p className="basis-full text-ui-xs text-muted-foreground">
            {t("settings:modelHealthBatchHint")}
          </p>
        </div>
      ) : null}

      {checkFailed ? (
        <p role="alert" className="text-ui-sm text-destructive">
          {t("settings:modelCheckUnavailable")}
        </p>
      ) : null}
      {instances.flatMap((instance) => {
        const errors = [
          errorByInstance[instance.instanceId] ??
            instanceModelDiscovery?.errors[instance.instanceId],
          ...(mediaQuery.data?.errors ?? [])
            .filter((error) => error.providerInstanceId === instance.instanceId)
            .map((error) => error.message),
        ].filter((error): error is string => Boolean(error));
        return errors.length > 0
          ? [
              <div
                key={instance.instanceId}
                role="alert"
                className="flex min-w-0 items-start gap-2 px-3 text-ui-sm text-muted-foreground"
              >
                <span aria-hidden className="size-2 shrink-0 rounded-full bg-red-500" />
                <span className="min-w-0 break-words">
                  {instance.label}: {t(catalogIssue(errors[0]!))}
                </span>
              </div>,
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

      {view === "models" &&
        modelRows.map(({ instance, kind, id, name, vision, key, sample }) => {
          const tone = getModelHealthTone(sample);
          const status = modelHealthStatus(sample);
          return (
            <div
              key={key}
              className="flex min-w-0 flex-wrap items-center gap-2 border-b border-border px-3 py-2 text-ui-sm"
            >
              <span
                aria-hidden
                className={`size-2 shrink-0 rounded-full ${MODEL_HEALTH_DOT[tone]}`}
              />
              <div className="min-w-0 flex-1">
                <div className="break-words font-medium">
                  {name}
                  {vision === true ? ` · ${t("settings:modelVision")}` : ""}
                </div>
                <div className="break-words text-ui-xs text-muted-foreground">
                  {instance.label} ·{" "}
                  {t(
                    kind === "text"
                      ? "settings:modelsChat"
                      : kind === "image"
                        ? "settings:modelsImageGeneration"
                        : kind === "video"
                          ? "settings:modelsVideoGeneration"
                          : "settings:modelsAudioGeneration",
                  )}
                </div>
                {sample?.attempts ? (
                  <div className="text-ui-xs text-muted-foreground">
                    {t("settings:modelCheckReliability", {
                      passed: sample.successes ?? 0,
                      total: sample.attempts,
                    })}
                  </div>
                ) : null}
              </div>
              <span className="text-ui-xs text-muted-foreground">
                {t(`settings:modelHealth_${status}`)}
              </span>
              <span className="min-w-14 text-right tabular-nums">
                {sample && sample.elapsedMs > 0
                  ? t("settings:modelHealthMs", { count: sample.elapsedMs })
                  : "—"}
              </span>
              {kind !== "audio" ? (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={checking !== null}
                  onClick={() => void check(instance.instanceId, kind, id, key)}
                >
                  {t(activeKeys.includes(key) ? "settings:checkingSetup" : "settings:checkModel")}
                </Button>
              ) : null}
            </div>
          );
        })}

      {view === "providers" && rows.length > 0 ? (
        <div
          role="region"
          aria-label={t("settings:discoveredModels")}
          tabIndex={0}
          className="flex max-h-[min(28rem,70dvh)] flex-col gap-3 overflow-y-auto overscroll-contain pe-1 outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--color-border-focus)]"
        >
          {rows.map(({ instance, codingModels, mediaModels, total }) => {
            const expanded = openInstanceId === instance.instanceId;
            const disabled = disabledModelIdsForInstance(settings, instance.instanceId);
            const enabledCodingModels = codingModels.filter((model) => !disabled.has(model.slug));
            const enabled =
              enabledCodingModels.length +
              mediaModels.filter((model) => !disabled.has(model.modelId)).length;
            const search = searchByInstance[instance.instanceId] ?? "";
            const normalizedSearch = search.trim().toLowerCase();
            const matchesSearch = (name: string, id: string) =>
              !normalizedSearch ||
              name.toLowerCase().includes(normalizedSearch) ||
              id.toLowerCase().includes(normalizedSearch);
            const filteredCodingModels = codingModels.filter((model) =>
              matchesSearch(model.name, model.slug),
            );
            const filteredMediaModels = mediaModels.filter((model) =>
              matchesSearch(model.name, model.modelId),
            );
            const instanceChecking = enabledCodingModels.some((model) => {
              const key = modelHealthKey(instance.instanceId, "text", model.slug);
              return checking === key || activeKeys.includes(key);
            });

            return (
              <section
                key={instance.instanceId}
                className="shrink-0 rounded-xl border border-border bg-card/30"
              >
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
                      <span
                        aria-hidden
                        className={`me-2 inline-block size-2 rounded-full ${errorByInstance[instance.instanceId] || instanceModelDiscovery?.errors[instance.instanceId] || mediaQuery.data?.errors.some((error) => error.providerInstanceId === instance.instanceId) ? MODEL_HEALTH_DOT.failed : MODEL_HEALTH_DOT.healthy}`}
                      />
                      {instance.label}
                    </span>
                    <span className="shrink-0 text-ui-xs text-muted-foreground">
                      {enabled}/{total}
                    </span>
                  </button>
                  <Button
                    size="xs"
                    variant="ghost"
                    aria-label={`${instance.label}: ${t(instanceChecking ? "settings:checkingSetup" : "settings:modelHealthRefresh")}`}
                    title={t("settings:modelHealthBatchHint")}
                    disabled={checking !== null || enabledCodingModels.length === 0}
                    onClick={() => {
                      setCheckFailed(false);
                      void refreshModelHealth(
                        enabledCodingModels.map((model) => ({
                          key: modelHealthKey(instance.instanceId, "text", model.slug),
                          input: {
                            instanceId: instance.instanceId,
                            kind: "text",
                            modelId: model.resolvedModel ?? model.slug,
                          },
                        })),
                      ).catch(() => setCheckFailed(true));
                    }}
                  >
                    {t(instanceChecking ? "settings:checkingSetup" : "settings:modelHealthRefresh")}
                  </Button>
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
                    <SearchInput
                      type="search"
                      nativeInput
                      aria-label={`${instance.label}: ${t("chat:searchModels")}`}
                      placeholder={t("chat:searchModels2")}
                      value={search}
                      onChange={(event) =>
                        setSearchByInstance((current) => ({
                          ...current,
                          [instance.instanceId]: event.target.value,
                        }))
                      }
                      spellCheck={false}
                    />
                    {normalizedSearch &&
                    filteredCodingModels.length === 0 &&
                    filteredMediaModels.length === 0 ? (
                      <p role="status" className="text-ui-sm text-muted-foreground">
                        {t("common:noResults")}
                      </p>
                    ) : null}
                    {filteredCodingModels.length > 0 ? (
                      <div>
                        <h4 className="mb-2 text-ui-xs font-semibold text-muted-foreground">
                          {t("settings:modelsChat")}
                        </h4>
                        <div className="flex flex-col gap-1.5">
                          {filteredCodingModels.map((model) => {
                            const checked = !disabled.has(model.slug);
                            const sample =
                              results[modelHealthKey(instance.instanceId, "text", model.slug)];
                            const tone = getModelHealthTone(sample);
                            const status = modelHealthStatus(sample);
                            return (
                              <label
                                key={model.slug}
                                className="flex min-w-0 flex-wrap items-center gap-2 text-ui-sm"
                              >
                                <ModelCheckbox
                                  checked={checked}
                                  label={`${instance.label}: ${model.name}`}
                                  onChange={() => toggleModel(instance.instanceId, model.slug)}
                                />
                                <span
                                  aria-hidden
                                  className={`size-2 shrink-0 rounded-full ${MODEL_HEALTH_DOT[tone]}`}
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
                                <span className="ms-auto text-right text-ui-xs text-muted-foreground">
                                  {t(`settings:modelHealth_${status}`)}
                                  {sample && sample.elapsedMs > 0
                                    ? ` · ${t("settings:modelHealthMs", { count: sample.elapsedMs })}`
                                    : ""}
                                </span>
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
                      const models = filteredMediaModels.filter((model) => model.kind === kind);
                      return models.length > 0 ? (
                        <div key={title}>
                          <h4 className="mb-2 text-ui-xs font-semibold text-muted-foreground">
                            {title}
                          </h4>
                          <div className="flex flex-col gap-1.5">
                            {models.map((model) => {
                              const sample =
                                results[modelHealthKey(instance.instanceId, kind, model.modelId)];
                              const tone = getModelHealthTone(sample);
                              const status = modelHealthStatus(sample);
                              return (
                                <label
                                  key={model.modelId}
                                  className="flex min-w-0 flex-wrap items-center gap-2 text-ui-sm"
                                >
                                  <ModelCheckbox
                                    checked={!disabled.has(model.modelId)}
                                    label={`${instance.label}: ${model.name}`}
                                    onChange={() => toggleModel(instance.instanceId, model.modelId)}
                                  />
                                  <span
                                    aria-hidden
                                    className={`size-2 shrink-0 rounded-full ${MODEL_HEALTH_DOT[tone]}`}
                                  />
                                  <span className="min-w-0 flex-1 truncate text-foreground">
                                    {model.name}
                                  </span>
                                  <span className="ms-auto text-right text-ui-xs text-muted-foreground">
                                    {t(`settings:modelHealth_${status}`)}
                                    {sample && sample.elapsedMs > 0
                                      ? ` · ${t("settings:modelHealthMs", { count: sample.elapsedMs })}`
                                      : ""}
                                  </span>
                                </label>
                              );
                            })}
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
      ) : null}
    </div>
  );
}
