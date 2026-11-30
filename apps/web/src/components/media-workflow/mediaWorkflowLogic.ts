import type {
  MediaGenerationKind,
  MediaGenerationResult,
  MediaModelDescriptor,
} from "@iishko/contracts";

export const MEDIA_FILE_MAX_BYTES = 32 * 1024 * 1024;

export function describeMediaError(message: string, fallback: string): string {
  if (/^media:/u.test(message)) return message;
  if (/401|403|unauthor|invalid.{0,20}(?:key|token)|permission|authentication/iu.test(message)) {
    return "media:generationAuthError";
  }
  if (/429|rate.?limit|quota/iu.test(message)) return "media:generationRateLimited";
  if (
    /timeout|timed out|dns|enotfound|eai_again|network|econnrefused|fetch failed/iu.test(message)
  ) {
    return "media:generationConnectionError";
  }
  if (/500|502|503|504|5000|upstream|unavailable/iu.test(message)) {
    return "media:generationUnavailable";
  }
  return message.trim() || fallback;
}

export interface MediaWorkflowAsset {
  readonly id: string;
  readonly kind: MediaGenerationKind;
  readonly mimeType: string;
  readonly url: string;
  readonly name: string;
}

export interface MediaAttachmentDraft {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly dataBase64: string;
  readonly previewUrl: string;
}

export function mediaModelKey(model: MediaModelDescriptor): string {
  return `${model.providerInstanceId}::${model.kind}::${model.modelId}`;
}

export function selectDefaultMediaModel(
  models: ReadonlyArray<MediaModelDescriptor>,
  kind: MediaGenerationKind,
): MediaModelDescriptor | undefined {
  return (
    models.find((model) => model.kind === kind && model.status === "available") ??
    models.find((model) => model.kind === kind && model.status === "listed")
  );
}

export function isSupportedMediaFile(file: Pick<File, "type" | "size">): boolean {
  return (
    /^(?:image|video)\//u.test(file.type) && file.size > 0 && file.size <= MEDIA_FILE_MAX_BYTES
  );
}

export function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

export async function readMediaFileAsBase64(file: File): Promise<string> {
  return bytesToBase64(new Uint8Array(await file.arrayBuffer()));
}

export function canStartGeneration(input: {
  readonly model: MediaModelDescriptor | undefined;
  readonly prompt: string;
  readonly attachmentCount: number;
  readonly busy: boolean;
}): boolean {
  return (
    input.model !== undefined &&
    input.model.status !== "unavailable" &&
    !input.busy &&
    (input.prompt.trim().length > 0 || input.attachmentCount > 0)
  );
}

export function assetsFromGeneration(
  result: MediaGenerationResult,
  generationId = result.jobId,
): MediaWorkflowAsset[] {
  return result.assets.map((asset, index) => ({
    id: `${generationId}:${index}`,
    kind: asset.kind,
    mimeType: asset.mimeType,
    url: asset.url,
    name:
      asset.name ??
      `${result.kind}-${result.jobId.slice(0, 12)}.${extensionForMime(asset.mimeType)}`,
  }));
}

export function extensionForMime(mimeType: string): string {
  const normalized = mimeType.toLowerCase();
  if (normalized === "image/jpeg") return "jpg";
  if (normalized === "image/webp") return "webp";
  if (normalized === "video/webm") return "webm";
  if (normalized === "audio/wav") return "wav";
  if (normalized === "audio/mpeg") return "mp3";
  if (normalized === "audio/ogg") return "ogg";
  return normalized.startsWith("video/") ? "mp4" : normalized.startsWith("audio/") ? "mp3" : "png";
}
