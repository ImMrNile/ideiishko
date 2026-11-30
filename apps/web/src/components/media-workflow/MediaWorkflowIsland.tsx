"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useRouter } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { mediaModelCatalogOptions } from "~/lib/mediaModelCatalog";
import { useTranslation } from "~/i18n";
import { IISHKO_OPEN_STUDIO_EVENT } from "~/components/agentTaskLauncher.logic";
import { ensureNativeApi } from "~/nativeApi";
import { useAppSettings } from "~/appSettings";
import { disabledModelIdsForInstance } from "~/lib/providerModelVisibility";
import { Button } from "~/components/ui/button";
import { Menu, MenuTrigger, MenuItem, MenuSeparator, MenuGroup } from "~/components/ui/menu";
import { ComposerPickerMenuPopup } from "~/components/chat/ComposerPickerMenuPopup";
import { COMPOSER_INPUT_SURFACE_CLASS_NAME } from "~/components/chat/composerPickerStyles";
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
  createEmptyWorkflowGraphState,
  createVariant,
  createWorkflowId,
  getNodeAsset,
  getNodeSize,
  getParentAsset,
  removeNode,
  updateNodePrompt,
  type WorkflowAsset,
  type WorkflowGenerationSettings,
  type WorkflowNode,
} from "~/components/workflow-graph/workflowGraphLogic";
import {
  mediaModelKey,
  describeMediaError,
  selectDefaultMediaModel,
  isSupportedMediaFile,
  readMediaFileAsBase64,
  canStartGeneration,
  type MediaWorkflowAsset,
  type MediaAttachmentDraft,
} from "./mediaWorkflowLogic";
import {
  STUDIO_TAB_ITEMS,
  assetToAttachment,
  downloadWorkflowAsset,
  mergeWorkflowAssets,
  readFileAsDataUrl,
  runStudioQCChecks,
  workflowAssetsFromAttachments,
  workflowAssetsFromMediaAssets,
  type StudioTabId,
  type StudioTabItem,
} from "./studioWorkflow";
import {
  applyStudioGenerationResult,
  isActiveStudioGeneration,
  type StudioGeneration,
} from "./studioGenerationHistory";
import { studioObjectUrls, useStudioUiStore } from "./studioUiStore";
import type { MediaModelDescriptor, MediaGenerateInput } from "@iishko/contracts";

function revokeAttachmentUrls(attachments: MediaAttachmentDraft[]) {
  attachments.forEach((attachment) => {
    URL.revokeObjectURL(attachment.previewUrl);
  });
}

function makeAssetId(): string {
  return `asset_${crypto.randomUUID()}`;
}

const DEFAULT_GENERATION_OPTIONS = {
  size: "auto",
  resolution: "auto",
  duration: "auto",
  format: "auto",
};

export function MediaWorkflowIsland({ mode = "island" }: { mode?: "island" | "route" }) {
  const { t } = useTranslation();
  const { settings } = useAppSettings();
  const router = useRouter();
  const pathname = useLocation({ select: (location) => location.pathname });
  const routeMode = mode === "route";
  const [graphExpanded, setGraphExpanded] = useState(false);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const showPanel = useStudioUiStore((state) => state.open);
  const setShowPanel = useStudioUiStore((state) => state.setOpen);
  const [workflowMenuOpen, setWorkflowMenuOpen] = useState(false);
  const activeTab = useStudioUiStore((state) => state.activeTab);
  const setActiveTab = useStudioUiStore((state) => state.setActiveTab);
  const workspaceKind = useStudioUiStore((state) => state.kind);
  const setWorkspaceKind = useStudioUiStore((state) => state.setKind);
  const prompt = useStudioUiStore((state) => state.prompt);
  const setPrompt = useStudioUiStore((state) => state.setPrompt);
  const catalog = useQuery(mediaModelCatalogOptions());
  const models = catalog.data?.models;
  const modelsError = catalog.isError
    ? t("media:loadFailed")
    : catalog.data?.errors[0]?.message
      ? describeMediaError(catalog.data.errors[0].message, t("media:loadFailed"))
      : undefined;
  const [workspaceOptions, setWorkspaceOptions] = useState(DEFAULT_GENERATION_OPTIONS);
  const workspaceModelKey = useStudioUiStore((state) => state.selectedKey);
  const setWorkspaceModelKey = useStudioUiStore((state) => state.setSelectedKey);
  const attachments = useStudioUiStore((state) => state.attachments);
  const setAttachments = useStudioUiStore((state) => state.setAttachments);
  const [error, setError] = useState<string | null>(null);
  const editedAssets = useStudioUiStore((state) => state.generatedAssets);
  const setGeneratedAssets = useStudioUiStore((state) => state.setGeneratedAssets);
  const generations = useStudioUiStore((state) => state.generations);
  const generationStorageFailed = useStudioUiStore((state) => state.generationStorageFailed);
  const hydrateWorkflow = useStudioUiStore((state) => state.hydrateWorkflow);
  const recordGeneration = useStudioUiStore((state) => state.recordGeneration);
  const workflowGraph = useStudioUiStore((state) => state.workflowGraph);
  const setWorkflowGraph = useStudioUiStore((state) => state.setWorkflowGraph);
  const selectedNode = selectedNodeId ? workflowGraph.nodes[selectedNodeId] : undefined;
  const generationTarget =
    activeTab === "workflow" && selectedNode?.kind === "generation" ? selectedNode : undefined;
  const workspaceSettings = useMemo(
    () => ({ kind: workspaceKind, modelKey: workspaceModelKey, options: workspaceOptions }),
    [workspaceKind, workspaceModelKey, workspaceOptions],
  );
  const {
    kind,
    modelKey: selectedKey,
    options: generationOptions,
  } = generationTarget?.generationSettings ?? workspaceSettings;
  const updateGenerationSettings = (
    update: (settings: WorkflowGenerationSettings) => WorkflowGenerationSettings,
  ) => {
    if (generationTarget) {
      setWorkflowGraph((graph) => {
        const node = graph.nodes[generationTarget.id];
        if (!node) return graph;
        return {
          ...graph,
          nodes: {
            ...graph.nodes,
            [node.id]: {
              ...node,
              generationSettings: update(node.generationSettings ?? workspaceSettings),
            },
          },
        };
      });
    } else {
      const next = update(workspaceSettings);
      setWorkspaceKind(next.kind);
      setWorkspaceModelKey(next.modelKey);
      setWorkspaceOptions(next.options);
    }
  };
  const setKind = (next: typeof kind) =>
    updateGenerationSettings((current) =>
      current.kind === next
        ? current
        : { kind: next, modelKey: null, options: DEFAULT_GENERATION_OPTIONS },
    );
  const setSelectedKey = (modelKey: string) =>
    updateGenerationSettings((current) =>
      current.modelKey === modelKey
        ? current
        : { ...current, modelKey, options: DEFAULT_GENERATION_OPTIONS },
    );
  const setGenerationOptions = (
    update: (options: typeof generationOptions) => typeof generationOptions,
  ) => updateGenerationSettings((current) => ({ ...current, options: update(current.options) }));
  const [refreshingIds, setRefreshingIds] = useState<ReadonlySet<string>>(() => new Set());
  const refreshInFlight = useRef(new Set<string>());
  const [selectedExportId, setSelectedExportId] = useState<string | null>(null);
  const objectUrlsRef = studioObjectUrls;
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const referenceInputRef = useRef<HTMLInputElement | null>(null);
  const editorRef = useRef<HTMLElement | null>(null);
  const voiceCwd = useWorkspacePathsStore(
    (state) => state.chatWorkspaceRoot ?? state.studioWorkspaceRoot,
  );

  const generatedAssets = useMemo(
    () => [...editedAssets, ...generations.flatMap((generation) => generation.assets)],
    [editedAssets, generations],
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
  const activeGenerations = generations.filter(isActiveStudioGeneration);
  const busyNodeIds = Object.fromEntries(activeGenerations.map(({ nodeId }) => [nodeId, true]));
  const busy = activeGenerations.some((generation) => generation.status === "submitting");
  const pendingJob = activeGenerations.find((generation) => generation.status === "processing");
  const activeGenerationCount = activeGenerations.length;

  useEffect(() => {
    const openStudio = () => {
      setShowPanel(true);
      if (pathname !== "/workflow") router.history.push("/workflow");
    };
    window.addEventListener(IISHKO_OPEN_STUDIO_EVENT, openStudio);
    return () => window.removeEventListener(IISHKO_OPEN_STUDIO_EVENT, openStudio);
  }, [pathname, router, setShowPanel]);

  useEffect(() => {
    if (routeMode) void hydrateWorkflow();
  }, [hydrateWorkflow, routeMode]);

  const visibleModels = useMemo(
    () =>
      (models ?? []).filter(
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
      generationOptions: WorkflowGenerationSettings["options"],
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
        kind: model.kind,
        prompt: inputPrompt.trim(),
        attachments: inputAttachments,
        ...(model.kind === "image" && size ? { size } : {}),
        ...(model.kind === "video" && resolution ? { resolution } : {}),
        ...(model.kind === "video" && duration !== undefined ? { durationSeconds: duration } : {}),
        ...(format ? { format: format as NonNullable<MediaGenerateInput["format"]> } : {}),
      };
    },
    [],
  );

  const runGenerate = useCallback(
    async (input: {
      prompt: string;
      attachments: Array<{ name: string; mimeType: string; dataBase64: string }>;
      nodeId?: string;
      settings?: WorkflowGenerationSettings;
    }) => {
      const preferences = input.settings ?? workspaceSettings;
      const selectedModel =
        visibleModels.find(
          (model) =>
            model.kind === preferences.kind && mediaModelKey(model) === preferences.modelKey,
        ) ?? selectDefaultMediaModel(visibleModels, preferences.kind);
      if (!selectedModel) return;
      await hydrateWorkflow();
      const active = useStudioUiStore.getState().generations.filter(isActiveStudioGeneration);
      if (
        !canStartGeneration({
          model: selectedModel,
          prompt: input.prompt,
          attachmentCount: input.attachments.length,
          busy: input.nodeId
            ? active.some((generation) => generation.nodeId === input.nodeId)
            : active.some((generation) => generation.status === "submitting"),
        })
      ) {
        return;
      }
      const request = createGenerationInput(
        selectedModel,
        input.prompt,
        input.attachments,
        preferences.options,
      );
      const id = createWorkflowId();
      const nodeId = input.nodeId ?? id;
      const generation: StudioGeneration = {
        id,
        nodeId,
        providerInstanceId: request.providerInstanceId,
        modelId: request.modelId,
        modelLabel: `${selectedModel.providerName} · ${selectedModel.name}`,
        kind: request.kind,
        prompt: request.prompt,
        createdAt: new Date().toISOString(),
        status: "submitting",
        assets: [],
      };
      if (!input.nodeId) {
        setWorkflowGraph((graph) =>
          addChild(graph, null, {
            id: nodeId,
            prompt: request.prompt,
            generationSettings: preferences,
            x: graph.nodeOrder.reduce((x, graphId) => {
              const node = graph.nodes[graphId];
              return node ? Math.max(x, node.x + getNodeSize(node).width + 44) : x;
            }, 48),
          }),
        );
      }
      setError(null);
      await recordGeneration(generation);
      try {
        const result = await ensureNativeApi().media.generate(request);
        await recordGeneration(applyStudioGenerationResult(generation, result));
        if (result.status === "unknown")
          setError(describeMediaError(result.message ?? "", t("media:unknown")));
      } catch (error) {
        await recordGeneration({ ...generation, status: "failed" });
        setError(
          describeMediaError(
            error instanceof Error ? error.message : String(error),
            t("media:generationFailed"),
          ),
        );
      }
    },
    [
      createGenerationInput,
      hydrateWorkflow,
      recordGeneration,
      visibleModels,
      workspaceSettings,
      setWorkflowGraph,
      t,
    ],
  );

  const handleGenerateNode = useCallback(
    async (
      node: WorkflowNode,
      parentAsset: WorkflowAsset | null,
      extra: MediaAttachmentDraft[] = [],
    ) => {
      const nodePrompt = node.prompt.trim() || prompt.trim();
      const nodeAttachments: Array<{ name: string; mimeType: string; dataBase64: string }> = [];
      if (parentAsset) {
        const converted = await assetToAttachment(parentAsset);
        if (!converted) {
          setError(t("media:unsupportedFile"));
          return;
        }
        nodeAttachments.push(converted);
      }
      nodeAttachments.push(
        ...extra.map(({ name, mimeType, dataBase64 }) => ({ name, mimeType, dataBase64 })),
      );
      await runGenerate({
        prompt: nodePrompt,
        attachments: nodeAttachments,
        nodeId: node.id,
        ...(node.generationSettings ? { settings: node.generationSettings } : {}),
      });
    },
    [prompt, runGenerate, t],
  );

  const targetParentAsset = generationTarget
    ? getParentAsset(workflowGraph, generationTarget.id, workflowAssets)
    : null;
  const startGeneration = async () => {
    if (generationTarget) {
      await handleGenerateNode(generationTarget, targetParentAsset, attachments);
      return;
    }
    await runGenerate({
      prompt,
      attachments: attachments.map(({ name, mimeType, dataBase64 }) => ({
        name,
        mimeType,
        dataBase64,
      })),
    });
  };

  const handleAddStoryboardShot = useCallback(() => {
    setWorkflowGraph((current) => addChild(current, null));
  }, [setWorkflowGraph]);

  const handleStoryboardPromptChange = useCallback(
    (nodeId: string, value: string) => {
      setWorkflowGraph((current) => updateNodePrompt(current, nodeId, value));
    },
    [setWorkflowGraph],
  );

  const handleRemoveStoryboardShot = useCallback(
    (nodeId: string) => {
      setWorkflowGraph((current) => removeNode(current, nodeId));
    },
    [setWorkflowGraph],
  );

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
    [setActiveTab, setAttachments, setWorkflowGraph, t],
  );

  const refreshProcessing = useCallback(
    async (generation = pendingJob) => {
      if (generation?.status !== "processing" || !generation.jobId) return;
      const { id, jobId, providerInstanceId, kind } = generation;
      const inFlight = refreshInFlight.current;
      if (inFlight.has(id)) return;
      inFlight.add(id);
      setRefreshingIds(new Set(inFlight));
      setError(null);
      try {
        const result = await ensureNativeApi().media.getGeneration({
          providerInstanceId,
          kind,
          jobId,
        });
        if (useStudioUiStore.getState().generations.find((row) => row.id === id) === generation) {
          await recordGeneration(applyStudioGenerationResult(generation, result));
        }
      } catch (error) {
        // A failed status check does not prove the provider job failed.
        setError(
          describeMediaError(
            error instanceof Error ? error.message : String(error),
            t("media:unknown"),
          ),
        );
      } finally {
        inFlight.delete(id);
        setRefreshingIds(new Set(inFlight));
      }
    },
    [pendingJob, recordGeneration, t],
  );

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
          void hydrateWorkflow().then(() => setWorkflowGraph(createEmptyWorkflowGraphState()));
          revokeAttachmentUrls(attachments);
          objectUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
          objectUrlsRef.current.clear();
          setWorkspaceKind("image");
          setWorkspaceModelKey(null);
          setWorkspaceOptions(DEFAULT_GENERATION_OPTIONS);
          setPrompt("");
          setAttachments([]);
          setGeneratedAssets([]);
          setError(null);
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
    [attachments, handleFileClick, openRoute, closeRoute, hydrateWorkflow, setWorkflowGraph],
  );

  const canGenerate = canStartGeneration({
    model: selectedModel,
    prompt: generationTarget?.prompt.trim() || prompt,
    attachmentCount: attachments.length + Number(Boolean(targetParentAsset)),
    busy: generationTarget ? Boolean(busyNodeIds[generationTarget.id]) : busy,
  });

  const qcChecks = useMemo(
    () =>
      runStudioQCChecks({
        prompt,
        attachmentCount: attachments.length,
        generatedAssetCount: generatedAssets.length,
        hasCompletedResult: generations.some((generation) => generation.status === "completed"),
      }),
    [attachments.length, generatedAssets.length, generations, prompt],
  );

  const selectedExportAsset =
    generatedAssets.find((asset) => asset.id === selectedExportId) ?? null;

  const renderModelPicker = (compact = false) => (
    <section className={compact ? "min-w-0 max-w-full" : "space-y-3"}>
      {!compact && <div className="text-ui-sm font-medium text-foreground">{t("media:model")}</div>}
      {modelsError && (
        <div className="flex items-center gap-2">
          <p className="text-ui-sm text-destructive">{modelsError}</p>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void catalog.refetch({ cancelRefetch: false })}
          >
            {t("media:retry")}
          </Button>
        </div>
      )}
      {!visibleModels.length && !modelsError && (
        <p role="status" className="text-ui-sm text-muted-foreground">
          {t("media:noGenerativeModels")}
        </p>
      )}
      {visibleModels.length > 0 && (
        <Menu>
          <MenuTrigger
            render={
              <Button
                variant={compact ? "ghost" : "outline"}
                size={compact ? "sm" : "default"}
                className={compact ? "max-w-full px-2 sm:max-w-64" : "text-ui w-full justify-start"}
              >
                <span className="truncate">
                  {selectedModel
                    ? `${selectedModel.providerName} · ${selectedModel.name} (${selectedModel.status === "available" ? t("media:statusAvailable") : selectedModel.status === "listed" ? t("media:listed") : t("media:statusUnavailable")})`
                    : t("media:noModels")}
                </span>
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
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
      {kind === "image" ? (
        <label
          className="flex min-w-0 items-center gap-1 text-ui-xs text-muted-foreground"
          htmlFor="studio-image-size"
        >
          {t("media:imageSize")}
          <select
            id="studio-image-size"
            className="h-7 min-w-0 max-w-32 rounded-md border border-border bg-background px-1 text-ui-xs text-foreground"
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
            className="flex min-w-0 items-center gap-1 text-ui-xs text-muted-foreground"
            htmlFor="studio-video-resolution"
          >
            {t("media:videoResolution")}
            <select
              id="studio-video-resolution"
              className="h-7 min-w-0 max-w-32 rounded-md border border-border bg-background px-1 text-ui-xs text-foreground"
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
            className="flex min-w-0 items-center gap-1 text-ui-xs text-muted-foreground"
            htmlFor="studio-video-duration"
          >
            {t("media:videoDuration")}
            <select
              id="studio-video-duration"
              className="h-7 min-w-0 max-w-32 rounded-md border border-border bg-background px-1 text-ui-xs text-foreground"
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
        className="flex min-w-0 items-center gap-1 text-ui-xs text-muted-foreground"
        htmlFor="studio-media-format"
      >
        {t("media:outputFormat")}
        <select
          id="studio-media-format"
          className="h-7 min-w-0 max-w-32 rounded-md border border-border bg-background px-1 text-ui-xs text-foreground"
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
    </div>
  ) : null;

  const renderVoiceFlowControl = (target?: WorkflowNode) => (
    <VoiceFlowButton
      transcription={{
        provider: "codex",
        cwd: voiceCwd ?? "/",
      }}
      onTranscription={(text) => {
        if (target) {
          setWorkflowGraph((current) => {
            const node = current.nodes[target.id];
            return node
              ? updateNodePrompt(current, node.id, [node.prompt, text].filter(Boolean).join(" "))
              : current;
          });
        } else setPrompt((current) => (current ? `${current} ${text}` : text));
      }}
      disabled={busy}
      className="text-ui-sm"
    />
  );

  const promptActions = (
    <div className="ml-auto flex shrink-0 items-center gap-2">
      {renderVoiceFlowControl(generationTarget)}
      <Button
        variant="default"
        size="sm"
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

  const generationFooter = (
    <footer data-workflow-footer="" className="mx-auto w-full max-w-3xl space-y-2">
      <div data-workflow-actions="" className="flex flex-wrap items-center justify-center gap-1.5">
        <Button
          variant={kind === "image" ? "default" : "outline"}
          size="sm"
          aria-pressed={kind === "image"}
          onClick={() => setKind("image")}
        >
          {t("media:image")}
        </Button>
        <Button
          variant={kind === "video" ? "default" : "outline"}
          size="sm"
          aria-pressed={kind === "video"}
          onClick={() => setKind("video")}
        >
          {t("media:video")}
        </Button>
        <input
          ref={referenceInputRef}
          type="file"
          multiple
          accept="image/*,video/*,audio/*"
          className="hidden"
          onChange={(event) => void handleReferenceUpload(event)}
        />
        <Button variant="outline" size="sm" onClick={() => referenceInputRef.current?.click()}>
          {t("media:attachAssets")}
        </Button>
      </div>
      {attachments.length > 0 && (
        <div className="flex flex-wrap justify-center gap-1.5">
          {attachments.map((attachment) => (
            <div
              key={attachment.id}
              className="flex min-w-0 max-w-full items-center gap-1 rounded-full border border-border bg-background pl-3 text-ui-xs"
            >
              <span className="truncate">{attachment.name}</span>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={`${t("media:remove")}: ${attachment.name}`}
                onClick={() => removeAttachment(attachment.id)}
              >
                <span aria-hidden>×</span>
              </Button>
            </div>
          ))}
        </div>
      )}
      <div
        data-workflow-composer=""
        className={`min-w-0 rounded-2xl bg-background px-3 py-2 ${COMPOSER_INPUT_SURFACE_CLASS_NAME}`}
      >
        <label
          htmlFor="studio-prompt"
          className="block truncate px-1 text-ui-xs font-medium text-muted-foreground"
        >
          {generationTarget
            ? t("media:generationTarget", { title: generationTarget.title })
            : t("media:workspaceGeneration")}
        </label>
        <textarea
          id="studio-prompt"
          rows={2}
          className="block max-h-32 min-h-10 w-full resize-y bg-transparent px-1 py-1.5 text-ui outline-none focus-visible:ring-1 focus-visible:ring-ring"
          value={generationTarget?.prompt ?? prompt}
          onChange={(event) => {
            const value = event.target.value;
            if (generationTarget) handleStoryboardPromptChange(generationTarget.id, value);
            else setPrompt(value);
          }}
          placeholder={
            kind === "image" ? t("media:promptPlaceholder") : t("media:promptPlaceholderVideo")
          }
        />
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5 border-t border-border/60 pt-1.5">
          {renderModelPicker(true)}
          {generationSettingsControl}
          {promptActions}
        </div>
      </div>
      {error && (
        <p role="alert" className="text-ui-sm text-destructive">
          {error}
        </p>
      )}
    </footer>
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
            className={
              activeTab === "workflow"
                ? "w-full flex-1 px-3 pb-6 sm:px-4 sm:pb-8"
                : "mx-auto w-full max-w-6xl flex-1 px-3 pb-8 sm:px-6 sm:pb-10 lg:px-8 lg:pb-12"
            }
            id={`studio-panel-${activeTab}`}
            role="tabpanel"
          >
            <div
              className={
                activeTab === "workflow"
                  ? "space-y-4"
                  : "rounded-2xl border border-[var(--color-border)] bg-card p-4 shadow-sm sm:p-6 lg:p-8"
              }
            >
              {activeTab === "workflow" && (
                <div className="space-y-6 sm:space-y-8">
                  <section className="space-y-4">
                    <h2 className="text-ui-lg font-medium">{t("media:workflow")}</h2>
                    <WorkflowGraph
                      value={workflowGraph}
                      onChange={setWorkflowGraph}
                      selectedNodeId={selectedNode?.id ?? null}
                      onSelectNodeId={setSelectedNodeId}
                      expandedControls={generationFooter}
                      onExpandedChange={setGraphExpanded}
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
                        expandWorkspace: t("media:workspaceWide"),
                        collapseWorkspace: t("media:workspaceNormal"),
                      }}
                    />
                  </section>

                  {!graphExpanded && generationFooter}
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
                    {renderModelPicker()}
                    <div className="mt-6 flex justify-end border-t border-[var(--color-border)] pt-5">
                      {renderVoiceFlowControl()}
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
                  {attachments.length === 0 && generatedAssets.length === 0 ? (
                    <p className="text-ui-sm text-muted-foreground">{t("media:emptyAssets")}</p>
                  ) : attachments.length > 0 ? (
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
                  ) : null}
                  {generatedAssets.length > 0 &&
                    renderGeneratedAssetGallery(generatedAssets, t("media:emptyAssets"))}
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
                  {generationStorageFailed && (
                    <p role="status" className="text-ui-sm text-destructive">
                      {t("media:historyStorageFailed")}
                    </p>
                  )}
                  {generations.map((generation) => (
                    <section
                      key={generation.id}
                      className="space-y-2 rounded-xl border border-[var(--color-border)] p-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-ui-sm font-medium">
                          {t(
                            generation.status === "submitting"
                              ? "media:generating"
                              : generation.status === "failed"
                                ? "media:failed"
                                : generation.status === "completed"
                                  ? "media:completed"
                                  : generation.status === "processing"
                                    ? "media:processing"
                                    : "media:unknown",
                          )}
                        </p>
                        <time
                          className="text-ui-xs text-muted-foreground"
                          dateTime={generation.createdAt}
                        >
                          {new Date(generation.createdAt).toLocaleString()}
                        </time>
                      </div>
                      <p className="text-ui-xs text-muted-foreground">{generation.modelLabel}</p>
                      {generation.prompt && (
                        <p className="text-ui-sm wrap-break-word whitespace-pre-wrap">
                          {generation.prompt}
                        </p>
                      )}
                      {generation.message && (
                        <p className="text-ui-xs wrap-break-word text-muted-foreground">
                          {generation.message}
                        </p>
                      )}
                      {generation.status === "processing" && generation.jobId && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => void refreshProcessing(generation)}
                          disabled={refreshingIds.has(generation.id)}
                        >
                          {t("media:refresh")}
                        </Button>
                      )}
                    </section>
                  ))}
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
