import { Option, Schema, SchemaIssue } from "effect";

import { IsoDateTime, NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas";
import { ProviderInstanceId } from "./providerInstance";

export const MediaGenerationKind = Schema.Literals(["image", "video", "audio"]);
export type MediaGenerationKind = typeof MediaGenerationKind.Type;

export const MediaModelDescriptor = Schema.Struct({
  providerInstanceId: ProviderInstanceId,
  providerName: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
  modelId: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  kind: MediaGenerationKind,
  acceptsImages: Schema.Boolean,
  acceptsVideo: Schema.Boolean,
  /** "listed" confirms catalog membership only; it is not a synthetic health probe. */
  status: Schema.Literals(["listed", "available", "unavailable"]),
  tokensPerSecond: Schema.optional(Schema.NullOr(Schema.Finite)),
  supportedSizes: Schema.optional(
    Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(32))).check(Schema.isMaxLength(32)),
  ),
  supportedResolutions: Schema.optional(
    Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(32))).check(Schema.isMaxLength(16)),
  ),
  supportedDurationsSeconds: Schema.optional(
    Schema.Array(NonNegativeInt.check(Schema.isLessThanOrEqualTo(120))).check(
      Schema.isMaxLength(16),
    ),
  ),
  supportedFormats: Schema.optional(
    Schema.Array(
      Schema.Literals(["png", "jpeg", "webp", "gif", "mp4", "webm", "mp3", "wav"]),
    ).check(Schema.isMaxLength(8)),
  ),
  defaultSize: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(32))),
  defaultResolution: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(32))),
  defaultDurationSeconds: Schema.optional(NonNegativeInt.check(Schema.isLessThanOrEqualTo(120))),
  defaultFormat: Schema.optional(
    Schema.Literals(["png", "jpeg", "webp", "gif", "mp4", "webm", "mp3", "wav"]),
  ),
});
export type MediaModelDescriptor = typeof MediaModelDescriptor.Type;

export const MediaListModelsInput = Schema.Struct({});
export type MediaListModelsInput = typeof MediaListModelsInput.Type;

export const MediaListModelsResult = Schema.Struct({
  models: Schema.Array(MediaModelDescriptor),
  errors: Schema.Array(
    Schema.Struct({
      providerInstanceId: ProviderInstanceId,
      message: TrimmedNonEmptyString.check(Schema.isMaxLength(500)),
    }),
  ),
});
export type MediaListModelsResult = typeof MediaListModelsResult.Type;

export const MEDIA_ATTACHMENT_MAX_BASE64_CHARS = 48 * 1024 * 1024;
export const MEDIA_GENERATION_MAX_ATTACHMENTS = 4;

export const MediaGenerationAttachment = Schema.Struct({
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
  mimeType: TrimmedNonEmptyString.check(
    Schema.isMaxLength(100),
    Schema.isPattern(/^(?:image|video)\//i),
  ),
  dataBase64: TrimmedNonEmptyString.check(Schema.isMaxLength(MEDIA_ATTACHMENT_MAX_BASE64_CHARS)),
});
export type MediaGenerationAttachment = typeof MediaGenerationAttachment.Type;

const MediaGenerationContentCheck = Schema.makeFilter(
  (input: {
    readonly prompt: string;
    readonly attachments: ReadonlyArray<MediaGenerationAttachment>;
  }) =>
    input.prompt.trim().length > 0 ||
    input.attachments.length > 0 ||
    new SchemaIssue.InvalidValue(Option.some(input), {
      message: "Media generation requires a prompt or at least one attachment.",
    }),
  { identifier: "MediaGenerationContent" },
);

export const MediaGenerateInput = Schema.Struct({
  providerInstanceId: ProviderInstanceId,
  modelId: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  kind: MediaGenerationKind,
  prompt: Schema.String.check(Schema.isMaxLength(12_000)),
  attachments: Schema.Array(MediaGenerationAttachment).check(
    Schema.isMaxLength(MEDIA_GENERATION_MAX_ATTACHMENTS),
  ),
  size: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(32))),
  resolution: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(32))),
  durationSeconds: Schema.optional(NonNegativeInt.check(Schema.isLessThanOrEqualTo(120))),
  format: Schema.optional(
    Schema.Literals(["png", "jpeg", "webp", "gif", "mp4", "webm", "mp3", "wav"]),
  ),
}).check(MediaGenerationContentCheck);
export type MediaGenerateInput = typeof MediaGenerateInput.Type;

export const MediaGenerationAsset = Schema.Struct({
  kind: MediaGenerationKind,
  mimeType: TrimmedNonEmptyString.check(Schema.isMaxLength(100)),
  url: TrimmedNonEmptyString.check(Schema.isMaxLength(MEDIA_ATTACHMENT_MAX_BASE64_CHARS + 256)),
  name: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(255))),
});
export type MediaGenerationAsset = typeof MediaGenerationAsset.Type;

export const MediaGenerationResult = Schema.Struct({
  providerInstanceId: ProviderInstanceId,
  modelId: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  kind: MediaGenerationKind,
  jobId: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  status: Schema.Literals(["completed", "processing", "unknown"]),
  assets: Schema.Array(MediaGenerationAsset),
  message: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(500))),
  createdAt: IsoDateTime,
});
export type MediaGenerationResult = typeof MediaGenerationResult.Type;

export const MediaGetGenerationInput = Schema.Struct({
  providerInstanceId: ProviderInstanceId,
  kind: MediaGenerationKind,
  jobId: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
});
export type MediaGetGenerationInput = typeof MediaGetGenerationInput.Type;
