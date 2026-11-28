import {
  DEFAULT_SERVER_SETTINGS,
  OPENAI_COMPATIBLE_API_KEY_ENV,
  OPENAI_COMPATIBLE_BASE_URL_ENV,
  type MediaGenerationResult,
  type MediaModelDescriptor,
  type ProviderListModelsInput,
} from "@iishko/contracts";
import { expect, it, vi } from "vitest";

import { makeTelegramModelPort } from "./models.ts";

const instanceId = "custom";
const settings = {
  ...DEFAULT_SERVER_SETTINGS,
  providerInstances: {
    ...DEFAULT_SERVER_SETTINGS.providerInstances,
    [instanceId]: {
      driver: "pi" as const,
      enabled: true,
      environment: [
        { name: OPENAI_COMPATIBLE_API_KEY_ENV, value: "mock-key" },
        { name: OPENAI_COMPATIBLE_BASE_URL_ENV, value: "https://models.example.test/v1" },
      ],
    },
  },
};
const video: MediaModelDescriptor = {
  providerInstanceId: instanceId,
  providerName: "Custom",
  modelId: "clip",
  name: "Clip",
  kind: "video",
  acceptsImages: false,
  acceptsVideo: false,
  status: "listed",
  supportedDurationsSeconds: [10, 4, 5],
  supportedResolutions: ["1080p", "720p", "480p"],
};
const resolution: MediaGenerationResult = {
  providerInstanceId: instanceId,
  modelId: video.modelId,
  kind: "video",
  status: "processing",
  assets: [],
  jobId: "job",
  createdAt: "2026-01-01T00:00:00.000Z",
};

it("keeps catalog discovery read-only and routes a check to exactly the selected account and model", async () => {
  const discoverText = vi.fn(async (input: ProviderListModelsInput) => ({
    models:
      input.instanceId === instanceId
        ? [
            { slug: "openai-compatible-custom/vendor/chat", name: "Chat" },
            { slug: "openai-compatible-custom/clip", name: "Clip" },
            { slug: "openai-compatible-custom/vendor/chat", name: "Chat duplicate" },
          ]
        : [],
  }));
  const discoverMedia = vi.fn(async () => ({
    models: [video, { ...video, modelId: "i2v-edit" }],
    errors: [],
  }));
  const probeOpenAiText = vi.fn(async () => "succeeded" as const);
  const generateMedia = vi.fn(async () => resolution);
  const generateText = vi.fn(async () => false);
  const port = makeTelegramModelPort({
    readSettings: async () => settings,
    discoverText,
    discoverMedia,
    probeOpenAiText,
    generateText,
    generateMedia,
  });
  const signal = new AbortController().signal;
  const catalog = await port.listModels(signal);
  expect(catalog.incomplete).toBe(false);
  expect(
    catalog.models.map(({ kind, modelId, checkable }) => ({ kind, modelId, checkable })),
  ).toEqual([
    { kind: "text", modelId: "openai-compatible-custom/vendor/chat", checkable: true },
    { kind: "video", modelId: "clip", checkable: true },
    { kind: "video", modelId: "i2v-edit", checkable: false },
  ]);
  expect(probeOpenAiText).not.toHaveBeenCalled();
  expect(generateMedia).not.toHaveBeenCalled();
  discoverText.mockClear();
  discoverMedia.mockClear();
  const scoped = await port.listModels(signal, { instanceId, kind: "text" });
  expect(discoverText).toHaveBeenCalledExactlyOnceWith(
    { provider: "pi", instanceId, refresh: "if-stale" },
    signal,
  );
  expect(discoverMedia).not.toHaveBeenCalled();
  expect(
    scoped.models.every((model) => model.instanceId === instanceId && model.kind === "text"),
  ).toBe(true);
  const [text, clip, edit] = catalog.models;
  await expect(port.checkModel(text!, signal)).resolves.toBe("succeeded");
  expect(probeOpenAiText).toHaveBeenCalledExactlyOnceWith(settings, instanceId, "vendor/chat", {
    signal,
    useGatewaySession: true,
  });
  await expect(port.checkModel(clip!, signal)).resolves.toBe("queued");
  expect(generateMedia).toHaveBeenCalledExactlyOnceWith(
    settings,
    {
      providerInstanceId: instanceId,
      modelId: "clip",
      kind: "video",
      attachments: [],
      durationSeconds: 4,
      resolution: "480p",
      prompt: "A static blue circle on a white background.",
    },
    { signal, smoke: true, useGatewaySession: true },
  );
  await expect(port.checkModel(edit!, signal)).resolves.toBe("unsupported");
  expect(generateMedia).toHaveBeenCalledOnce();
  expect(generateText).not.toHaveBeenCalled();
  generateMedia.mockResolvedValue({ ...resolution, status: "completed" });
  await expect(port.checkModel(clip!, signal)).resolves.toBe("unconfirmed");
  generateMedia.mockResolvedValue({
    ...resolution,
    status: "completed",
    assets: [{ kind: "video", mimeType: "video/mp4", url: "https://cdn.example.test/asset.mp4" }],
  });
  await expect(port.checkModel(clip!, signal)).resolves.toBe("succeeded");
});
