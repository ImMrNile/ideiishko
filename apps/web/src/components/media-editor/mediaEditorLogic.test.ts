import { afterEach, describe, expect, it, vi } from "vitest";

import {
  applyLutFilter,
  clamp,
  exportVideoFromCanvas,
  formatTime,
  getSupportedVideoMimeType,
  isImageAsset,
  isVideoAsset,
  LUT_FILTERS,
  type Asset,
} from "./mediaEditorLogic";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("media editor helpers", () => {
  const image: Asset = {
    id: "img",
    kind: "image",
    url: "https://example.test/a.png",
    mimeType: "image/png",
    name: "a.png",
  };
  const video: Asset = {
    id: "vid",
    kind: "video",
    url: "https://example.test/a.webm",
    mimeType: "video/webm",
    name: "a.webm",
  };

  it("guards asset types and LUT presets", () => {
    expect(isImageAsset(image)).toBe(true);
    expect(isImageAsset(video)).toBe(false);
    expect(isVideoAsset(video)).toBe(true);
    expect(applyLutFilter("cinema")).toBe(LUT_FILTERS.cinema);
    expect(applyLutFilter("unknown" as never)).toBe("");
    expect(clamp(2, 0, 1)).toBe(1);
  });

  it("formats short and long timestamps", () => {
    expect(formatTime(5.5)).toBe("0:05.50");
    expect(formatTime(3661.25)).toBe("1:01:01.25");
    expect(formatTime(Number.NaN)).toBe("0:00.00");
  });

  it("selects a real browser codec or reports its absence", () => {
    vi.stubGlobal("MediaRecorder", undefined);
    expect(getSupportedVideoMimeType()).toBeNull();
    vi.stubGlobal("MediaRecorder", { isTypeSupported: () => true });
    expect(getSupportedVideoMimeType()).toBe("video/webm;codecs=vp9");
  });
});

describe("exportVideoFromCanvas", () => {
  it("records drawn frames, mixed audio and releases tracks", async () => {
    const audioTrack = { kind: "audio", stop: vi.fn() };
    const videoTrack = { kind: "video", stop: vi.fn() };
    class Stream {
      readonly tracks = new Set<typeof audioTrack>();
      addTrack(track: typeof audioTrack) {
        this.tracks.add(track);
      }
      getTracks() {
        return [...this.tracks];
      }
      getAudioTracks() {
        return this.getTracks().filter((track) => track.kind === "audio");
      }
      getVideoTracks() {
        return this.getTracks().filter((track) => track.kind === "video");
      }
    }
    vi.stubGlobal("MediaStream", Stream);

    class Recorder {
      static isTypeSupported() {
        return true;
      }
      state: "inactive" | "recording" = "inactive";
      ondataavailable: ((event: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      onerror: ((event: unknown) => void) | null = null;
      constructor(readonly stream: Stream) {}
      start() {
        this.state = "recording";
      }
      stop() {
        if (this.state === "inactive") return;
        this.state = "inactive";
        this.ondataavailable?.({ data: new Blob(["encoded"]) });
        queueMicrotask(() => this.onstop?.());
      }
    }
    vi.stubGlobal("MediaRecorder", Recorder);

    const destinationStream = new Stream();
    destinationStream.addTrack(audioTrack);
    const close = vi.fn().mockResolvedValue(undefined);
    class Context {
      state = "running";
      resume = vi.fn().mockResolvedValue(undefined);
      close = close;
      createMediaElementSource = vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() }));
      createMediaStreamDestination = vi.fn(() => ({
        stream: destinationStream,
        disconnect: vi.fn(),
      }));
      createGain = vi.fn(() => ({ gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() }));
    }
    vi.stubGlobal("AudioContext", Context);

    const canvasStream = new Stream();
    canvasStream.addTrack(videoTrack);
    const drawImage = vi.fn();
    const canvas = {
      width: 0,
      height: 0,
      captureStream: vi.fn(() => canvasStream),
      getContext: vi.fn(() => ({ filter: "", drawImage })),
    } as unknown as HTMLCanvasElement;
    const video = {
      currentTime: 0,
      videoWidth: 640,
      videoHeight: 360,
      ended: false,
      play: vi.fn().mockResolvedValue(undefined),
      pause: vi.fn(),
    } as unknown as HTMLVideoElement;
    const audio = {
      currentTime: 0,
      play: vi.fn().mockResolvedValue(undefined),
      pause: vi.fn(),
    } as unknown as HTMLAudioElement;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
      setTimeout(() => {
        video.currentTime += 0.005;
        callback(0);
      }, 0),
    );
    vi.stubGlobal("cancelAnimationFrame", clearTimeout);

    const blob = await exportVideoFromCanvas({
      canvas,
      video,
      trimStart: 0,
      trimEnd: 0.01,
      audioElement: audio,
      mimeType: "video/webm",
      filter: "grayscale(1)",
    });

    expect(blob.type).toBe("video/webm");
    expect(blob.size).toBeGreaterThan(0);
    expect(drawImage).toHaveBeenCalled();
    expect(videoTrack.stop).toHaveBeenCalled();
    expect(audioTrack.stop).toHaveBeenCalled();
    expect(close).toHaveBeenCalled();
  });

  it("rejects an invalid trim before touching media APIs", async () => {
    await expect(
      exportVideoFromCanvas({
        canvas: {} as HTMLCanvasElement,
        video: {} as HTMLVideoElement,
        trimStart: 2,
        trimEnd: 1,
        audioElement: null,
        mimeType: "video/webm",
        filter: "",
      }),
    ).rejects.toThrow("trim range");
  });
});
