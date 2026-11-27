import type { ThreadId } from "@iishko/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { bytesToBase64, transcribeVoiceFlowRecording } from "./transcribe";

const ensureNativeApi = vi.fn();
vi.mock("~/nativeApi", () => ({ ensureNativeApi: () => ensureNativeApi() }));

const recording = {
  bytes: new Uint8Array([82, 73, 70, 70]),
  mimeType: "audio/wav" as const,
  sampleRate: 16000,
  durationMs: 1200,
};
const context = { cwd: "/tmp/project", provider: "codex" as const };

afterEach(() => ensureNativeApi.mockReset());

describe("voice-flow/transcribe", () => {
  it("encodes bytes to base64", () => {
    const bytes = new Uint8Array([0, 1, 2, 3, 255]);
    expect(bytesToBase64(bytes)).toBe(Buffer.from(bytes).toString("base64"));
  });

  it("calls the typed transcription bridge with WAV and provider context", async () => {
    const transcribeVoice = vi.fn(async () => ({ text: "hello world" }));
    ensureNativeApi.mockReturnValue({ server: { transcribeVoice } });
    const result = await transcribeVoiceFlowRecording(recording, {
      ...context,
      threadId: "t1" as ThreadId,
    });
    expect(transcribeVoice).toHaveBeenCalledWith({
      audioBase64: Buffer.from(recording.bytes).toString("base64"),
      mimeType: "audio/wav",
      sampleRateHz: 16000,
      durationMs: 1200,
      cwd: "/tmp/project",
      threadId: "t1",
      provider: "codex",
    });
    expect(result.text).toBe("hello world");
  });

  it("rejects an empty transcript instead of inserting empty composer text", async () => {
    ensureNativeApi.mockReturnValue({ server: { transcribeVoice: async () => ({ text: "  " }) } });
    await expect(transcribeVoiceFlowRecording(recording, context)).rejects.toThrow(
      "empty transcript",
    );
  });

  it("throws when transcription is unavailable", async () => {
    ensureNativeApi.mockReturnValue({ server: {} });
    await expect(transcribeVoiceFlowRecording(recording, context)).rejects.toThrow(
      "transcribeVoice missing",
    );
  });
});
