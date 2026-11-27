export type Asset = Readonly<{
  id: string;
  kind: "image" | "video";
  url: string;
  mimeType: string;
  name: string;
}>;

export type LutPreset = "none" | "cinema" | "warm" | "cool" | "mono";

export const LUT_FILTERS: Record<LutPreset, string> = {
  none: "",
  cinema: "contrast(1.15) saturate(1.1) brightness(0.95) sepia(0.1)",
  warm: "sepia(0.3) saturate(1.2) brightness(1.05)",
  cool: "hue-rotate(180deg) saturate(1.1) brightness(0.95)",
  mono: "grayscale(1) contrast(1.1)",
};

export function applyLutFilter(preset: LutPreset): string {
  return LUT_FILTERS[preset] ?? "";
}

export function isVideoAsset(asset: Asset): asset is Asset & { kind: "video" } {
  return asset.kind === "video";
}

export function isImageAsset(asset: Asset): asset is Asset & { kind: "image" } {
  return asset.kind === "image";
}

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function formatTime(seconds: number): string {
  const total = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const wholeSeconds = Math.floor(total % 60);
  const centiseconds = Math.floor((total % 1) * 100);
  const suffix = `${String(wholeSeconds).padStart(2, "0")}.${String(centiseconds).padStart(2, "0")}`;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(wholeSeconds).padStart(2, "0")}.${String(centiseconds).padStart(2, "0")}`
    : `${minutes}:${suffix}`;
}

export function getSupportedVideoMimeType(): string | null {
  if (typeof MediaRecorder === "undefined") return null;
  const candidates = [
    "video/webm;codecs=vp9",
    "video/webm;codecs=vp8",
    "video/webm",
    "video/mp4;codecs=avc1.42E01E",
    "video/mp4",
  ];
  for (const mimeType of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(mimeType)) return mimeType;
    } catch {
      // Try the next browser codec.
    }
  }
  return null;
}

export interface ExportVideoOptions {
  canvas: HTMLCanvasElement;
  video: HTMLVideoElement;
  trimStart: number;
  trimEnd: number;
  audioElement: HTMLAudioElement | null;
  mimeType: string;
  filter: string;
  videoVolume?: number;
  audioVolume?: number;
  signal?: AbortSignal;
  onProgress?: (progress: number) => void;
}

/** Records actual canvas frames and one mixed audio stream for the selected trim range. */
export async function exportVideoFromCanvas(options: ExportVideoOptions): Promise<Blob> {
  const { canvas, video, trimStart, trimEnd, audioElement, mimeType, filter, signal, onProgress } =
    options;
  if (
    !Number.isFinite(trimStart) ||
    !Number.isFinite(trimEnd) ||
    trimStart < 0 ||
    trimEnd <= trimStart
  ) {
    throw new Error("The video trim range is invalid.");
  }
  if (typeof MediaRecorder === "undefined") throw new Error("MediaRecorder is unavailable.");
  if (typeof canvas.captureStream !== "function") throw new Error("Canvas capture is unavailable.");
  if (signal?.aborted) throw new DOMException("Export cancelled.", "AbortError");

  return new Promise<Blob>((resolve, reject) => {
    let frameTimer: ReturnType<typeof setTimeout> | undefined;
    let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
    let recorder: MediaRecorder | undefined;
    let audioContext: AudioContext | undefined;
    let canvasStream: MediaStream | undefined;
    let mixedStream: MediaStream | undefined;
    let videoSource: MediaElementAudioSourceNode | undefined;
    let audioSource: MediaElementAudioSourceNode | undefined;
    let destination: MediaStreamAudioDestinationNode | undefined;
    let settled = false;
    const chunks: BlobPart[] = [];

    const stopRecorder = () => {
      if (recorder && recorder.state !== "inactive") {
        try {
          recorder.stop();
        } catch {
          // The error event or final cleanup settles the export.
        }
      }
    };

    const cleanup = () => {
      if (frameTimer !== undefined) clearTimeout(frameTimer);
      if (fallbackTimer !== undefined) clearTimeout(fallbackTimer);
      signal?.removeEventListener("abort", abort);
      try {
        video.pause();
        audioElement?.pause();
      } catch {
        // Media elements can already be detached during renderer teardown.
      }
      videoSource?.disconnect();
      audioSource?.disconnect();
      destination?.disconnect();
      for (const track of mixedStream?.getTracks() ?? []) track.stop();
      for (const track of canvasStream?.getTracks() ?? []) track.stop();
      if (audioContext && audioContext.state !== "closed") void audioContext.close();
    };

    const finish = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(new Blob(chunks, { type: mimeType }));
    };
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      stopRecorder();
      cleanup();
      reject(error);
    };
    const abort = () => fail(new DOMException("Export cancelled.", "AbortError"));
    signal?.addEventListener("abort", abort, { once: true });

    void (async () => {
      try {
        const AudioContextConstructor =
          globalThis.AudioContext ??
          (globalThis as typeof globalThis & { webkitAudioContext?: typeof AudioContext })
            .webkitAudioContext;
        if (!AudioContextConstructor) throw new Error("AudioContext is unavailable.");
        audioContext = new AudioContextConstructor();
        await audioContext.resume();

        destination = audioContext.createMediaStreamDestination();
        const videoSourceNode = audioContext.createMediaElementSource(video);
        videoSource = videoSourceNode;
        const videoGain = audioContext.createGain();
        videoGain.gain.value = clamp(options.videoVolume ?? 1, 0, 1);
        videoSourceNode.connect(videoGain);
        videoGain.connect(destination);
        if (audioElement) {
          const audioSourceNode = audioContext.createMediaElementSource(audioElement);
          audioSource = audioSourceNode;
          const audioGain = audioContext.createGain();
          audioGain.gain.value = clamp(options.audioVolume ?? 1, 0, 1);
          audioSourceNode.connect(audioGain);
          audioGain.connect(destination);
        }

        canvas.width = video.videoWidth || 1280;
        canvas.height = video.videoHeight || 720;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("Canvas context is unavailable.");
        context.filter = filter || "none";

        canvasStream = canvas.captureStream(30);
        mixedStream = new MediaStream();
        for (const track of canvasStream.getVideoTracks()) mixedStream.addTrack(track);
        for (const track of destination.stream.getAudioTracks()) mixedStream.addTrack(track);
        recorder = new MediaRecorder(mixedStream, { mimeType });
        recorder.ondataavailable = (event) => {
          if (event.data.size > 0) chunks.push(event.data);
        };
        recorder.onstop = finish;
        recorder.onerror = (event) => fail(event);

        video.currentTime = trimStart;
        if (audioElement) audioElement.currentTime = trimStart;
        recorder.start(100);
        await video.play();
        if (audioElement) await audioElement.play();

        const draw = () => {
          if (settled) return;
          if (video.currentTime >= trimEnd || video.ended) {
            stopRecorder();
            return;
          }
          context.drawImage(video, 0, 0, canvas.width, canvas.height);
          onProgress?.(clamp((video.currentTime - trimStart) / (trimEnd - trimStart), 0, 1));
          frameTimer = setTimeout(draw, 1000 / 30);
        };
        fallbackTimer = setTimeout(stopRecorder, (trimEnd - trimStart) * 1000 + 1000);
        draw();
      } catch (error) {
        fail(error);
      }
    })();
  });
}
