"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useRouter } from "@tanstack/react-router";
import { useTranslation } from "~/i18n";
import { IISHKO_OPEN_STUDIO_EVENT } from "~/components/agentTaskLauncher.logic";
import { ensureNativeApi } from "~/nativeApi";
import { useAppSettings } from "~/appSettings";
import { disabledModelIdsForInstance } from "~/lib/providerModelVisibility";
import { Button } from "~/components/ui/button";
import { Menu, MenuTrigger, MenuItem, MenuSeparator, MenuGroup } from "~/components/ui/menu";
import { ComposerPickerMenuPopup } from "~/components/chat/ComposerPickerMenuPopup";
import { ChevronDownIcon } from "~/lib/icons";
import { MediaEditor } from "~/components/media-editor/MediaEditor";
import { VoiceFlowButton } from "~/components/voice-flow/VoiceFlowButton";
import { useWorkspacePathsStore } from "~/workspacePathsStore";
import { WorkflowGraph } from "~/components/workflow-graph";
import {
  CameraIcon,
  CircleCheckIcon,
  CodeIcon,
  DownloadIcon,
  FileIcon,
  FolderIcon,
  KanbanIcon,
  ListTodoIcon,
  PlayOutlineIcon,
  WorkflowIcon,
} from "~/lib/icons";
import {
  addChild,
  addReference,
  appendNodeVariant,
  createEmptyWorkflowGraphState,
  createVariant,
  createWorkflowId,
  getNodeAsset,
  getParentAsset,
  removeNode,
  updateNodePrompt,
  type WorkflowAsset,
  type WorkflowGraphState,
  type WorkflowNode,
} from "~/components/workflow-graph/workflowGraphLogic";
import {
  mediaModelKey,
  selectDefaultMediaModel,
  isSupportedMediaFile,
  readMediaFileAsBase64,
  canStartGeneration,
  assetsFromGeneration,
  type MediaWorkflowAsset,
  type MediaAttachmentDraft,
} from "./mediaWorkflowLogic";
import {
  STUDIO_GRAPH_STORAGE_KEY,
  STUDIO_TAB_ITEMS,
  assetToAttachment,
  downloadWorkflowAsset,
  loadWorkflowGraphState,
  mergeWorkflowAssets,
  readFileAsDataUrl,
  runStudioQCChecks,
  saveWorkflowGraphState,
  workflowAssetsFromAttachments,
  workflowAssetsFromMediaAssets,
  type StudioTabId,
  type StudioTabItem,
} from "./studioWorkflow";
import { studioObjectUrls, useStudioUiStore } from "./studioUiStore";
import type {
  MediaGenerationKind,
  MediaModelDescriptor,
  MediaGenerationResult,
  MediaGenerateInput,
  MediaGetGenerationInput,
} from "@iishko/contracts";

interface PendingJob {
  jobId: string;
  providerInstanceId: MediaModelDescriptor["providerInstanceId"];
  kind: MediaGenerationKind;
  modelId: string;
}

function revokeAttachmentUrls(attachments: MediaAttachmentDraft[]) {
  attachments.forEach((attachment) => {
    URL.revokeObjectURL(attachment.previewUrl);
  });
}

function makeAssetId(): string {
  return `asset_${crypto.randomUUID()}`;
}

export function MediaWorkflowIsland({ mode = "island" }: { mode?: "island" | "route" }) {
  const { t } = useTranslation();
  const { settings } = useAppSettings();
  const router = useRouter();
  const pathname = useLocation({ select: (location) => location.pathname });
  const routeMode = mode === "route";
  const showPanel = useStudioUiStore((state) => state.open);
  const setShowPanel = useStudioUiStore((state) => state.setOpen);
  const [workflowMenuOpen, setWorkflowMenuOpen] = useState(false);
  const activeTab = useStudioUiStore((state) => state.activeTab);
  const setActiveTab = useStudioUiStore((state) => state.setActiveTab);
  const kind = useStudioUiStore((state) => state.kind);
  const setKind = useStudioUiStore((state) => state.setKind);
  const prompt = useStudioUiStore((state) => state.prompt);
  const setPrompt = useStudioUiStore((state) => state.setPrompt);
  const [models, setModels] = useState<ReadonlyArray<MediaModelDescriptor>>([]);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [modelsReloadKey, setModelsReloadKey] = useState(0);
  const [generationOptions, setGenerationOptions] = useState({
    size: "auto",
    resolution: "auto",
    duration: "auto",
    format: "auto",
  });
  const selectedKey = useStudioUiStore((state) => state.selectedKey);
  const setSelectedKey = useStudioUiStore((state) => state.setSelectedKey);
  const attachments = useStudioUiStore((state) => state.attachments);
  const setAttachments = useStudioUiStore((state) => state.setAttachments);
  const [busy, setBusy] = useState(false);
  const [busyNodeIds, setBusyNodeIds] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<MediaGenerationResult | null>(null);
  const generatedAssets = useStudioUiStore((state) => state.generatedAssets);
  const setGeneratedAssets = useStudioUiStore((state) => state.setGeneratedAssets);
  const [pendingJob, setPendingJob] = useState<PendingJob | null>(null);
  const [workflowGraph, setWorkflowGraph] = useState<WorkflowGraphState>(() =>
    createEmptyWorkflowGraphState(),
  );
  const [selectedExportId, setSelectedExportId] = useState<string | null>(null);
  const objectUrlsRef = studioObjectUrls;
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const referenceInputRef = useRef<HTMLInputElement | null>(null);
  const editorRef = useRef<HTMLElement | null>(null);
  const voiceCwd = useWorkspacePathsStore(
    (state) => state.chatWorkspaceRoot ?? state.studioWorkspaceRoot,
  );

  const workflowAssets = useMemo(
    () =>
      mergeWorkflowAssets(
        workflowAssetsFromMediaAssets(generatedAssets),
        workflowAssetsFromAttachments(attachments),
      ),
    [generatedAssets, attachments],
  );
  const storyboardNodes = useMemo(
    () =>
      workflowGraph.nodeOrder
        .map((id) => workflowGraph.nodes[id])
        .filter((node): node is WorkflowNode => node?.kind === "generation"),
    [workflowGraph],
  );
  const imageAssets = useMemo(
    () => generatedAssets.filter((asset) => asset.kind === "image"),
    [generatedAssets],
  );
  const videoAssets = useMemo(
    () => generatedAssets.filter((asset) => asset.kind === "video"),
    [generatedAssets],
  );
  const busyNodeIdsList = useMemo(
    () => Object.keys(busyNodeIds).filter((id) => busyNodeIds[id]),
    [busyNodeIds],
  );
  const activeGenerationCount = busyNodeIdsList.length + Number(busy) + Number(Boolean(pendingJob));

  useEffect(() => {
    const openStudio = () => {
      setShowPanel(true);
      if (pathname !== "/workflow") router.history.push("/workflow");
    };
    window.addEventListener(IISHKO_OPEN_STUDIO_EVENT, openStudio);
    return () => window.removeEventListener(IISHKO_OPEN_STUDIO_EVENT, openStudio);
  }, [pathname, router, setShowPanel]);

  useEffect(() => {
    const loaded = loadWorkflowGraphState(
      typeof window !== "undefined" ? window.localStorage : null,
    );
    if (loaded) setWorkflowGraph(loaded);
  }, []);

  useEffect(() => {
    saveWorkflowGraphState(
      typeof window !== "undefined" ? window.localStorage : null,
      workflowGraph,
      workflowAssets,
      STUDIO_GRAPH_STORAGE_KEY,
    );
  }, [workflowGraph, workflowAssets]);

  useEffect(() => {
    let cancelled = false;
    ensureNativeApi()
      .media.listModels({})
      .then((next) => {
        if (cancelled) return;
        setModels([...next.models]);
        setModelsError(next.errors[0]?.message ?? null);
      })
      .catch(() => {
        if (cancelled) return;
        setModels([]);
        setModelsError(t("media:loadFailed"));
      });
    return () => {
      cancelled = true;
    };
  }, [t, modelsReloadKey]);

  const visibleModels = useMemo(
    () =>
      models.filter(
        (model) =>
          !disabledModelIdsForInstance(settings, model.providerInstanceId).has(model.modelId),
      ),
    [models, settings],
  );
  const selectedModel =
    visibleModels.find((model) => mediaModelKey(model) === selectedKey && model.kind === kind) ??
    selectDefaultMediaModel(visibleModels, kind);
  const generationOptionValues = useMemo(() => {
    const withDefault = (
      values: readonly string[] | undefined,
      fallback: string[],
      defaultValue?: string,
    ) => [
      ...new Set([
        ...(defaultValue ? [defaultValue] : []),
        ...(values?.length ? values : fallback),
      ]),
    ];
    return {
      sizes: withDefault(
        selectedModel?.supportedSizes,
        ["1024x1024", "1024x1536", "1536x1024"],
        selectedModel?.defaultSize,
      ),
      resolutions: withDefault(
        selectedModel?.supportedResolutions,
        ["720p", "1080p"],
        selectedModel?.defaultResolution,
      ),
      durations: [
        ...new Set([
          ...(selectedModel?.defaultDurationSeconds !== undefined
            ? [selectedModel.defaultDurationSeconds]
            : []),
          ...(selectedModel?.supportedDurationsSeconds?.length
            ? selectedModel.supportedDurationsSeconds
            : [5, 10]),
        ]),
      ],
      formats: selectedModel?.supportedFormats?.length
        ? selectedModel.supportedFormats
        : kind === "video"
          ? (["mp4"] as const)
          : kind === "image"
            ? (["png", "jpeg", "webp"] as const)
            : (["mp3"] as const),
    };
  }, [kind, selectedModel]);

  useEffect(() => {
    setGenerationOptions({ size: "auto", resolution: "auto", duration: "auto", format: "auto" });
  }, [kind, selectedModel?.modelId, selectedModel?.providerInstanceId]);

  useEffect(() => {
    if (!selectedExportId && generatedAssets[0]) setSelectedExportId(generatedAssets[0].id);
    if (selectedExportId && !generatedAssets.some((asset) => asset.id === selectedExportId)) {
      setSelectedExportId(generatedAssets[0]?.id ?? null);
    }
  }, [generatedAssets, selectedExportId]);

  const addAttachments = useCallback(
    async (files: FileList | File[]) => {
      const next: MediaAttachmentDraft[] = [];
      for (const file of Array.from(files)) {
        if (!isSupportedMediaFile(file)) {
          setError(t("media:unsupportedFile"));
          continue;
        }
        try {
          const dataBase64 = await readMediaFileAsBase64(file);
          const previewUrl = URL.createObjectURL(file);
          objectUrlsRef.current.add(previewUrl);
          next.push({
            id: `att_${crypto.randomUUID()}`,
            name: file.name,
            mimeType: file.type || "application/octet-stream",
            dataBase64,
            previewUrl,
          });
        } catch {
          setError(t("media:unsupportedFile"));
        }
      }
      if (next.length) setAttachments((prev) => [...prev, ...next]);
    },
    [t],
  );

  const removeAttachment = useCallback((id: string) => {
    setAttachments((prev) => {
      const target = prev.find((attachment) => attachment.id === id);
      if (target) {
        objectUrlsRef.current.delete(target.previewUrl);
        URL.revokeObjectURL(target.previewUrl);
      }
      return prev.filter((attachment) => attachment.id !== id);
    });
  }, []);

  const handleFileClick = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const handleFileChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      if (e.target.files) void addAttachments(e.target.files);
      e.target.value = "";
    },
    [addAttachments],
  );

  const createGenerationInput = useCallback(
    (
      model: MediaModelDescriptor,
      inputPrompt: string,
      inputAttachments: Array<{ name: string; mimeType: string; dataBase64: string }>,
    ): MediaGenerateInput => {
      const size = generationOptions.size === "auto" ? model.defaultSize : generationOptions.size;
      const resolution =
        generationOptions.resolution === "auto"
          ? model.defaultResolution
          : generationOptions.resolution;
      const duration =
        generationOptions.duration === "auto"
          ? model.defaultDurationSeconds
          : Number(generationOptions.duration);
      const format =
        generationOptions.format === "auto" ? model.defaultFormat : generationOptions.format;
      return {
        providerInstanceId: model.providerInstanceId,
        modelId: model.modelId,
        kind,
        prompt: inputPrompt.trim(),
        attachments: inputAttachments,
        ...(kind === "image" && size ? { size } : {}),
        ...(kind === "video" && resolution ? { resolution } : {}),
        ...(kind === "video" && duration !== undefined ? { durationSeconds: duration } : {}),
        ...(format ? { format: format as NonNullable<MediaGenerateInput["format"]> } : {}),
      };
    },
    [generationOptions, kind],
  );

  const runGenerate = useCallback(
    async (input: {
      prompt: string;
      attachments: Array<{ name: string; mimeType: string; dataBase64: string }>;
      nodeId?: string;
    }) => {
      if (!selectedModel) return;
      if (
        !canStartGeneration({
          model: selectedModel,
          prompt: input.prompt,
          attachmentCount: input.attachments.length,
          busy: input.nodeId ? Boolean(busyNodeIds[input.nodeId]) : busy,
        })
      ) {
        return;
      }
      if (input.nodeId) setBusyNodeIds((prev) => ({ ...prev, [input.nodeId!]: true }));
      else setBusy(true);
      setError(null);
      setResult(null);
      setPendingJob(null);
      try {
        const api = ensureNativeApi();
        const res = await api.media.generate(
          createGenerationInput(selectedModel, input.prompt, input.attachments),
        );
        if (res.status === "completed") {
          setResult(res);
          const assets = assetsFromGeneration(res);
          if (assets.length) {
            setGeneratedAssets((current) => [...assets, ...current]);
            setSelectedExportId((prev) => prev ?? assets[0]?.id ?? null);
            if (input.nodeId) {
              setWorkflowGraph((current) => {
                let next = current;
                for (const asset of assets) {
                  next = appendNodeVariant(next, input.nodeId!, createVariant(asset.id), true);
                }
                return next;
              });
            }
          }
        } else if (res.status === "processing") {
          setPendingJob({
            jobId: res.jobId,
            providerInstanceId: selectedModel.providerInstanceId,
            kind,
            modelId: selectedModel.modelId,
          });
        } else {
          setError(res.message ?? t("media:unknown"));
        }
      } catch {
        setError(t("media:generationFailed"));
      } finally {
        if (input.nodeId) setBusyNodeIds((prev) => ({ ...prev, [input.nodeId!]: false }));
        else setBusy(false);
      }
    },
    [busy, busyNodeIds, createGenerationInput, kind, selectedModel, t],
  );

  const startGeneration = useCallback(async () => {
    await runGenerate({
      prompt,
      attachments: attachments.map((a) => ({
        name: a.name,
        mimeType: a.mimeType,
        dataBase64: a.dataBase64,
      })),
    });
  }, [attachments, prompt, runGenerate]);

  const handleGenerateNode = useCallback(
    async (node: WorkflowNode, parentAsset: WorkflowAsset | null) => {
      const nodePrompt = node.prompt.trim() || prompt.trim();
      const nodeAttachments: Array<{ name: string; mimeType: string; dataBase64: string }> = [];
      if (parentAsset) {
        const converted = await assetToAttachment(parentAsset);
        if (converted) nodeAttachments.push(converted);
      }
      await runGenerate({ prompt: nodePrompt, attachments: nodeAttachments, nodeId: node.id });
    },
    [prompt, runGenerate],
  );

  const handleAddStoryboardShot = useCallback(() => {
    setWorkflowGraph((current) => addChild(current, null));
  }, []);

  const handleStoryboardPromptChange = useCallback((nodeId: string, value: string) => {
    setWorkflowGraph((current) => updateNodePrompt(current, nodeId, value));
  }, []);

  const handleRemoveStoryboardShot = useCallback((nodeId: string) => {
    setWorkflowGraph((current) => removeNode(current, nodeId));
  }, []);

  const handleWorkflowImportFile = useCallback(
    async (file: File, kind: "image" | "video") => {
      try {
        const dataBase64Url = await readFileAsDataUrl(file);
        const previewUrl = dataBase64Url;
        const attachment: MediaAttachmentDraft = {
          id: `wf_${createWorkflowId()}`,
          name: file.name || (kind === "video" ? "dropped-video" : "dropped-image"),
          mimeType: file.type || (kind === "video" ? "video/mp4" : "image/png"),
          dataBase64: dataBase64Url.includes(",")
            ? (dataBase64Url.split(",")[1] ?? "")
            : dataBase64Url,
          previewUrl,
        };
        setAttachments((prev) => [...prev, attachment]);
        setWorkflowGraph((prev) => {
          const variant = createVariant(attachment.id);
          return addReference(prev, {
            title: attachment.name,
            variants: [variant],
            selectedVariantId: variant.id,
          });
        });
        setActiveTab("workflow");
      } catch {
        setError(t("media:unsupportedFile"));
      }
    },
    [setActiveTab, setAttachments, t],
  );

  const refreshProcessing = useCallback(async () => {
    if (!pendingJob) return;
    try {
      const api = ensureNativeApi();
      const input: MediaGetGenerationInput = {
        providerInstanceId: pendingJob.providerInstanceId,
        kind: pendingJob.kind,
        jobId: pendingJob.jobId,
      };
      const res = await api.media.getGeneration(input);
      if (res.status === "completed") {
        setResult(res);
        const assets = assetsFromGeneration(res);
        if (assets.length) {
          setGeneratedAssets((current) => [...assets, ...current]);
          setSelectedExportId((prev) => prev ?? assets[0]?.id ?? null);
        }
        setPendingJob(null);
      } else if (res.status === "unknown") {
        setError(res.message ?? t("media:unknown"));
        setPendingJob(null);
      }
    } catch {
      setError(t("media:generationFailed"));
      setPendingJob(null);
    }
  }, [pendingJob, t]);

  const downloadAsset = useCallback((asset: MediaWorkflowAsset) => {
    downloadWorkflowAsset(asset);
  }, []);

  const handleExportedVideo = useCallback((blob: Blob) => {
    const url = URL.createObjectURL(blob);
    objectUrlsRef.current.add(url);
    const extension = blob.type.includes("mp4") ? "mp4" : "webm";
    const asset: MediaWorkflowAsset = {
      id: makeAssetId(),
      kind: "video",
      mimeType: blob.type || "video/webm",
      url,
      name: `edited-${Date.now()}.${extension}`,
    };
    setGeneratedAssets((current) => [asset, ...current]);
    setSelectedExportId(asset.id);
    requestAnimationFrame(() => editorRef.current?.scrollIntoView({ block: "start" }));
  }, []);

  const editorAssets = useMemo(
    () =>
      [
        ...generatedAssets,
        ...attachments.map((attachment) => ({
          id: attachment.id,
          kind: attachment.mimeType.startsWith("video/") ? ("video" as const) : ("image" as const),
          mimeType: attachment.mimeType,
          url: attachment.previewUrl,
          name: attachment.name,
        })),
      ].filter(
        (asset): asset is MediaWorkflowAsset & { kind: "image" | "video" } =>
          asset.kind === "image" || asset.kind === "video",
      ),
    [attachments, generatedAssets],
  );

  const openRoute = useCallback(() => {
    setShowPanel(true);
    if (pathname !== "/workflow") router.history.push("/workflow");
  }, [pathname, router, setShowPanel]);
  const closeRoute = useCallback(() => {
    setShowPanel(false);
    if (routeMode) router.history.push("/");
  }, [routeMode, router, setShowPanel]);

  const handleWorkflowAction = useCallback(
    (action: "new" | "import" | "open" | "edit" | "close") => {
      setWorkflowMenuOpen(false);
      switch (action) {
        case "new":
          revokeAttachmentUrls(attachments);
          objectUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
          objectUrlsRef.current.clear();
          setKind("image");
          setPrompt("");
          setAttachments([]);
          setResult(null);
          setGeneratedAssets([]);
          setPendingJob(null);
          setError(null);
          setWorkflowGraph(createEmptyWorkflowGraphState());
          setActiveTab("workflow");
          openRoute();
          break;
        case "import":
          handleFileClick();
          setActiveTab("assets");
          openRoute();
          break;
        case "open":
          openRoute();
          break;
        case "edit":
          setActiveTab("edit");
          openRoute();
          requestAnimationFrame(() => editorRef.current?.scrollIntoView({ block: "start" }));
          break;
        case "close":
          closeRoute();
          break;
      }
    },
    [attachments, handleFileClick, openRoute, closeRoute],
  );

  const canGenerate = canStartGeneration({
    model: selectedModel,
    prompt,
    attachmentCount: attachments.length,
    busy,
  });

  const qcChecks = useMemo(
    () =>
      runStudioQCChecks({
        prompt,
        attachmentCount: attachments.length,
        generatedAssetCount: generatedAssets.length,
        hasCompletedResult: result?.status === "completed" || generatedAssets.length > 0,
      }),
    [attachments.length, generatedAssets.length, prompt, result?.status],
  );

  const selectedExportAsset =
    generatedAssets.find((asset) => asset.id === selectedExportId) ?? null;

  const modelPicker = (
    <section className="space-y-3">
      <label className="block text-ui-sm font-medium text-foreground">{t("media:model")}</label>
      {modelsError && (
        <div className="flex items-center gap-2">
          <p className="text-ui-sm text-destructive">{modelsError}</p>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setModelsReloadKey((value) => value + 1)}
          >
            {t("media:retry")}
          </Button>
        </div>
      )}
      {models.length === 0 && !modelsError && (
        <p className="text-ui-sm text-muted-foreground">{t("media:notConfigured")}</p>
      )}
      {models.length > 0 && (
        <Menu>
          <MenuTrigger
            render={
              <Button variant="outline" size="default" className="text-ui w-full justify-start">
                {selectedModel
                  ? `${selectedModel.providerName} · ${selectedModel.name} (${selectedModel.status === "available" ? t("media:statusAvailable") : selectedModel.status === "listed" ? t("media:listed") : t("media:statusUnavailable")})`
                  : t("media:noModels")}
              </Button>
            }
          />
          <ComposerPickerMenuPopup align="start" side="bottom" className="w-72 max-w-[90vw]">
            <MenuGroup>
              {visibleModels
                .filter((model) => model.kind === kind)
                .map((model) => (
                  <MenuItem
                    key={mediaModelKey(model)}
                    disabled={model.status === "unavailable"}
                    onClick={() => setSelectedKey(mediaModelKey(model))}
                  >
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate">
                        {model.providerName} · {model.name}
                      </span>
                      <span className="text-ui-xs text-muted-foreground">
                        {model.status === "available"
                          ? t("media:statusAvailable")
                          : model.status === "listed"
                            ? t("media:listed")
                            : t("media:statusUnavailable")}
                      </span>
                    </span>
                  </MenuItem>
                ))}
            </MenuGroup>
          </ComposerPickerMenuPopup>
        </Menu>
      )}
    </section>
  );

  const generationSettingsControl = selectedModel ? (
    <section className="grid gap-4 rounded-2xl border border-[var(--color-border)] bg-background p-4 sm:grid-cols-2 xl:grid-cols-4">
      {kind === "image" ? (
        <label
          className="flex min-w-0 flex-col gap-1.5 text-ui-xs font-medium"
          htmlFor="studio-image-size"
        >
          {t("media:imageSize")}
          <select
            id="studio-image-size"
            className="h-9 w-full min-w-0 rounded-lg border border-[var(--color-border)] bg-background px-3 text-ui-sm"
            value={generationOptions.size}
            onChange={(event) =>
              setGenerationOptions((current) => ({ ...current, size: event.target.value }))
            }
          >
            <option value="auto">{t("media:providerDefault")}</option>
            {generationOptionValues.sizes.map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {kind === "video" ? (
        <>
          <label
            className="flex min-w-0 flex-col gap-1.5 text-ui-xs font-medium"
            htmlFor="studio-video-resolution"
          >
            {t("media:videoResolution")}
            <select
              id="studio-video-resolution"
              className="h-9 w-full min-w-0 rounded-lg border border-[var(--color-border)] bg-background px-3 text-ui-sm"
              value={generationOptions.resolution}
              onChange={(event) =>
                setGenerationOptions((current) => ({ ...current, resolution: event.target.value }))
              }
            >
              <option value="auto">{t("media:providerDefault")}</option>
              {generationOptionValues.resolutions.map((resolution) => (
                <option key={resolution} value={resolution}>
                  {resolution}
                </option>
              ))}
            </select>
          </label>
          <label
            className="flex min-w-0 flex-col gap-1.5 text-ui-xs font-medium"
            htmlFor="studio-video-duration"
          >
            {t("media:videoDuration")}
            <select
              id="studio-video-duration"
              className="h-9 w-full min-w-0 rounded-lg border border-[var(--color-border)] bg-background px-3 text-ui-sm"
              value={generationOptions.duration}
              onChange={(event) =>
                setGenerationOptions((current) => ({ ...current, duration: event.target.value }))
              }
            >
              <option value="auto">{t("media:providerDefault")}</option>
              {generationOptionValues.durations.map((duration) => (
                <option key={duration} value={duration}>
                  {duration} {t("media:seconds")}
                </option>
              ))}
            </select>
          </label>
        </>
      ) : null}
      <label
        className="flex min-w-0 flex-col gap-1.5 text-ui-xs font-medium"
        htmlFor="studio-media-format"
      >
        {t("media:outputFormat")}
        <select
          id="studio-media-format"
          className="h-9 w-full min-w-0 rounded-lg border border-[var(--color-border)] bg-background px-3 text-ui-sm"
          value={generationOptions.format}
          onChange={(event) =>
            setGenerationOptions((current) => ({ ...current, format: event.target.value }))
          }
        >
          <option value="auto">{t("media:providerDefault")}</option>
          {generationOptionValues.formats.map((format) => (
            <option key={format} value={format}>
              {format}
            </option>
          ))}
        </select>
      </label>
    </section>
  ) : null;

  const voiceFlowControl = (
    <VoiceFlowButton
      transcription={{
        provider: "codex",
        cwd: voiceCwd ?? "/",
      }}
      onTranscription={(text) => setPrompt((current) => (current ? `${current} ${text}` : text))}
      disabled={busy}
      className="text-ui-sm"
    />
  );

  const promptActions = (
    <div className="flex flex-wrap items-center justify-between gap-3 sm:gap-4">
      {voiceFlowControl}
      <Button
        variant="default"
        size="lg"
        className="px-5 text-ui"
        onClick={() => void startGeneration()}
        disabled={!canGenerate}
      >
        {busy ? t("media:generating") : t("media:generate")}
      </Button>
    </div>
  );

  const handleReferenceUpload = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const files = e.target.files;
      if (!files) return;
      for (const file of Array.from(files)) {
        if (!isSupportedMediaFile(file)) {
          setError(t("media:unsupportedFile"));
          continue;
        }
        try {
          const dataBase64 = await readMediaFileAsBase64(file);
          const previewUrl = URL.createObjectURL(file);
          objectUrlsRef.current.add(previewUrl);
          const attachment: MediaAttachmentDraft = {
            id: `att_${crypto.randomUUID()}`,
            name: file.name,
            mimeType: file.type || "application/octet-stream",
            dataBase64,
            previewUrl,
          };
          setAttachments((prev) => [...prev, attachment]);
          const nodeId = createWorkflowId();
          setWorkflowGraph((prev) => {
            const base = {
              ...prev,
              nodes: {
                ...prev.nodes,
                [nodeId]: {
                  id: nodeId,
                  kind: "reference" as const,
                  title: file.name || "Reference",
                  x: 48 + prev.nodeOrder.length * 24,
                  y: 48 + prev.nodeOrder.length * 24,
                  parentId: null,
                  prompt: "",
                  variants: [createVariant(attachment.id)],
                  selectedVariantId: null,
                },
              },
              nodeOrder: [...prev.nodeOrder, nodeId],
            };
            base.nodes[nodeId] = {
              ...base.nodes[nodeId]!,
              selectedVariantId: base.nodes[nodeId]!.variants[0]?.id ?? null,
            };
            return base;
          });
        } catch {
          setError(t("media:unsupportedFile"));
        }
      }
      e.target.value = "";
    },
    [t],
  );

  const studioTabIcon = (icon: StudioTabItem["icon"]) => {
    switch (icon) {
      case "workflow":
        return <WorkflowIcon className="size-3.5" aria-hidden="true" />;
      case "file":
        return <FileIcon className="size-3.5" aria-hidden="true" />;
      case "storyboard":
        return <KanbanIcon className="size-3.5" aria-hidden="true" />;
      case "folder":
        return <FolderIcon className="size-3.5" aria-hidden="true" />;
      case "image":
        return <CameraIcon className="size-3.5" aria-hidden="true" />;
      case "video":
        return <PlayOutlineIcon className="size-3.5" aria-hidden="true" />;
      case "queue":
        return <ListTodoIcon className="size-3.5" aria-hidden="true" />;
      case "check":
        return <CircleCheckIcon className="size-3.5" aria-hidden="true" />;
      case "code":
        return <CodeIcon className="size-3.5" aria-hidden="true" />;
      case "download":
        return <DownloadIcon className="size-3.5" aria-hidden="true" />;
    }
  };

  const tabButton = (tab: StudioTabItem) => (
    <Button
      key={tab.id}
      variant={activeTab === tab.id ? "default" : "ghost"}
      size="sm"
      className="text-ui-sm gap-1.5 rounded-full px-3 py-1.5 whitespace-nowrap"
      onClick={() => setActiveTab(tab.id)}
      role="tab"
      aria-selected={activeTab === tab.id}
      aria-controls={`studio-panel-${tab.id}`}
    >
      {studioTabIcon(tab.icon)}
      {tab.label}
    </Button>
  );

  const renderGeneratedAssetGallery = (
    assets: ReadonlyArray<MediaWorkflowAsset>,
    emptyMessage: string,
  ) => (
    <div className="space-y-3">
      {assets.length === 0 ? (
        <p className="text-ui-sm text-muted-foreground">{emptyMessage}</p>
      ) : (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
          {assets.map((asset) => (
            <div key={asset.id} className="rounded-xl border border-[var(--color-border)] p-2">
              {asset.kind === "image" ? (
                <img
                  src={asset.url}
                  alt={asset.name}
                  className="h-28 w-full rounded-lg object-cover"
                />
              ) : asset.kind === "video" ? (
                // Generated media has no authored caption track.
                // oxlint-disable-next-line jsx-a11y/media-has-caption
                <video src={asset.url} className="h-28 w-full rounded-lg object-cover" controls />
              ) : (
                <div className="flex h-28 items-center justify-center rounded-lg bg-[var(--color-surface)] text-ui-xs text-muted-foreground">
                  {asset.mimeType}
                </div>
              )}
              <div className="mt-2 flex items-center justify-between gap-2">
                <span className="truncate text-ui-xs">{asset.name}</span>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t("media:download")}
                  onClick={() => downloadAsset(asset)}
                >
                  <DownloadIcon className="size-3.5" aria-hidden="true" />
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );

  return (
    <>
      {!routeMode && (
        <div
          className="relative flex shrink-0 items-center gap-1"
          role="region"
          aria-label={t("media:title")}
        >
          <Button
            variant="ghost"
            size="sm"
            className={`gap-1.5 rounded-full px-3 py-2 text-ui-sm hover:bg-white/10 hover:!text-white ${
              pathname === "/workflow"
                ? "bg-white/15 text-white ring-1 ring-inset ring-white/40"
                : "text-white/70"
            }`}
            aria-label={t("media:workflow")}
            aria-current={pathname === "/workflow" ? "page" : undefined}
            onClick={openRoute}
          >
            <svg
              className="size-4"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <path d="M9 11l3 3L22 4" />
              <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
            </svg>
            <span className="hidden whitespace-nowrap lg:inline">{t("media:workflow")}</span>
          </Button>
          <Menu open={workflowMenuOpen} onOpenChange={setWorkflowMenuOpen}>
            <MenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="rounded-full text-white/70 hover:bg-white/10 hover:!text-white"
                  aria-label={`${t("media:workflow")} menu`}
                >
                  <ChevronDownIcon className="size-4" />
                </Button>
              }
            />
            <ComposerPickerMenuPopup align="center" side="bottom" sideOffset={6} className="w-48">
              <MenuGroup>
                <MenuItem onClick={() => handleWorkflowAction("new")}>
                  {t("media:newWorkflow")}
                </MenuItem>
                <MenuItem onClick={() => handleWorkflowAction("import")}>
                  {t("media:importWorkflow")}
                </MenuItem>
                <MenuItem onClick={() => handleWorkflowAction("open")}>
                  {t("media:openWorkflow")}
                </MenuItem>
                <MenuSeparator />
                <MenuItem onClick={() => handleWorkflowAction("edit")}>{t("media:edit")}</MenuItem>
                <MenuItem onClick={() => handleWorkflowAction("close")}>
                  {t("media:close")}
                </MenuItem>
              </MenuGroup>
            </ComposerPickerMenuPopup>
          </Menu>
        </div>
      )}

      {routeMode && (
        <div
          data-studio-workflow-panel=""
          className="relative z-auto flex h-full min-h-0 w-full flex-col overflow-y-auto bg-background pt-[calc(var(--app-top-notch-clearance,2.75rem)+1rem)] sm:pt-[calc(var(--app-top-notch-clearance,2.75rem)+1.5rem)]"
        >
          <div className="mx-auto flex w-full max-w-6xl items-center gap-3 px-3 pb-3 sm:px-6 sm:pb-5 lg:px-8">
            <div
              className="flex min-w-0 flex-1 gap-2 overflow-x-auto rounded-2xl border border-[var(--color-border)] bg-card p-2 shadow-sm [scrollbar-width:none]"
              role="tablist"
              aria-label={t("media:workflow")}
            >
              {STUDIO_TAB_ITEMS.map(tabButton)}
            </div>
            <Button
              variant="ghost"
              size="icon"
              className="text-ui-sm shrink-0 rounded-xl"
              onClick={closeRoute}
              aria-label={t("media:close")}
            >
              <svg
                className="size-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <path d="M18 6 6 18M6 6l12 12" />
              </svg>
            </Button>
          </div>

          <div
            className="mx-auto w-full max-w-6xl flex-1 px-3 pb-8 sm:px-6 sm:pb-10 lg:px-8 lg:pb-12"
            id={`studio-panel-${activeTab}`}
            role="tabpanel"
          >
            <div className="rounded-2xl border border-[var(--color-border)] bg-card p-4 shadow-sm sm:p-6 lg:p-8">
              {activeTab === "workflow" && (
                <div className="space-y-6 sm:space-y-8">
                  <div className="grid gap-6 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)] lg:gap-8">
                    <section className="space-y-5 rounded-2xl border border-[var(--color-border)] bg-background p-4 sm:p-5">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <Button
                          variant={kind === "image" ? "default" : "outline"}
                          size="default"
                          onClick={() => setKind("image")}
                          aria-pressed={kind === "image"}
                        >
                          {t("media:image")}
                        </Button>
                        <Button
                          variant={kind === "video" ? "default" : "outline"}
                          size="default"
                          onClick={() => setKind("video")}
                          aria-pressed={kind === "video"}
                        >
                          {t("media:video")}
                        </Button>
                        <input
                          ref={referenceInputRef}
                          type="file"
                          multiple
                          accept="image/*,video/*,audio/*"
                          className="hidden"
                          onChange={(e) => void handleReferenceUpload(e)}
                        />
                        <Button
                          variant="outline"
                          size="default"
                          className="text-ui-sm"
                          onClick={() => referenceInputRef.current?.click()}
                        >
                          {t("media:importWorkflow")}
                        </Button>
                      </div>

                      {modelPicker}
                    </section>

                    <section className="space-y-4 rounded-2xl border border-[var(--color-border)] bg-background p-4 sm:p-5">
                      <label className="block text-ui font-medium" htmlFor="studio-prompt">
                        {t("media:prompt")}
                      </label>
                      <textarea
                        id="studio-prompt"
                        className="min-h-36 w-full resize-y rounded-xl border border-[var(--color-border)] bg-transparent px-4 py-3 text-ui outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] sm:min-h-44"
                        value={prompt}
                        onChange={(e) => setPrompt(e.target.value)}
                        placeholder={
                          kind === "image"
                            ? t("media:promptPlaceholder")
                            : t("media:promptPlaceholderVideo")
                        }
                      />
                    </section>
                  </div>

                  {generationSettingsControl}

                  <section className="space-y-4">
                    <h2 className="text-ui-lg font-medium">{t("media:workflow")}</h2>
                    <WorkflowGraph
                      value={workflowGraph}
                      onChange={setWorkflowGraph}
                      assets={workflowAssets}
                      onGenerate={(node, parentAsset) => void handleGenerateNode(node, parentAsset)}
                      onImportFile={(file, kind) => void handleWorkflowImportFile(file, kind)}
                      labels={{
                        addReference: t("media:addMedia"),
                        addFrame: t("media:addShot"),
                        generate: t("media:generate"),
                        prompt: t("media:prompt"),
                        delete: t("media:remove"),
                        connect: "Connect",
                        cancelConnect: "Cancel",
                        output: "Output",
                        input: "Input",
                        emptyCanvas: t("media:emptyAssets"),
                        parentVariant: "Parent",
                        download: t("media:download"),
                        noParent: "—",
                        cycleError: "Cycle",
                        missingParentOutput: "No parent output",
                      }}
                    />
                  </section>

                  {error && <p className="text-ui-sm text-destructive">{error}</p>}
                  {pendingJob && (
                    <section className="space-y-3 rounded-xl border border-[var(--color-border)] p-4 sm:p-5">
                      <p className="text-ui-sm font-medium">{t("media:processing")}</p>
                      <p className="text-ui-xs break-all text-muted-foreground">
                        {pendingJob.jobId}
                      </p>
                      <Button
                        variant="outline"
                        size="sm"
                        className="text-ui-sm"
                        onClick={() => void refreshProcessing()}
                      >
                        {t("media:refresh")}
                      </Button>
                    </section>
                  )}

                  <footer
                    data-workflow-footer=""
                    className="rounded-2xl border border-[var(--color-border)] bg-background px-4 py-5 sm:px-6 sm:py-6"
                  >
                    {promptActions}
                  </footer>
                </div>
              )}

              {activeTab === "brief" && (
                <div className="mx-auto w-full max-w-4xl space-y-6 sm:space-y-8">
                  <section className="space-y-5 rounded-2xl border border-[var(--color-border)] bg-background p-4 sm:p-6">
                    <div className="space-y-2">
                      <label className="block text-ui-lg font-medium" htmlFor="studio-brief">
                        {t("media:brief")}
                      </label>
                      <p className="text-ui-sm text-muted-foreground">
                        {t("media:briefDescription")}
                      </p>
                    </div>
                    <textarea
                      id="studio-brief"
                      className="min-h-56 w-full resize-y rounded-xl border border-[var(--color-border)] bg-transparent px-4 py-3 text-ui outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] sm:min-h-64"
                      value={prompt}
                      onChange={(e) => setPrompt(e.target.value)}
                      placeholder={t("media:briefPlaceholder")}
                    />
                  </section>
                  <section className="rounded-2xl border border-[var(--color-border)] bg-background p-4 sm:p-6">
                    {modelPicker}
                    <div className="mt-6 flex justify-end border-t border-[var(--color-border)] pt-5">
                      {voiceFlowControl}
                    </div>
                  </section>
                </div>
              )}

              {activeTab === "storyboard" && (
                <div className="space-y-3">
                  <Button
                    variant="outline"
                    size="sm"
                    className="text-ui-sm"
                    onClick={handleAddStoryboardShot}
                  >
                    {t("media:addShot")}
                  </Button>
                  {storyboardNodes.length === 0 ? (
                    <p className="text-ui-sm text-muted-foreground">{t("media:emptyStoryboard")}</p>
                  ) : (
                    <div className="grid gap-3 md:grid-cols-2">
                      {storyboardNodes.map((node, index) => {
                        const asset = getNodeAsset(workflowGraph, node.id, workflowAssets);
                        const parentAsset = getParentAsset(workflowGraph, node.id, workflowAssets);
                        const canGenerateShot = canStartGeneration({
                          model: selectedModel,
                          prompt: node.prompt.trim() || prompt,
                          attachmentCount: parentAsset ? 1 : 0,
                          busy: Boolean(busyNodeIds[node.id]),
                        });
                        return (
                          <section
                            key={node.id}
                            className="space-y-3 rounded-xl border border-[var(--color-border)] p-3"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <h3 className="min-w-0 flex-1 truncate text-ui-sm font-medium">
                                {index + 1}. {node.title}
                              </h3>
                              <Button
                                variant="ghost"
                                size="icon-xs"
                                aria-label={`${t("media:removeShot")}: ${node.title}`}
                                onClick={() => handleRemoveStoryboardShot(node.id)}
                              >
                                <svg
                                  className="size-3.5"
                                  viewBox="0 0 24 24"
                                  fill="none"
                                  stroke="currentColor"
                                  strokeWidth="2"
                                  aria-hidden="true"
                                >
                                  <path d="M18 6 6 18M6 6l12 12" />
                                </svg>
                              </Button>
                            </div>
                            {asset &&
                              (asset.type?.startsWith("video/") ? (
                                // Generated media has no authored caption track.
                                // oxlint-disable-next-line jsx-a11y/media-has-caption
                                <video
                                  src={asset.url}
                                  className="h-36 w-full rounded-lg object-cover"
                                  controls
                                />
                              ) : (
                                <img
                                  src={asset.url}
                                  alt={asset.name ?? node.title}
                                  className="h-36 w-full rounded-lg object-cover"
                                />
                              ))}
                            <div className="space-y-2">
                              <label
                                className="text-ui-sm font-medium text-muted-foreground"
                                htmlFor={`studio-storyboard-prompt-${node.id}`}
                              >
                                {t("media:prompt")}
                              </label>
                              <textarea
                                id={`studio-storyboard-prompt-${node.id}`}
                                className="min-h-24 w-full resize-y rounded-xl border border-[var(--color-border)] bg-transparent px-3 py-2 text-ui-sm outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"
                                value={node.prompt}
                                onChange={(event) =>
                                  handleStoryboardPromptChange(node.id, event.target.value)
                                }
                                placeholder={t("media:shotPlaceholder")}
                              />
                            </div>
                            <Button
                              variant="default"
                              size="sm"
                              className="text-ui-sm"
                              disabled={!canGenerateShot}
                              onClick={() => void handleGenerateNode(node, parentAsset)}
                            >
                              {busyNodeIds[node.id] ? t("media:generating") : t("media:generate")}
                            </Button>
                          </section>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {activeTab === "assets" && (
                <div className="space-y-3">
                  <div className="flex flex-wrap gap-2">
                    <input
                      ref={fileInputRef}
                      type="file"
                      multiple
                      accept="image/*,video/*,audio/*"
                      className="hidden"
                      onChange={handleFileChange}
                    />
                    <Button
                      variant="outline"
                      size="sm"
                      className="text-ui-sm"
                      onClick={handleFileClick}
                    >
                      {t("media:addMedia")}
                    </Button>
                  </div>
                  {attachments.length === 0 ? (
                    <p className="text-ui-sm text-muted-foreground">{t("media:emptyAssets")}</p>
                  ) : (
                    <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
                      {attachments.map((attachment) => (
                        <div
                          key={attachment.id}
                          className="rounded-xl border border-[var(--color-border)] p-2"
                        >
                          {attachment.mimeType.startsWith("image/") ? (
                            <img
                              src={attachment.previewUrl}
                              alt={attachment.name}
                              className="h-28 w-full rounded-lg object-cover"
                            />
                          ) : attachment.mimeType.startsWith("video/") ? (
                            <video
                              src={attachment.previewUrl}
                              className="h-28 w-full rounded-lg object-cover"
                              muted
                            />
                          ) : (
                            <div className="flex h-28 items-center justify-center rounded-lg bg-[var(--color-surface)] text-ui-xs text-muted-foreground">
                              {attachment.mimeType}
                            </div>
                          )}
                          <div className="mt-2 flex items-center justify-between gap-2">
                            <span className="truncate text-ui-xs">{attachment.name}</span>
                            <Button
                              variant="ghost"
                              size="icon-xs"
                              aria-label={t("media:removeAttachment")}
                              onClick={() => removeAttachment(attachment.id)}
                            >
                              <svg
                                className="size-3.5"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2"
                              >
                                <path d="M18 6 6 18M6 6l12 12" />
                              </svg>
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {activeTab === "images" &&
                renderGeneratedAssetGallery(imageAssets, t("media:emptyAssets"))}

              {activeTab === "video" &&
                renderGeneratedAssetGallery(videoAssets, t("media:emptyAssets"))}

              {activeTab === "queue" && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between rounded-xl border border-[var(--color-border)] px-3 py-2">
                    <span className="text-ui-sm">{t("media:pending")}</span>
                    <span className="text-ui-sm font-medium">{activeGenerationCount}</span>
                  </div>
                  {activeGenerationCount === 0 && (
                    <p className="text-ui-sm text-muted-foreground">{t("media:ready")}</p>
                  )}
                  {busy && (
                    <section className="space-y-2 rounded-xl border border-[var(--color-border)] p-3">
                      <p className="text-ui-sm font-medium">{t("media:generating")}</p>
                      {selectedModel && (
                        <p className="text-ui-xs text-muted-foreground">
                          {selectedModel.providerName} · {selectedModel.name}
                        </p>
                      )}
                    </section>
                  )}
                  {busyNodeIdsList.map((nodeId) => (
                    <section
                      key={nodeId}
                      className="space-y-2 rounded-xl border border-[var(--color-border)] p-3"
                    >
                      <p className="text-ui-sm font-medium">{t("media:generating")}</p>
                      <p className="text-ui-xs text-muted-foreground">
                        {workflowGraph.nodes[nodeId]?.title ?? nodeId}
                      </p>
                    </section>
                  ))}
                  {pendingJob && (
                    <section className="space-y-2 rounded-xl border border-[var(--color-border)] p-3">
                      <p className="text-ui-sm font-medium">{t("media:processing")}</p>
                      <p className="text-ui-xs break-all text-muted-foreground">
                        {pendingJob.jobId}
                      </p>
                      <p className="text-ui-xs text-muted-foreground">
                        {pendingJob.kind} · {pendingJob.modelId}
                      </p>
                      <Button
                        variant="outline"
                        size="sm"
                        className="text-ui-sm"
                        onClick={() => void refreshProcessing()}
                      >
                        {t("media:refresh")}
                      </Button>
                    </section>
                  )}
                  {error && <p className="text-ui-sm text-destructive">{error}</p>}
                </div>
              )}

              {activeTab === "qc" && (
                <div className="space-y-3">
                  {qcChecks.map((check) => (
                    <div
                      key={check.id}
                      className="flex items-center justify-between rounded-xl border border-[var(--color-border)] px-3 py-2"
                    >
                      <span className="text-ui-sm">{check.label}</span>
                      <span
                        className={`text-ui-xs font-medium ${check.passed ? "text-green" : "text-destructive"}`}
                      >
                        {check.passed ? t("media:passed") : t("media:failed")}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {activeTab === "edit" && (
                <section ref={editorRef} className="space-y-3">
                  <div>
                    <h3 className="text-ui-lg font-medium">{t("media:edit")}</h3>
                    <p className="text-ui-sm text-muted-foreground">{t("media:localEditing")}</p>
                  </div>
                  {editorAssets.length > 0 ? (
                    <MediaEditor
                      assets={editorAssets}
                      onExport={handleExportedVideo}
                      labels={{
                        selectAsset: t("media:selectAsset"),
                        trimStart: t("media:trimStart"),
                        trimEnd: t("media:trimEnd"),
                        lutPreset: t("media:lutPreset"),
                        videoVolume: t("media:videoVolume"),
                        audioVolume: t("media:audioVolume"),
                        attachAudio: t("media:attachAudio"),
                        exportVideo: t("media:exportVideo"),
                        exporting: t("media:exporting"),
                        cancelExport: t("media:cancelExport"),
                        exportUnsupported: t("media:exportUnsupported"),
                        exportFailed: t("media:exportFailed"),
                        duration: t("media:duration"),
                        currentTime: t("media:currentTime"),
                      }}
                      lutLabels={{
                        none: t("media:lutNone"),
                        cinema: t("media:lutCinema"),
                        warm: t("media:lutWarm"),
                        cool: t("media:lutCool"),
                        mono: t("media:lutMono"),
                      }}
                    />
                  ) : (
                    <p className="text-ui-sm text-muted-foreground">{t("media:emptyAssets")}</p>
                  )}
                </section>
              )}

              {activeTab === "export" && (
                <div className="space-y-3">
                  {generatedAssets.length === 0 ? (
                    <p className="text-ui-sm text-muted-foreground">{t("media:emptyExport")}</p>
                  ) : (
                    <>
                      <div className="space-y-2">
                        {generatedAssets.map((asset) => (
                          <label
                            key={asset.id}
                            className="flex cursor-pointer items-center gap-3 rounded-xl border border-[var(--color-border)] px-3 py-2"
                          >
                            <input
                              type="radio"
                              name="export-asset"
                              checked={selectedExportId === asset.id}
                              onChange={() => setSelectedExportId(asset.id)}
                            />
                            <span className="min-w-0 flex-1 truncate text-ui-sm">{asset.name}</span>
                            <span className="text-ui-xs text-muted-foreground">{asset.kind}</span>
                          </label>
                        ))}
                      </div>
                      <Button
                        variant="default"
                        size="sm"
                        className="text-ui-sm"
                        disabled={!selectedExportAsset}
                        onClick={() => selectedExportAsset && downloadAsset(selectedExportAsset)}
                      >
                        {t("media:download")}
                      </Button>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
