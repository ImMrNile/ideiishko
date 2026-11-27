import {
  DEFAULT_SERVER_SETTINGS,
  OPENAI_COMPATIBLE_API_KEY_ENV,
  OPENAI_COMPATIBLE_BASE_URL_ENV,
  type ProviderInstanceId,
  type ServerSettings,
} from "@iishko/contracts";
import {
  OutboundHttpError,
  type OutboundHttpRequest,
  type OutboundHttpResponse,
} from "@iishko/shared/outboundHttp";
import { describe, expect, it, vi } from "vitest";

import {
  classifyMediaModel,
  generateMedia,
  getMediaGeneration,
  listMediaModels,
  parseMediaGeneration,
  parseMediaModels,
} from "./mediaGeneration.ts";

const INSTANCE_ID = "pi_media" as ProviderInstanceId;
const PROVIDER = {
  instanceId: INSTANCE_ID,
  providerInstanceId: INSTANCE_ID,
  providerName: "Media account",
  baseUrl: "https://models.example.test/v1",
};

function settings(): ServerSettings {
  return {
    ...DEFAULT_SERVER_SETTINGS,
    providerInstances: {
      pi_media: {
        driver: "pi",
        displayName: "Media account",
        enabled: true,
        environment: [
          { name: OPENAI_COMPATIBLE_BASE_URL_ENV, value: PROVIDER.baseUrl, sensitive: false },
          { name: OPENAI_COMPATIBLE_API_KEY_ENV, value: "test-secret", sensitive: true },
        ],
      },
    },
  };
}

function response(status: number, body: unknown): OutboundHttpResponse {
  return {
    status,
    headers: new Headers({ "content-type": "application/json" }),
    body: new TextEncoder().encode(JSON.stringify(body)),
    url: PROVIDER.baseUrl,
  };
}

const CATALOG = {
  data: [
    {
      id: "zimage-turbo",
      status: "active",
      architecture: { input_modalities: ["text"] },
      supported_sizes: ["1024x1024", "1536x1024"],
      supported_formats: ["png", "webp"],
      default_size: "1024x1024",
      default_format: "png",
    },
    { id: "zimage-edit", architecture: { input_modalities: ["text", "image"] } },
    {
      id: "zvid-wan",
      status: "disabled",
      capabilities: {
        resolutions: ["720p", "1080p"],
        durations: [5, 10],
        formats: ["mp4", "webm"],
      },
      default_resolution: "720p",
      default_duration_seconds: 5,
    },
    { id: "naga-tts" },
    { id: "claude-fable-5-1" },
    { id: "smbs/ASR-1.7B" },
  ],
};

describe("media model discovery", () => {
  it("classifies generative models without admitting chat or transcription models", () => {
    expect(classifyMediaModel("zimage-turbo")).toBe("image");
    expect(classifyMediaModel("zvid-h3")).toBe("video");
    expect(classifyMediaModel("naga-tts")).toBe("audio");
    expect(classifyMediaModel("claude-fable-5-1")).toBeUndefined();
    expect(classifyMediaModel("smbs/ASR-1.7B")).toBeUndefined();
    expect(parseMediaModels(CATALOG, PROVIDER).map((model) => model.modelId)).toEqual([
      "naga-tts",
      "zimage-edit",
      "zimage-turbo",
      "zvid-wan",
    ]);
  });

  it("uses isolated custom credentials and reports real catalog metadata", async () => {
    const request = vi.fn(async (_input: OutboundHttpRequest) => response(200, CATALOG));
    const result = await listMediaModels(settings(), { request });
    expect(request).toHaveBeenCalledOnce();
    const input = request.mock.calls[0]![0];
    expect(new Headers(input.headers).get("authorization")).toBe("Bearer test-secret");
    expect(new Headers(input.headers).get("x-iishko-client")).toBeNull();
    expect(result.errors).toEqual([]);
    expect(result.models).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ modelId: "zimage-turbo", status: "available" }),
        expect.objectContaining({ modelId: "zimage-edit", acceptsImages: true }),
        expect.objectContaining({
          modelId: "zimage-turbo",
          supportedSizes: ["1024x1024", "1536x1024"],
          supportedFormats: ["png", "webp"],
          defaultSize: "1024x1024",
          defaultFormat: "png",
        }),
        expect.objectContaining({
          modelId: "zvid-wan",
          status: "unavailable",
          supportedResolutions: ["720p", "1080p"],
          supportedDurationsSeconds: [5, 10],
          supportedFormats: ["mp4", "webm"],
          defaultResolution: "720p",
          defaultDurationSeconds: 5,
        }),
      ]),
    );
  });

  it("keeps the last successful catalog during a temporary provider outage", async () => {
    const initialSettings = settings();
    const source = initialSettings.providerInstances.pi_media!;
    const cachedSettings: ServerSettings = {
      ...initialSettings,
      providerInstances: {
        pi_cache: {
          ...source,
          environment:
            source.environment?.map((entry) =>
              entry.name === OPENAI_COMPATIBLE_BASE_URL_ENV
                ? { ...entry, value: "https://cache.example.test/v1" }
                : entry,
            ) ?? [],
        },
      },
    };
    const request = vi
      .fn(async (_input: OutboundHttpRequest) => response(200, CATALOG))
      .mockImplementationOnce(async (_input: OutboundHttpRequest) => response(200, CATALOG))
      .mockImplementationOnce(async () => {
        throw new Error("Provider offline");
      });
    const first = await listMediaModels(cachedSettings, { request });
    const second = await listMediaModels(cachedSettings, { request });
    expect(second.models).toEqual(first.models);
    expect(second.errors[0]?.message).toContain("last successful catalog");
  });
});

describe("media generation", () => {
  it("parses OpenAI image data and preserves attachments in the request", async () => {
    const request = vi.fn(async (_input: OutboundHttpRequest) =>
      response(200, {
        created: 1,
        data: [{ b64_json: "aW1hZ2U=", mime_type: "image/png" }],
      }),
    );
    const result = await generateMedia(
      settings(),
      {
        providerInstanceId: INSTANCE_ID,
        modelId: "zimage-edit",
        kind: "image",
        prompt: "Add a blue background",
        attachments: [{ name: "source.png", mimeType: "image/png", dataBase64: "aW1hZ2U=" }],
        size: "1024x1024",
      },
      { request },
    );
    expect(result.status).toBe("completed");
    expect(result.assets).toEqual([
      { kind: "image", mimeType: "image/png", url: "data:image/png;base64,aW1hZ2U=" },
    ]);
    const input = request.mock.calls[0]![0];
    expect(String(input.url)).toBe("https://models.example.test/v1/images/generations");
    expect(JSON.parse(String(input.body))).toMatchObject({
      model: "zimage-edit",
      image: "data:image/png;base64,aW1hZ2U=",
      images: ["data:image/png;base64,aW1hZ2U="],
    });
  });

  it("keeps confirmed asynchronous video jobs pollable", async () => {
    const request = vi
      .fn(async (_input: OutboundHttpRequest) =>
        response(200, { id: "video-job", status: "queued" }),
      )
      .mockResolvedValueOnce(response(200, { id: "video-job", status: "queued" }))
      .mockResolvedValueOnce(
        response(200, {
          id: "video-job",
          status: "succeeded",
          data: [{ url: "https://cdn.example.test/result.mp4", mime_type: "video/mp4" }],
        }),
      );
    const created = await generateMedia(
      settings(),
      {
        providerInstanceId: INSTANCE_ID,
        modelId: "zvid-wan",
        kind: "video",
        prompt: "A calm ocean",
        attachments: [],
        resolution: "1080p",
        durationSeconds: 10,
        format: "mp4",
      },
      { request },
    );
    expect(created).toMatchObject({ status: "processing", jobId: "video-job" });
    expect(JSON.parse(String(request.mock.calls[0]![0].body))).toMatchObject({
      resolution: "1080p",
      duration: 10,
      format: "mp4",
      response_format: "mp4",
    });
    const completed = await getMediaGeneration(
      settings(),
      {
        providerInstanceId: INSTANCE_ID,
        kind: "video",
        jobId: created.jobId,
      },
      { request },
    );
    expect(completed.status).toBe("completed");
    expect(completed.assets[0]?.url).toBe("https://cdn.example.test/result.mp4");
    expect(String(request.mock.calls[1]![0].url)).toBe(
      "https://models.example.test/v1/video/generations/video-job",
    );
  });

  it("does not retry or claim failure after an ambiguous timeout", async () => {
    const request = vi.fn(async (_input: OutboundHttpRequest) => {
      throw new OutboundHttpError("timeout", "timed out");
    });
    const result = await generateMedia(
      settings(),
      {
        providerInstanceId: INSTANCE_ID,
        modelId: "zimage-turbo",
        kind: "image",
        prompt: "A blue square",
        attachments: [],
      },
      { request },
    );
    expect(result.status).toBe("unknown");
    expect(result.assets).toEqual([]);
    expect(request).toHaveBeenCalledOnce();
  });

  it("rejects unsafe remote asset locations", () => {
    const parsed = parseMediaGeneration(
      { data: [{ url: "http://169.254.169.254/private.mp4" }] },
      "video",
    );
    expect(parsed.assets).toEqual([]);
  });
});
