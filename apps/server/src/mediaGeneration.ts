import { randomUUID } from "node:crypto";

import {
  OPENAI_COMPATIBLE_API_KEY_ENV,
  OPENAI_COMPATIBLE_BASE_URL_ENV,
  type MediaGenerateInput,
  type MediaGenerationAsset,
  type MediaGenerationKind,
  type MediaGenerationResult,
  type MediaGetGenerationInput,
  type MediaListModelsResult,
  type MediaModelDescriptor,
  type ProviderInstanceId,
  type ServerSettings,
} from "@iishko/contracts";
import {
  decodeOutboundJson,
  OutboundHttpError,
  outboundHttp,
  type OutboundHttpResponse,
} from "@iishko/shared/outboundHttp";

import {
  getIishkoSessionBaseUrl,
  readIishkoDeviceToken,
  resolveIishkoApiKey,
} from "./iishkoSession.ts";
import {
  IISHKO_API_KEY_ENV,
  IISHKO_CLIENT_HEADER,
  IISHKO_IDE_HEADER,
  iishkoClientHeaderValue,
  parseOpenAiCompatibleBaseUrl,
  resolveIishkoBaseUrl,
} from "./provider/iishkoProvider.ts";

const MEDIA_PATHS: Record<MediaGenerationKind, string> = {
  image: "images/generations",
  video: "video/generations",
  audio: "audio/speech",
};
const DEFAULT_MIME: Record<MediaGenerationKind, string> = {
  image: "image/png",
  video: "video/mp4",
  audio: "audio/mpeg",
};

interface MediaProviderContext {
  readonly instanceId: ProviderInstanceId;
  readonly providerName: string;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly headers: Readonly<Record<string, string>>;
}

export interface MediaRequestOptions {
  readonly request?: typeof outboundHttp.request | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly readDeviceToken?: (() => Promise<string | undefined> | string | undefined) | undefined;
  readonly useGatewaySession?: boolean;
}

const QUEUED_STATUS = /^(?:queued|pending|processing|running|submitted|accepted|in_progress)$/u;

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function environmentFor(
  settings: ServerSettings,
  instanceId: ProviderInstanceId,
): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {};
  const instance = settings.providerInstances[instanceId];
  for (const entry of instance?.environment ?? []) {
    if (entry.value !== undefined) environment[entry.name] = entry.value;
  }
  return environment;
}

async function resolveMediaProvider(
  settings: ServerSettings,
  instanceId: ProviderInstanceId,
  options: MediaRequestOptions,
): Promise<MediaProviderContext | undefined> {
  const instance = settings.providerInstances[instanceId];
  if (!instance || instance.driver !== "pi" || !instance.enabled) return undefined;
  const environment = environmentFor(settings, instanceId);
  if (instanceId === "pi") {
    const readDeviceToken = options.readDeviceToken ?? readIishkoDeviceToken;
    const deviceToken = options.useGatewaySession ? await readDeviceToken() : undefined;
    const apiKey = options.useGatewaySession
      ? await resolveIishkoApiKey(environment, IISHKO_API_KEY_ENV, {
          deviceToken,
          request: options.request,
        })
      : environment[IISHKO_API_KEY_ENV]?.trim() || (await readDeviceToken());
    if (!apiKey) return undefined;
    return {
      instanceId,
      providerName: instance.displayName?.trim() || "ИИШКО",
      baseUrl: resolveIishkoBaseUrl(
        environment,
        deviceToken && apiKey.startsWith("ids_") ? getIishkoSessionBaseUrl(deviceToken) : undefined,
      ),
      apiKey,
      headers: {
        [IISHKO_CLIENT_HEADER]: iishkoClientHeaderValue(),
        [IISHKO_IDE_HEADER]: "true",
      },
    };
  }
  const baseUrl = parseOpenAiCompatibleBaseUrl(environment[OPENAI_COMPATIBLE_BASE_URL_ENV]);
  const apiKey = environment[OPENAI_COMPATIBLE_API_KEY_ENV]?.trim();
  if (!baseUrl || !apiKey) return undefined;
  return {
    instanceId,
    providerName: instance.displayName?.trim() || instanceId,
    baseUrl,
    apiKey,
    headers: {},
  };
}

export function classifyMediaModel(modelId: string): MediaGenerationKind | undefined {
  if (/zvid|i2v|t2v|v2v|video|sora|kling|veo|vidu|pixverse|happyhorse|wan2/iu.test(modelId)) {
    return "video";
  }
  if (/zimage|image|dall-?e|flux|seedream|imagen|diffusion|upscale/iu.test(modelId)) {
    return "image";
  }
  if (/tts|speech|audio-generation|music|suno|naga/iu.test(modelId)) return "audio";
  return undefined;
}

function stringOptions(...values: unknown[]): string[] {
  return [
    ...new Set(
      values
        .flatMap((value) => (Array.isArray(value) ? value : []))
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim())
        .filter((item) => item.length > 0 && item.length <= 32),
    ),
  ].slice(0, 32);
}

function durationOptions(...values: unknown[]): number[] {
  return [
    ...new Set(
      values
        .flatMap((value) => (Array.isArray(value) ? value : []))
        .map((item) => Number(item))
        .filter((item) => Number.isInteger(item) && item >= 0 && item <= 120),
    ),
  ].slice(0, 16);
}

const MEDIA_FORMATS = new Set(["png", "jpeg", "webp", "gif", "mp4", "webm", "mp3", "wav"]);
function formatOptions(
  ...values: unknown[]
): Array<"png" | "jpeg" | "webp" | "gif" | "mp4" | "webm" | "mp3" | "wav"> {
  return stringOptions(...values)
    .map((item) => item.toLowerCase())
    .filter((item): item is "png" | "jpeg" | "webp" | "gif" | "mp4" | "webm" | "mp3" | "wav" =>
      MEDIA_FORMATS.has(item),
    )
    .slice(0, 8);
}

function mediaModelFromDto(
  value: unknown,
  provider: MediaProviderContext,
): MediaModelDescriptor | undefined {
  const dto = record(value);
  const modelId = text(dto?.id);
  if (!modelId) return undefined;
  const architecture = record(dto?.architecture);
  const outputModalities = architecture?.output_modalities ?? dto?.output_modalities;
  const kind =
    Array.isArray(outputModalities) && outputModalities.length > 0
      ? (["video", "image", "audio"] as const).find((entry) => outputModalities.includes(entry))
      : classifyMediaModel(modelId);
  if (!kind) return undefined;
  const inputModalities = Array.isArray(architecture?.input_modalities)
    ? architecture.input_modalities
    : [];
  const explicitStatus = text(dto?.status)?.toLowerCase();
  const tokensPerSecond =
    typeof dto?.tokens_per_second === "number" && Number.isFinite(dto.tokens_per_second)
      ? dto.tokens_per_second
      : undefined;
  const capabilities = record(dto?.capabilities);
  const generation = record(dto?.generation);
  const supportedSizes = stringOptions(
    dto?.supported_sizes,
    dto?.sizes,
    capabilities?.sizes,
    generation?.sizes,
  );
  const supportedResolutions = stringOptions(
    dto?.supported_resolutions,
    dto?.resolutions,
    capabilities?.resolutions,
    generation?.resolutions,
  );
  const supportedDurationsSeconds = durationOptions(
    dto?.supported_durations,
    dto?.durations,
    capabilities?.durations,
    generation?.durations,
  );
  const supportedFormats = formatOptions(
    dto?.supported_formats,
    dto?.formats,
    capabilities?.formats,
    generation?.formats,
  );
  const defaultSize = text(dto?.default_size ?? generation?.default_size);
  const defaultResolution = text(dto?.default_resolution ?? generation?.default_resolution);
  const rawDefaultDuration = Number(
    dto?.default_duration_seconds ?? generation?.default_duration_seconds,
  );
  const defaultDurationSeconds =
    Number.isInteger(rawDefaultDuration) && rawDefaultDuration >= 0 && rawDefaultDuration <= 120
      ? rawDefaultDuration
      : undefined;
  const defaultFormat = formatOptions([dto?.default_format ?? generation?.default_format])[0];
  return {
    providerInstanceId: provider.instanceId,
    providerName: provider.providerName,
    modelId,
    name: text(dto?.name) ?? modelId,
    kind,
    acceptsImages:
      inputModalities.includes("image") || /edit|i2v|img|upscale|qwen|minimax/iu.test(modelId),
    acceptsVideo: inputModalities.includes("video") || /v2v|video.edit/iu.test(modelId),
    status:
      explicitStatus === "available" || explicitStatus === "active"
        ? "available"
        : explicitStatus === "unavailable" || explicitStatus === "disabled"
          ? "unavailable"
          : "listed",
    ...(tokensPerSecond !== undefined ? { tokensPerSecond } : {}),
    ...(supportedSizes.length ? { supportedSizes } : {}),
    ...(supportedResolutions.length ? { supportedResolutions } : {}),
    ...(supportedDurationsSeconds.length ? { supportedDurationsSeconds } : {}),
    ...(supportedFormats.length ? { supportedFormats } : {}),
    ...(defaultSize ? { defaultSize } : {}),
    ...(defaultResolution ? { defaultResolution } : {}),
    ...(defaultDurationSeconds !== undefined ? { defaultDurationSeconds } : {}),
    ...(defaultFormat ? { defaultFormat } : {}),
  };
}

export function parseMediaModels(
  payload: unknown,
  provider: Pick<MediaProviderContext, "instanceId" | "providerName">,
): MediaModelDescriptor[] {
  const root = record(payload);
  const rows = Array.isArray(root?.data) ? root.data : Array.isArray(payload) ? payload : [];
  const models = new Map<string, MediaModelDescriptor>();
  for (const row of rows) {
    const model = mediaModelFromDto(row, provider as MediaProviderContext);
    if (model) models.set(`${model.providerInstanceId}/${model.kind}/${model.modelId}`, model);
  }
  return [...models.values()].sort((left, right) =>
    `${left.kind}/${left.modelId}`.localeCompare(`${right.kind}/${right.modelId}`),
  );
}

function providerOrigin(provider: MediaProviderContext): string {
  return new URL(provider.baseUrl).origin;
}

async function requestMedia(
  provider: MediaProviderContext,
  options: MediaRequestOptions & {
    readonly path: string;
    readonly method: "GET" | "POST";
    readonly body?: string;
    readonly timeoutMs: number;
    readonly maxRequestBytes?: number;
    readonly maxResponseBytes?: number;
    readonly maxRedirects?: number;
  },
): Promise<OutboundHttpResponse> {
  const request = options.request ?? outboundHttp.request.bind(outboundHttp);
  return request({
    url: `${provider.baseUrl}/${options.path}`,
    method: options.method,
    headers: {
      accept: "application/json",
      authorization: `Bearer ${provider.apiKey}`,
      ...provider.headers,
      ...(options.body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(options.body !== undefined ? { body: options.body } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
    policy: {
      service: `media:${provider.providerName}`,
      allowedOrigins: [providerOrigin(provider)],
      timeoutMs: options.timeoutMs,
      maxRequestBytes: options.maxRequestBytes ?? 64 * 1024,
      maxResponseBytes: options.maxResponseBytes ?? 2 * 1024 * 1024,
      maxRedirects: options.maxRedirects ?? 2,
      maxConcurrent: 4,
      maxQueued: 50,
    },
  });
}

function responsePayload(response: OutboundHttpResponse): unknown {
  return decodeOutboundJson(response, { maxDepth: 8, maxNodes: 5_000 });
}

function providerError(response: OutboundHttpResponse): Error {
  let detail = "";
  try {
    const payload = responsePayload(response);
    const error = record(record(payload)?.error);
    detail = text(error?.message) ?? text(record(payload)?.message) ?? "";
  } catch {
    // Non-JSON provider failures keep only their status code.
  }
  return new Error(
    `Media provider returned HTTP ${response.status}${detail ? `: ${detail.slice(0, 240)}` : ""}`,
  );
}

const mediaCatalogCache = new Map<string, MediaModelDescriptor[]>();

export async function listMediaModels(
  settings: ServerSettings,
  options: MediaRequestOptions = {},
): Promise<MediaListModelsResult> {
  const instances = Object.entries(settings.providerInstances).filter(
    ([, instance]) => instance.driver === "pi" && instance.enabled,
  );
  const results = await Promise.all(
    instances.map(async ([instanceId]) => {
      const typedInstanceId = instanceId as ProviderInstanceId;
      const provider = await resolveMediaProvider(settings, typedInstanceId, options).catch(
        () => undefined,
      );
      if (!provider) {
        return {
          models: [],
          errors: [
            {
              providerInstanceId: typedInstanceId,
              message: "Provider credentials or an OpenAI-compatible API URL are not configured.",
            },
          ],
        };
      }
      try {
        const response = await requestMedia(provider, {
          ...options,
          path: "models",
          method: "GET",
          timeoutMs: 8_000,
        });
        if (response.status !== 200) throw providerError(response);
        const models = parseMediaModels(responsePayload(response), provider);
        mediaCatalogCache.set(`${instanceId}:${provider.baseUrl}`, models);
        return { models, errors: [] };
      } catch (error) {
        const cached = mediaCatalogCache.get(`${instanceId}:${provider.baseUrl}`) ?? [];
        const message = error instanceof Error ? error.message.slice(0, 500) : "Catalog failed.";
        return {
          models: cached,
          errors: [
            {
              providerInstanceId: typedInstanceId,
              message:
                cached.length > 0 ? `Using the last successful catalog. ${message}` : message,
            },
          ],
        };
      }
    }),
  );
  return {
    models: results.flatMap((result) => result.models),
    errors: results.flatMap((result) => result.errors),
  };
}

function safeRemoteUrl(value: unknown): string | undefined {
  const candidate = text(value);
  if (!candidate || candidate.length > 4_096) return undefined;
  try {
    const url = new URL(candidate);
    if (url.username || url.password) return undefined;
    if (url.protocol === "https:") return url.href;
    if (url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname)) {
      return url.href;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function mediaAsset(value: unknown, kind: MediaGenerationKind): MediaGenerationAsset | undefined {
  if (typeof value === "string") {
    const url = safeRemoteUrl(value);
    return url ? { kind, mimeType: DEFAULT_MIME[kind], url } : undefined;
  }
  const dto = record(value);
  if (!dto) return undefined;
  const mimeType = text(dto.mime_type) ?? text(dto.mimeType) ?? DEFAULT_MIME[kind];
  const remoteUrl =
    safeRemoteUrl(dto.url) ??
    safeRemoteUrl(dto.video_url) ??
    safeRemoteUrl(dto.audio_url) ??
    safeRemoteUrl(dto.image_url);
  if (remoteUrl) return { kind, mimeType, url: remoteUrl };
  const base64 = text(dto.b64_json) ?? text(dto.base64);
  if (base64 && /^[A-Za-z0-9+/=\s]+$/u.test(base64)) {
    return { kind, mimeType, url: `data:${mimeType};base64,${base64.replace(/\s/gu, "")}` };
  }
  return undefined;
}

export function parseMediaGeneration(
  payload: unknown,
  kind: MediaGenerationKind,
): Pick<MediaGenerationResult, "status" | "assets" | "jobId" | "message"> {
  const root = record(payload) ?? {};
  const candidates: unknown[] = [];
  if (Array.isArray(root.data)) candidates.push(...root.data);
  if (Array.isArray(root.output)) candidates.push(...root.output);
  candidates.push(root.url, root.video_url, root.audio_url, root.image_url);
  for (const key of ["video", "image", "audio", "result"]) {
    if (root[key] !== undefined) candidates.push(root[key]);
  }
  const assets = candidates
    .map((candidate) => mediaAsset(candidate, kind))
    .filter((asset): asset is MediaGenerationAsset => asset !== undefined);
  const uniqueAssets = [...new Map(assets.map((asset) => [asset.url, asset])).values()];
  const remoteJobId =
    text(root.id) ?? text(root.job_id) ?? text(root.task_id) ?? text(root.request_id);
  const providerStatus = text(root.status)?.toLowerCase();
  if (uniqueAssets.length > 0 || providerStatus === "succeeded" || providerStatus === "completed") {
    return { status: "completed", assets: uniqueAssets, jobId: remoteJobId ?? randomUUID() };
  }
  if (providerStatus === "failed" || providerStatus === "cancelled") {
    const error = record(root.error);
    throw new Error(text(error?.message) ?? text(root.message) ?? "Media generation failed.");
  }
  return {
    status: "processing",
    assets: [],
    ...(remoteJobId ? { jobId: remoteJobId } : { jobId: randomUUID() }),
    ...(remoteJobId
      ? {}
      : {
          message: "The provider returned no asset or remote job id; do not retry automatically.",
        }),
  };
}

function generationBody(input: MediaGenerateInput): string {
  const images = input.attachments.filter((attachment) => attachment.mimeType.startsWith("image/"));
  const videos = input.attachments.filter((attachment) => attachment.mimeType.startsWith("video/"));
  const asDataUrl = (attachment: (typeof input.attachments)[number]) =>
    `data:${attachment.mimeType};base64,${attachment.dataBase64}`;
  const imageUrls = images.map(asDataUrl);
  const videoUrls = videos.map(asDataUrl);
  return JSON.stringify({
    model: input.modelId,
    prompt: input.prompt,
    ...(input.kind === "audio" ? { input: input.prompt, voice: "alloy" } : {}),
    ...(input.size ? { size: input.size } : {}),
    ...(input.resolution ? { resolution: input.resolution } : {}),
    ...(input.durationSeconds !== undefined ? { duration: input.durationSeconds } : {}),
    ...(input.format ? { format: input.format, response_format: input.format } : {}),
    ...(imageUrls.length > 0 ? { image: imageUrls[0], images: imageUrls } : {}),
    ...(videoUrls.length > 0 ? { video: videoUrls[0], videos: videoUrls } : {}),
  });
}

export async function generateMedia(
  settings: ServerSettings,
  input: MediaGenerateInput,
  options: MediaRequestOptions & { readonly smoke?: boolean } = {},
): Promise<MediaGenerationResult> {
  const provider = await resolveMediaProvider(settings, input.providerInstanceId, options);
  if (!provider) throw new Error("The selected media provider instance is unavailable.");
  options.signal?.throwIfAborted();
  const createdAt = new Date().toISOString();
  try {
    const response = await requestMedia(provider, {
      ...options,
      path: MEDIA_PATHS[input.kind],
      method: "POST",
      body: generationBody(input),
      timeoutMs: options.smoke
        ? 25_000
        : input.kind === "video"
          ? 600_000
          : input.kind === "image"
            ? 180_000
            : 60_000,
      ...(options.smoke ? { maxRedirects: 0 } : {}),
      maxRequestBytes: options.smoke ? 8 * 1024 : 192 * 1024 * 1024,
      maxResponseBytes: options.smoke ? 8 * 1024 * 1024 : 64 * 1024 * 1024,
    });
    if (response.status < 200 || response.status >= 300) throw providerError(response);
    const payload = responsePayload(response);
    const root = record(payload);
    const providerStatus = text(root?.status)?.toLowerCase();
    if (
      options.smoke &&
      (root?.error || /^(?:failed|cancelled|canceled|error)$/u.test(providerStatus ?? ""))
    ) {
      throw new Error("Media smoke check failed.");
    }
    const parsed = parseMediaGeneration(payload, input.kind);
    if (options.smoke && (response.status === 202 || QUEUED_STATUS.test(providerStatus ?? ""))) {
      return {
        providerInstanceId: input.providerInstanceId,
        modelId: input.modelId,
        kind: input.kind,
        createdAt,
        jobId: parsed.jobId,
        status: "processing",
        assets: [],
      };
    }
    return {
      providerInstanceId: input.providerInstanceId,
      modelId: input.modelId,
      kind: input.kind,
      createdAt,
      ...parsed,
    };
  } catch (error) {
    if (error instanceof OutboundHttpError && error.code === "timeout") {
      return {
        providerInstanceId: input.providerInstanceId,
        modelId: input.modelId,
        kind: input.kind,
        jobId: randomUUID(),
        status: "unknown",
        assets: [],
        message:
          "The request timed out. Generation and billing status are unknown; check the provider before retrying.",
        createdAt,
      };
    }
    throw error;
  }
}

export async function getMediaGeneration(
  settings: ServerSettings,
  input: MediaGetGenerationInput,
  options: MediaRequestOptions = {},
): Promise<MediaGenerationResult> {
  const provider = await resolveMediaProvider(settings, input.providerInstanceId, options);
  if (!provider) throw new Error("The selected media provider instance is unavailable.");
  const response = await requestMedia(provider, {
    ...options,
    path: `${MEDIA_PATHS[input.kind]}/${encodeURIComponent(input.jobId)}`,
    method: "GET",
    timeoutMs: 15_000,
  });
  if (response.status !== 200) throw providerError(response);
  const parsed = parseMediaGeneration(responsePayload(response), input.kind);
  return {
    providerInstanceId: input.providerInstanceId,
    modelId: "",
    kind: input.kind,
    createdAt: new Date().toISOString(),
    ...parsed,
    jobId: input.jobId,
  };
}

/** An exact-model, tool-free probe using the same account and HTTP boundary as media. */
export async function probeOpenAiTextModel(
  settings: ServerSettings,
  instanceId: ProviderInstanceId,
  modelId: string,
  options: MediaRequestOptions = {},
): Promise<"succeeded" | "queued" | "unconfirmed" | "unsupported"> {
  const provider = await resolveMediaProvider(settings, instanceId, options);
  if (!provider) return "unsupported";
  options.signal?.throwIfAborted();
  const response = await requestMedia(provider, {
    ...options,
    path: "chat/completions",
    method: "POST",
    body: JSON.stringify({
      model: modelId,
      messages: [{ role: "user", content: "Reply with the word OK." }],
      max_tokens: 32,
      stream: false,
    }),
    timeoutMs: 25_000,
    maxRedirects: 0,
  });
  if (response.status === 202) return "queued";
  if (response.status < 200 || response.status >= 300) throw providerError(response);
  const payload = record(responsePayload(response));
  if (!payload?.error && QUEUED_STATUS.test(text(payload?.status)?.toLowerCase() ?? ""))
    return "queued";
  if (payload?.error) throw new Error("Provider returned an error during the model check");
  const choice = Array.isArray(payload?.choices) ? record(payload.choices[0]) : undefined;
  const returnedModel = text(payload?.model);
  return (!returnedModel || returnedModel === modelId) &&
    Boolean(text(record(choice?.message)?.content))
    ? "succeeded"
    : "unconfirmed";
}
