// FILE: wav.ts
// Purpose: Encode recorded PCM audio chunks into a mono 16-bit WAV payload for voice transcription.
// Layer: Voice flow utility
// Exports: encodePcm16Wav, floatToPcm16, mergeFloat32Chunks, writeWavHeader

export interface Pcm16WavResult {
  readonly bytes: Uint8Array;
  readonly sampleRate: number;
  readonly sampleCount: number;
  readonly durationMs: number;
}

export function mergeFloat32Chunks(chunks: readonly Float32Array[]): Float32Array {
  const totalLength = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const merged = new Float32Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return merged;
}

export function floatToPcm16(sample: number): number {
  if (!Number.isFinite(sample)) return 0;
  const clamped = Math.max(-1, Math.min(1, sample));
  return clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
}

export function writeWavHeader(
  view: DataView,
  sampleRate: number,
  sampleCount: number,
  channels = 1,
): void {
  const bytesPerSample = 2;
  const blockAlign = channels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataSize = sampleCount * blockAlign;

  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeAscii(view, 36, "data");
  view.setUint32(40, dataSize, true);
}

export function encodePcm16Wav(
  chunks: readonly Float32Array[],
  sampleRate: number,
): Pcm16WavResult {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw new Error("sampleRate must be a positive number");
  }

  const samples = mergeFloat32Chunks(chunks);
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  writeWavHeader(view, sampleRate, samples.length, 1);

  let offset = 44;
  for (let i = 0; i < samples.length; i += 1) {
    view.setInt16(offset, floatToPcm16(samples[i] ?? 0), true);
    offset += 2;
  }

  const bytes = new Uint8Array(buffer);
  return {
    bytes,
    sampleRate,
    sampleCount: samples.length,
    durationMs: Math.round((samples.length / sampleRate) * 1000),
  };
}

function writeAscii(view: DataView, offset: number, value: string): void {
  for (let i = 0; i < value.length; i += 1) {
    view.setUint8(offset + i, value.charCodeAt(i));
  }
}
