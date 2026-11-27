import type { MediaWorkflowAsset, MediaAttachmentDraft } from "./mediaWorkflowLogic";
import { bytesToBase64 } from "./mediaWorkflowLogic";
import type {
  WorkflowAsset,
  WorkflowGraphState,
} from "~/components/workflow-graph/workflowGraphLogic";

export const STUDIO_GRAPH_STORAGE_KEY = "iishko:studio:workflow-graph:v1";

export type StudioTabId =
  | "workflow"
  | "brief"
  | "storyboard"
  | "assets"
  | "images"
  | "video"
  | "queue"
  | "qc"
  | "edit"
  | "export";

export type StudioTabIcon =
  | "workflow"
  | "file"
  | "storyboard"
  | "folder"
  | "image"
  | "video"
  | "queue"
  | "check"
  | "code"
  | "download";

export interface StudioTabItem {
  id: StudioTabId;
  label: string;
  icon: StudioTabIcon;
}

export const STUDIO_TAB_ITEMS: ReadonlyArray<StudioTabItem> = [
  { id: "workflow", label: "Воркфлоу", icon: "workflow" },
  { id: "brief", label: "Бриф", icon: "file" },
  { id: "assets", label: "Ассеты", icon: "folder" },
  { id: "storyboard", label: "Раскадровка", icon: "storyboard" },
  { id: "images", label: "Картинки", icon: "image" },
  { id: "video", label: "Видео", icon: "video" },
  { id: "qc", label: "QC", icon: "check" },
  { id: "edit", label: "Монтаж", icon: "code" },
  { id: "export", label: "Экспорт", icon: "download" },
  { id: "queue", label: "Очередь генераций", icon: "queue" },
];

export interface StudioQCCheck {
  id: string;
  label: string;
  passed: boolean;
}

export function isPersistableAssetUrl(url: string | undefined): url is string {
  if (!url) return false;
  if (url.startsWith("blob:")) return false;
  return url.startsWith("data:") || url.startsWith("http://") || url.startsWith("https://");
}

export function sanitizeWorkflowGraphState(
  state: WorkflowGraphState,
  assets: Record<string, WorkflowAsset>,
): WorkflowGraphState {
  const nodes: WorkflowGraphState["nodes"] = {};
  for (const id of state.nodeOrder) {
    const node = state.nodes[id];
    if (!node) continue;
    const variants = node.variants.filter((variant) =>
      isPersistableAssetUrl(assets[variant.assetId]?.url),
    );
    const selectedVariantId =
      node.selectedVariantId && variants.some((variant) => variant.id === node.selectedVariantId)
        ? node.selectedVariantId
        : (variants[0]?.id ?? null);
    nodes[id] = { ...node, variants, selectedVariantId };
  }
  return { nodes, nodeOrder: state.nodeOrder.filter((id) => Boolean(nodes[id])) };
}

export function loadWorkflowGraphState(
  storage: Pick<Storage, "getItem"> | null | undefined,
  key = STUDIO_GRAPH_STORAGE_KEY,
): WorkflowGraphState | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<WorkflowGraphState>;
    if (!parsed || typeof parsed !== "object" || !parsed.nodes || !Array.isArray(parsed.nodeOrder))
      return null;
    return parsed as WorkflowGraphState;
  } catch {
    return null;
  }
}

export function saveWorkflowGraphState(
  storage: Pick<Storage, "setItem"> | null | undefined,
  state: WorkflowGraphState,
  assets: Record<string, WorkflowAsset>,
  key = STUDIO_GRAPH_STORAGE_KEY,
): void {
  if (!storage) return;
  try {
    storage.setItem(key, JSON.stringify(sanitizeWorkflowGraphState(state, assets)));
  } catch {
    // ignore storage failures
  }
}

export function workflowAssetsFromMediaAssets(
  assets: ReadonlyArray<MediaWorkflowAsset>,
): Record<string, WorkflowAsset> {
  const map: Record<string, WorkflowAsset> = {};
  for (const asset of assets) {
    map[asset.id] = { url: asset.url, name: asset.name, type: asset.mimeType };
  }
  return map;
}

export function workflowAssetsFromAttachments(
  attachments: ReadonlyArray<MediaAttachmentDraft>,
): Record<string, WorkflowAsset> {
  const map: Record<string, WorkflowAsset> = {};
  for (const attachment of attachments) {
    map[attachment.id] = {
      url: attachment.previewUrl,
      name: attachment.name,
      type: attachment.mimeType,
    };
  }
  return map;
}

export function mergeWorkflowAssets(
  ...maps: Array<Record<string, WorkflowAsset>>
): Record<string, WorkflowAsset> {
  return Object.assign({}, ...maps);
}

function dataUrlToBase64(dataUrl: string): { mimeType: string; dataBase64: string } | null {
  const match = /^data:([^;,]+)?(?:;base64)?,(.*)$/i.exec(dataUrl);
  if (!match) return null;
  const mimeType = match[1] || "application/octet-stream";
  const raw = match[2] ?? "";
  if (/;base64,/i.test(dataUrl)) {
    return { mimeType, dataBase64: raw };
  }
  try {
    return { mimeType, dataBase64: btoa(decodeURIComponent(raw)) };
  } catch {
    return null;
  }
}

export async function readFileAsDataUrl(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mimeType = file.type || "application/octet-stream";
  return `data:${mimeType};base64,${bytesToBase64(bytes)}`;
}

export async function assetToAttachment(
  asset: WorkflowAsset,
): Promise<{ name: string; mimeType: string; dataBase64: string } | null> {
  const url = asset.url;
  if (!url) return null;
  if (url.startsWith("data:")) {
    const parsed = dataUrlToBase64(url);
    if (!parsed) return null;
    return {
      name: asset.name ?? "reference",
      mimeType: asset.type ?? parsed.mimeType,
      dataBase64: parsed.dataBase64,
    };
  }
  if (url.startsWith("blob:") || url.startsWith("http://") || url.startsWith("https://")) {
    try {
      const response = await fetch(url);
      const blob = await response.blob();
      const buffer = await blob.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      let binary = "";
      for (let i = 0; i < bytes.length; i += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      }
      return {
        name: asset.name ?? "reference",
        mimeType: asset.type ?? blob.type ?? "application/octet-stream",
        dataBase64: btoa(binary),
      };
    } catch {
      return null;
    }
  }
  return null;
}

export function runStudioQCChecks(input: {
  prompt: string;
  attachmentCount: number;
  generatedAssetCount: number;
  hasCompletedResult: boolean;
}): StudioQCCheck[] {
  return [
    { id: "prompt", label: "Промпт заполнен", passed: input.prompt.trim().length > 0 },
    {
      id: "assets",
      label: "Есть ассеты или вложения",
      passed: input.attachmentCount > 0 || input.generatedAssetCount > 0,
    },
    { id: "completed", label: "Есть завершённая генерация", passed: input.hasCompletedResult },
    {
      id: "export",
      label: "Есть что экспортировать",
      passed: input.generatedAssetCount > 0,
    },
  ];
}

export function downloadWorkflowAsset(asset: { url: string; name: string }): void {
  const anchor = document.createElement("a");
  anchor.href = asset.url;
  anchor.download = asset.name;
  anchor.click();
}
