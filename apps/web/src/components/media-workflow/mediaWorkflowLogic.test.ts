import type { MediaModelDescriptor } from "@iishko/contracts";
import { describe, expect, it } from "vitest";

import {
  assetsFromGeneration,
  bytesToBase64,
  canStartGeneration,
  isSupportedMediaFile,
  describeMediaError,
  mediaModelKey,
  selectDefaultMediaModel,
} from "./mediaWorkflowLogic";

const model = (status: "listed" | "available" | "unavailable"): MediaModelDescriptor => ({
  providerInstanceId: "pi_media" as MediaModelDescriptor["providerInstanceId"],
  providerName: "Media",
  modelId: "zimage-turbo",
  name: "zimage-turbo",
  kind: "image",
  acceptsImages: true,
  acceptsVideo: false,
  status,
});

describe("media workflow model selection", () => {
  it("prefers an explicitly available model and never selects unavailable by default", () => {
    expect(selectDefaultMediaModel([model("listed"), model("available")], "image")?.status).toBe(
      "available",
    );
    expect(selectDefaultMediaModel([model("unavailable")], "image")).toBeUndefined();
    expect(mediaModelKey(model("listed"))).toBe("pi_media::image::zimage-turbo");
  });

  it("requires content and a usable provider before a paid request", () => {
    expect(
      canStartGeneration({ model: model("listed"), prompt: "", attachmentCount: 0, busy: false }),
    ).toBe(false);
    expect(
      canStartGeneration({ model: model("listed"), prompt: "", attachmentCount: 1, busy: false }),
    ).toBe(true);
    expect(
      canStartGeneration({
        model: model("available"),
        prompt: "A scene",
        attachmentCount: 0,
        busy: true,
      }),
    ).toBe(false);
    expect(
      canStartGeneration({
        model: model("unavailable"),
        prompt: "A scene",
        attachmentCount: 0,
        busy: false,
      }),
    ).toBe(false);
  });
});

describe("media workflow files", () => {
  it("bounds input files and encodes bytes without a stack overflow", () => {
    expect(isSupportedMediaFile({ type: "image/png", size: 1024 })).toBe(true);
    expect(isSupportedMediaFile({ type: "text/plain", size: 1024 })).toBe(false);
    expect(isSupportedMediaFile({ type: "video/mp4", size: 33 * 1024 * 1024 })).toBe(false);
    expect(bytesToBase64(new Uint8Array([105, 109, 97, 103, 101]))).toBe("aW1hZ2U=");
  });

  it("adds completed generation assets to the local library", () => {
    expect(
      assetsFromGeneration({
        providerInstanceId: "pi_media" as MediaModelDescriptor["providerInstanceId"],
        modelId: "zimage-turbo",
        kind: "image",
        jobId: "job-1",
        status: "completed",
        assets: [{ kind: "image", mimeType: "image/png", url: "data:image/png;base64,aQ==" }],
        createdAt: "2026-01-01T00:00:00.000Z",
      }),
    ).toEqual([
      {
        id: "job-1:0",
        kind: "image",
        mimeType: "image/png",
        url: "data:image/png;base64,aQ==",
        name: "image-job-1.png",
      },
    ]);
  });
});

describe("media errors", () => {
  it("explains provider failures instead of exposing only an HTTP code", () => {
    expect(describeMediaError("HTTP 5000 upstream", "fallback")).toBe(
      "media:generationUnavailable",
    );
    expect(describeMediaError("HTTP 401 invalid API key", "fallback")).toBe(
      "media:generationAuthError",
    );
    expect(describeMediaError("HTTP 429 quota exceeded", "fallback")).toBe(
      "media:generationRateLimited",
    );
    expect(describeMediaError("socket timed out", "fallback")).toBe(
      "media:generationConnectionError",
    );
    expect(describeMediaError("unsupported output", "fallback")).toBe("unsupported output");
    expect(describeMediaError("", "fallback")).toBe("fallback");
  });
});
