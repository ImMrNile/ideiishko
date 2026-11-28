import type {
  MediaModelDescriptor,
  ModelSelection,
  ProviderListModelsInput,
  ProviderListModelsResult,
  ServerSettings,
} from "@iishko/contracts";
import { deriveProviderInstances, resolveProviderInstance } from "@iishko/shared/providerInstances";
import { OutboundHttpError } from "@iishko/shared/outboundHttp";

import { hasDedicatedTextGenerationProvider } from "../git/textGenerationSelection.ts";
import {
  classifyMediaModel,
  generateMedia,
  listMediaModels,
  probeOpenAiTextModel,
} from "../mediaGeneration.ts";
import {
  IISHKO_PROVIDER_ID,
  resolveOpenAiCompatibleProviderConfig,
} from "../provider/iishkoProvider.ts";

export type TelegramCheckResult =
  | "succeeded"
  | "queued"
  | "unconfirmed"
  | "unsupported"
  | "unknown"
  | "failed";

export type TelegramModel = {
  readonly instanceId: string;
  readonly modelId: string;
  readonly label: string;
  readonly checkable: boolean;
} & (
  | { readonly kind: "text"; readonly selection: ModelSelection }
  | { readonly kind: "image" | "video"; readonly media: MediaModelDescriptor }
);

export interface TelegramCatalog {
  readonly models: ReadonlyArray<TelegramModel>;
  readonly incomplete: boolean;
}

interface TelegramModelDeps {
  readonly readSettings: () => Promise<ServerSettings>;
  readonly discoverText: (
    input: ProviderListModelsInput,
    signal: AbortSignal,
  ) => Promise<ProviderListModelsResult>;
  readonly generateText: (selection: ModelSelection, signal: AbortSignal) => Promise<boolean>;
  readonly discoverMedia?: typeof listMediaModels;
  readonly generateMedia?: typeof generateMedia;
  readonly probeOpenAiText?: typeof probeOpenAiTextModel;
}

const modelKey = (model: TelegramModel) =>
  JSON.stringify([model.kind, model.instanceId, model.modelId]);

function piGatewayModel(
  instance: ReturnType<typeof deriveProviderInstances>[number],
  slug: string,
) {
  const separator = slug.indexOf("/");
  if (separator < 1) return undefined;
  const prefix = slug.slice(0, separator);
  const provider =
    instance.instanceId === "pi"
      ? IISHKO_PROVIDER_ID
      : resolveOpenAiCompatibleProviderConfig(instance.environment, instance.instanceId)
          ?.providerId;
  return prefix === provider ? slug.slice(separator + 1) || undefined : undefined;
}

function mediaInput(model: MediaModelDescriptor) {
  if (
    model.status === "unavailable" ||
    /edit|upscale|(?:i2v|v2v)|(?:img|image)[-_]?to[-_]?video/iu.test(model.modelId)
  )
    return undefined;
  if (model.kind === "image") {
    const sizes = (
      model.supportedSizes ?? (model.defaultSize ? [model.defaultSize] : ["512x512"])
    ).flatMap((size) => {
      const dimensions = /^(\d+)x(\d+)$/iu.exec(size);
      if (!dimensions) return [];
      const width = Number(dimensions[1]);
      const height = Number(dimensions[2]);
      return width > 0 && height > 0 && width <= 1024 && height <= 1024
        ? [{ size, area: width * height }]
        : [];
    });
    const size = sizes.toSorted((left, right) => left.area - right.area)[0]?.size;
    if (size)
      return { kind: "image" as const, size, prompt: "A blue circle on a white background." };
  }
  if (model.kind === "video") {
    const durationSeconds = Math.min(
      ...(model.supportedDurationsSeconds ?? [model.defaultDurationSeconds ?? 5]).filter(
        (n) => n > 0,
      ),
    );
    const heights = (model.supportedResolutions ?? [model.defaultResolution ?? "480p"]).flatMap(
      (resolution) => {
        const height = Number(/^(\d+)p$/iu.exec(resolution)?.[1]);
        return height > 0 && height <= 720 ? [{ resolution, height }] : [];
      },
    );
    const resolution = heights.toSorted((left, right) => left.height - right.height)[0]?.resolution;
    if (durationSeconds <= 5 && resolution)
      return {
        kind: "video" as const,
        durationSeconds,
        resolution,
        prompt: "A static blue circle on a white background.",
      };
  }
  return undefined;
}

export function makeTelegramModelPort(deps: TelegramModelDeps) {
  return {
    listModels: async (
      signal: AbortSignal,
      scope?: Pick<TelegramModel, "instanceId" | "kind">,
    ): Promise<TelegramCatalog> => {
      const settings = await deps.readSettings();
      signal.throwIfAborted();
      const instances = deriveProviderInstances(settings).filter(
        (instance) => instance.enabled && (!scope || instance.instanceId === scope.instanceId),
      );
      const [text, media] = await Promise.all([
        Promise.all(
          (scope && scope.kind !== "text" ? [] : instances).map(async (instance) => {
            const catalog = await deps
              .discoverText(
                { provider: instance.driver, instanceId: instance.instanceId, refresh: "if-stale" },
                signal,
              )
              .catch(() => undefined);
            return { instance, catalog };
          }),
        ),
        scope?.kind === "text"
          ? Promise.resolve({ models: [], errors: [] })
          : (deps.discoverMedia ?? listMediaModels)(settings, {
              signal,
              useGatewaySession: true,
            }).catch(() => undefined),
      ]);
      signal.throwIfAborted();
      const models = new Map<string, TelegramModel>();
      const mediaIds = new Set(
        media?.models.map((model) => JSON.stringify([model.providerInstanceId, model.modelId])),
      );
      for (const { instance, catalog } of text) {
        for (const descriptor of catalog?.models ?? []) {
          const modelId = descriptor.resolvedModel ?? descriptor.slug;
          const upstreamId =
            instance.driver === "pi" ? piGatewayModel(instance, modelId) : undefined;
          if (
            upstreamId &&
            (classifyMediaModel(upstreamId) ||
              mediaIds.has(JSON.stringify([instance.instanceId, upstreamId])))
          )
            continue;
          const model: TelegramModel = {
            kind: "text",
            instanceId: instance.instanceId,
            modelId,
            label: descriptor.name,
            checkable: Boolean(upstreamId) || hasDedicatedTextGenerationProvider(instance.driver),
            selection: {
              provider: instance.driver,
              instanceId: instance.instanceId,
              model: modelId,
            } as ModelSelection,
          };
          models.set(modelKey(model), model);
        }
      }
      for (const descriptor of media?.models ?? []) {
        if (
          descriptor.kind === "audio" ||
          !instances.some((instance) => instance.instanceId === descriptor.providerInstanceId)
        )
          continue;
        const model: TelegramModel = {
          kind: descriptor.kind,
          instanceId: descriptor.providerInstanceId,
          modelId: descriptor.modelId,
          label: descriptor.name,
          checkable: mediaInput(descriptor) !== undefined,
          media: descriptor,
        };
        models.set(modelKey(model), model);
      }
      return {
        models: [...models.values()].toSorted(
          (a, b) =>
            a.kind.localeCompare(b.kind) ||
            a.instanceId.localeCompare(b.instanceId) ||
            a.modelId.localeCompare(b.modelId),
        ),
        incomplete:
          !media ||
          media.errors.length > 0 ||
          text.some(({ catalog }) => !catalog || catalog.degraded || catalog.error),
      };
    },
    checkModel: async (model: TelegramModel, signal: AbortSignal): Promise<TelegramCheckResult> => {
      const settings = await deps.readSettings();
      signal.throwIfAborted();
      const instance = resolveProviderInstance(settings, { instanceId: model.instanceId });
      if (!model.checkable || !instance?.enabled) return "unsupported";
      if (model.kind === "text") {
        if (instance.driver !== model.selection.provider) return "unsupported";
        if (instance.driver === "pi") {
          const upstreamId = piGatewayModel(instance, model.modelId);
          if (!upstreamId) return "unsupported";
          try {
            return await (deps.probeOpenAiText ?? probeOpenAiTextModel)(
              settings,
              instance.instanceId,
              upstreamId,
              { signal, useGatewaySession: true },
            );
          } catch (error) {
            if (error instanceof OutboundHttpError && error.code === "timeout") return "unknown";
            throw error;
          }
        }
        if (!hasDedicatedTextGenerationProvider(instance.driver)) return "unsupported";
        return (await deps.generateText(model.selection, signal)) ? "succeeded" : "unconfirmed";
      }
      const input = mediaInput(model.media);
      if (!input || instance.driver !== "pi") return "unsupported";
      const result = await (deps.generateMedia ?? generateMedia)(
        settings,
        {
          ...input,
          providerInstanceId: instance.instanceId,
          modelId: model.modelId,
          attachments: [],
        },
        { signal, smoke: true, useGatewaySession: true },
      );
      if (result.status === "completed")
        return result.assets.some((asset) => asset.kind === model.kind)
          ? "succeeded"
          : "unconfirmed";
      if (result.status === "processing" && !result.message) return "queued";
      return "unknown";
    },
  };
}
