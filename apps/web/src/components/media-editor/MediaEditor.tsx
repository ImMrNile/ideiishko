"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Slider } from "~/components/ui/slider";

import {
  applyLutFilter,
  exportVideoFromCanvas,
  formatTime,
  getSupportedVideoMimeType,
  isImageAsset,
  isVideoAsset,
  type Asset,
  type LutPreset,
} from "./mediaEditorLogic";

export interface MediaEditorLabels {
  selectAsset?: string;
  trimStart?: string;
  trimEnd?: string;
  lutPreset?: string;
  videoVolume?: string;
  audioVolume?: string;
  attachAudio?: string;
  exportVideo?: string;
  exporting?: string;
  cancelExport?: string;
  downloadImage?: string;
  exportUnsupported?: string;
  exportFailed?: string;
  noAssets?: string;
  duration?: string;
  currentTime?: string;
}

const DEFAULT_LABELS: Required<MediaEditorLabels> = {
  selectAsset: "Select asset",
  trimStart: "Trim start",
  trimEnd: "Trim end",
  lutPreset: "LUT preset",
  videoVolume: "Video volume",
  audioVolume: "Audio volume",
  attachAudio: "Attach audio file",
  exportVideo: "Export video",
  exporting: "Exporting",
  cancelExport: "Cancel export",
  downloadImage: "Download image",
  exportUnsupported: "Video export is not supported in this browser",
  exportFailed: "Export failed",
  noAssets: "No assets provided",
  duration: "Duration",
  currentTime: "Current time",
};

const DEFAULT_LUT_LABELS: Record<LutPreset, string> = {
  none: "None",
  cinema: "Cinema",
  warm: "Warm",
  cool: "Cool",
  mono: "Mono",
};

export interface MediaEditorProps {
  assets: ReadonlyArray<Asset>;
  onExport?: (blob: Blob) => void;
  labels?: Partial<MediaEditorLabels>;
  lutLabels?: Partial<Record<LutPreset, string>>;
  className?: string;
}

function downloadUrl(url: string, name: string, revoke = false) {
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  if (revoke) setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function MediaEditor({ assets, onExport, labels, lutLabels, className }: MediaEditorProps) {
  const text = { ...DEFAULT_LABELS, ...labels };
  const lutText = { ...DEFAULT_LUT_LABELS, ...lutLabels };
  const [selectedAssetId, setSelectedAssetId] = useState<string | null>(assets[0]?.id ?? null);
  const selectedAsset = assets.find((asset) => asset.id === selectedAssetId) ?? assets[0] ?? null;
  const [trimStart, setTrimStart] = useState(0);
  const [trimEnd, setTrimEnd] = useState(1);
  const [lutPreset, setLutPreset] = useState<LutPreset>("none");
  const [videoVolume, setVideoVolume] = useState(1);
  const [audioVolume, setAudioVolume] = useState(1);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [isExporting, setIsExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState(0);
  const [exportError, setExportError] = useState<string | null>(null);
  const [mediaElementEpoch, setMediaElementEpoch] = useState(0);

  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const exportAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!selectedAsset && assets[0]) setSelectedAssetId(assets[0].id);
  }, [assets, selectedAsset]);

  useEffect(() => {
    setTrimStart(0);
    setTrimEnd(1);
    setCurrentTime(0);
    setDuration(0);
    setExportError(null);
  }, [selectedAsset?.id]);

  useEffect(() => {
    if (videoRef.current) videoRef.current.volume = videoVolume;
    if (audioRef.current) audioRef.current.volume = audioVolume;
  }, [audioVolume, videoVolume, mediaElementEpoch]);

  useEffect(() => {
    return () => {
      exportAbortRef.current?.abort();
      if (audioUrl) URL.revokeObjectURL(audioUrl);
    };
  }, [audioUrl]);

  const handleAudioFile = useCallback((file: File | undefined) => {
    if (!file) return;
    setAudioUrl((current) => {
      if (current) URL.revokeObjectURL(current);
      return URL.createObjectURL(file);
    });
  }, []);

  const handleTimeUpdate = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    setCurrentTime(video.currentTime);
    const audio = audioRef.current;
    if (audio && Math.abs(audio.currentTime - video.currentTime) > 0.25) {
      audio.currentTime = video.currentTime;
    }
  }, []);

  const handleExport = useCallback(async () => {
    if (isExporting) {
      exportAbortRef.current?.abort();
      return;
    }
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!selectedAsset || !isVideoAsset(selectedAsset) || !video || !canvas || duration <= 0)
      return;
    const mimeType = getSupportedVideoMimeType();
    if (!mimeType) {
      setExportError(text.exportUnsupported);
      return;
    }

    const controller = new AbortController();
    exportAbortRef.current = controller;
    setIsExporting(true);
    setExportProgress(0);
    setExportError(null);
    try {
      const blob = await exportVideoFromCanvas({
        canvas,
        video,
        trimStart: duration * trimStart,
        trimEnd: duration * trimEnd,
        audioElement: audioRef.current,
        mimeType,
        filter: applyLutFilter(lutPreset),
        videoVolume,
        audioVolume,
        signal: controller.signal,
        onProgress: setExportProgress,
      });
      if (onExport) {
        onExport(blob);
      } else {
        downloadUrl(URL.createObjectURL(blob), `edited-${Date.now()}.webm`, true);
      }
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        setExportError(error instanceof Error ? error.message : text.exportFailed);
      }
    } finally {
      exportAbortRef.current = null;
      setIsExporting(false);
      // Chromium allows createMediaElementSource once per element. Fresh elements make
      // subsequent exports independent without leaking AudioContext instances.
      setMediaElementEpoch((epoch) => epoch + 1);
    }
  }, [
    audioVolume,
    duration,
    isExporting,
    lutPreset,
    onExport,
    selectedAsset,
    text.exportFailed,
    text.exportUnsupported,
    trimEnd,
    trimStart,
    videoVolume,
  ]);

  if (!selectedAsset) {
    return <div className={className}>{text.noAssets}</div>;
  }

  const videoSelected = isVideoAsset(selectedAsset);
  return (
    <div className={className} data-media-editor="">
      <div className="space-y-4">
        <div className="relative overflow-hidden rounded-lg bg-black">
          {videoSelected ? (
            // Generated media has no authored caption track.
            // oxlint-disable-next-line jsx-a11y/media-has-caption
            <video
              key={`${selectedAsset.id}:${mediaElementEpoch}`}
              ref={videoRef}
              src={selectedAsset.url}
              className="aspect-video w-full object-contain"
              style={{ filter: applyLutFilter(lutPreset) }}
              playsInline
              controls
              onLoadedMetadata={(event) => {
                setDuration(
                  Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0,
                );
                event.currentTarget.currentTime = 0;
              }}
              onTimeUpdate={handleTimeUpdate}
              onPlay={(event) => {
                const audio = audioRef.current;
                if (audio) {
                  audio.currentTime = event.currentTarget.currentTime;
                  void audio.play().catch(() => undefined);
                }
              }}
              onPause={() => audioRef.current?.pause()}
            />
          ) : (
            <img
              src={selectedAsset.url}
              alt={selectedAsset.name}
              className="max-h-[70vh] w-full object-contain"
              style={{ filter: applyLutFilter(lutPreset) }}
            />
          )}
          <canvas ref={canvasRef} className="hidden" aria-hidden="true" />
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <div>
            <span className="mb-1 block text-ui-sm text-muted-foreground">{text.selectAsset}</span>
            <Select value={selectedAsset.id} onValueChange={setSelectedAssetId}>
              <SelectTrigger aria-label={text.selectAsset}>
                <SelectValue />
              </SelectTrigger>
              <SelectPopup surface="settings">
                {assets.map((asset) => (
                  <SelectItem key={asset.id} value={asset.id}>
                    {asset.name}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
          <div>
            <span className="mb-1 block text-ui-sm text-muted-foreground">{text.lutPreset}</span>
            <Select value={lutPreset} onValueChange={(value) => setLutPreset(value as LutPreset)}>
              <SelectTrigger aria-label={text.lutPreset}>
                <SelectValue />
              </SelectTrigger>
              <SelectPopup surface="settings">
                {Object.entries(lutText).map(([value, label]) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
        </div>

        {videoSelected ? (
          <div className="space-y-4">
            <div className="flex justify-between text-ui-sm text-muted-foreground">
              <span>
                {text.currentTime}: {formatTime(currentTime)}
              </span>
              <span>
                {text.duration}: {formatTime(duration)}
              </span>
            </div>
            <label className="block space-y-1 text-ui-sm">
              <span>
                {text.trimStart}: {formatTime(duration * trimStart)}
              </span>
              <Slider
                value={trimStart}
                min={0}
                max={Math.max(0, trimEnd - 0.01)}
                step={0.01}
                aria-label={text.trimStart}
                onValueChange={(value) => {
                  setTrimStart(value);
                  if (videoRef.current) videoRef.current.currentTime = duration * value;
                }}
              />
            </label>
            <label className="block space-y-1 text-ui-sm">
              <span>
                {text.trimEnd}: {formatTime(duration * trimEnd)}
              </span>
              <Slider
                value={trimEnd}
                min={Math.min(1, trimStart + 0.01)}
                max={1}
                step={0.01}
                aria-label={text.trimEnd}
                onValueChange={setTrimEnd}
              />
            </label>
            <label className="block space-y-1 text-ui-sm">
              <span>
                {text.videoVolume}: {Math.round(videoVolume * 100)}%
              </span>
              <Slider
                value={videoVolume}
                min={0}
                max={1}
                step={0.01}
                aria-label={text.videoVolume}
                onValueChange={setVideoVolume}
              />
            </label>
            <label className="block space-y-1 text-ui-sm">
              <span>{text.attachAudio}</span>
              <input
                type="file"
                accept="audio/*"
                className="block w-full text-ui-sm"
                onChange={(event) => handleAudioFile(event.target.files?.[0])}
              />
            </label>
            {audioUrl ? (
              <>
                {/* oxlint-disable-next-line jsx-a11y/media-has-caption */}
                <audio
                  key={`${audioUrl}:${mediaElementEpoch}`}
                  ref={audioRef}
                  src={audioUrl}
                  className="hidden"
                />
                <label className="block space-y-1 text-ui-sm">
                  <span>
                    {text.audioVolume}: {Math.round(audioVolume * 100)}%
                  </span>
                  <Slider
                    value={audioVolume}
                    min={0}
                    max={1}
                    step={0.01}
                    aria-label={text.audioVolume}
                    onValueChange={setAudioVolume}
                  />
                </label>
              </>
            ) : null}
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          {videoSelected ? (
            <Button
              variant={isExporting ? "outline" : "default"}
              disabled={duration <= 0}
              onClick={() => void handleExport()}
            >
              {isExporting
                ? `${text.cancelExport} · ${Math.round(exportProgress * 100)}%`
                : text.exportVideo}
            </Button>
          ) : (
            <Button
              variant="outline"
              onClick={() => downloadUrl(selectedAsset.url, selectedAsset.name)}
            >
              {text.downloadImage}
            </Button>
          )}
          {exportError ? <span className="text-ui-sm text-destructive">{exportError}</span> : null}
        </div>
      </div>
    </div>
  );
}
