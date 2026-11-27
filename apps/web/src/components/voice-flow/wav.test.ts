import { describe, expect, it } from "vitest";

import { encodePcm16Wav, floatToPcm16, mergeFloat32Chunks, writeWavHeader } from "./wav";

function readAscii(bytes: Uint8Array, start: number, length: number): string {
  return String.fromCharCode(...bytes.slice(start, start + length));
}

describe("voice-flow/wav", () => {
  it("merges float32 chunks in order", () => {
    const merged = mergeFloat32Chunks([
      new Float32Array([0.1, 0.2]),
      new Float32Array([0.3]),
      new Float32Array([0.4, 0.5]),
    ]);
    expect(Array.from(merged)).toEqual([
      expect.closeTo(0.1),
      expect.closeTo(0.2),
      expect.closeTo(0.3),
      expect.closeTo(0.4),
      expect.closeTo(0.5),
    ]);
  });

  it("clamps float samples to PCM16 range", () => {
    expect(floatToPcm16(1)).toBe(0x7fff);
    expect(floatToPcm16(-1)).toBe(-0x8000);
    expect(floatToPcm16(2)).toBe(0x7fff);
    expect(floatToPcm16(-2)).toBe(-0x8000);
    expect(floatToPcm16(0)).toBe(0);
    expect(floatToPcm16(Number.NaN)).toBe(0);
  });

  it("writes a valid PCM16 mono WAV header", () => {
    const buffer = new ArrayBuffer(44);
    const view = new DataView(buffer);
    writeWavHeader(view, 16000, 320, 1);
    const bytes = new Uint8Array(buffer);

    expect(readAscii(bytes, 0, 4)).toBe("RIFF");
    expect(readAscii(bytes, 8, 4)).toBe("WAVE");
    expect(readAscii(bytes, 12, 4)).toBe("fmt ");
    expect(readAscii(bytes, 36, 4)).toBe("data");
    expect(view.getUint32(4, true)).toBe(36 + 640);
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(16000);
    expect(view.getUint32(28, true)).toBe(32000);
    expect(view.getUint16(32, true)).toBe(2);
    expect(view.getUint16(34, true)).toBe(16);
    expect(view.getUint32(40, true)).toBe(640);
  });

  it("encodes PCM16 WAV bytes and duration", () => {
    const result = encodePcm16Wav([new Float32Array([0, 1, -1, 0.5])], 8000);
    expect(result.sampleRate).toBe(8000);
    expect(result.sampleCount).toBe(4);
    expect(result.durationMs).toBe(1);
    expect(result.bytes.byteLength).toBe(44 + 8);

    const view = new DataView(
      result.bytes.buffer,
      result.bytes.byteOffset,
      result.bytes.byteLength,
    );
    expect(readAscii(result.bytes, 0, 4)).toBe("RIFF");
    expect(view.getInt16(44, true)).toBe(0);
    expect(view.getInt16(46, true)).toBe(32767);
    expect(view.getInt16(48, true)).toBe(-32768);
    expect(view.getInt16(50, true)).toBe(16384);
  });

  it("rejects invalid sample rates", () => {
    expect(() => encodePcm16Wav([], 0)).toThrow(/sampleRate/);
    expect(() => encodePcm16Wav([], Number.NaN)).toThrow(/sampleRate/);
  });
});
