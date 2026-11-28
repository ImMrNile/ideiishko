import { LUT_FILTERS, type LutPreset } from "../media-editor/mediaEditorLogic";

export type WorkflowNodeKind = "reference" | "generation";

export interface WorkflowGenerationOptions {
  size: string;
  resolution: string;
  duration: string;
  format: string;
}

export interface WorkflowGenerationSettings {
  kind: "image" | "video" | "audio";
  modelKey: string | null;
  options: WorkflowGenerationOptions;
}

export interface WorkflowVariant {
  id: string;
  assetId: string;
  createdAt?: number;
}

export interface WorkflowNode {
  id: string;
  kind: WorkflowNodeKind;
  title: string;
  x: number;
  y: number;
  width?: number;
  height?: number;
  previewPreset?: LutPreset;
  generationSettings?: WorkflowGenerationSettings;
  parentId: string | null;
  prompt: string;
  variants: WorkflowVariant[];
  selectedVariantId: string | null;
}

export interface WorkflowGraphState {
  nodes: Record<string, WorkflowNode>;
  nodeOrder: string[];
}

export interface WorkflowAsset {
  url: string;
  name?: string;
  type?: string;
}

export interface WorkflowDropAsset {
  file: File;
  kind: "image" | "video";
  name: string;
  type: string;
}

export interface WorkflowGraphLabels {
  addReference: string;
  addFrame: string;
  generate: string;
  prompt: string;
  delete: string;
  connect: string;
  cancelConnect: string;
  output: string;
  input: string;
  emptyCanvas: string;
  parentVariant: string;
  download: string;
  noParent: string;
  cycleError: string;
  missingParentOutput: string;
  expandWorkspace: string;
  collapseWorkspace: string;
  move: string;
  resize: string;
  disconnect: string;
  previewColor: string;
  previewOnly: string;
  downloadOriginal: string;
  dropMedia: string;
  previewPresets: Record<LutPreset, string>;
}

export const defaultWorkflowGraphLabels: WorkflowGraphLabels = {
  addReference: "Add reference",
  addFrame: "Add frame",
  generate: "Generate",
  prompt: "Prompt",
  delete: "Delete",
  connect: "Connect",
  cancelConnect: "Cancel connect",
  output: "Output",
  input: "Input",
  emptyCanvas: "Drag from an output to create a frame, or add a reference.",
  parentVariant: "Parent variant",
  download: "Download",
  noParent: "No parent",
  cycleError: "This connection would create a cycle",
  missingParentOutput: "Parent node has no selected output",
  expandWorkspace: "Expand workspace",
  collapseWorkspace: "Close expanded workspace",
  move: "Move",
  resize: "Resize",
  disconnect: "Disconnect",
  previewColor: "Preview color preset",
  previewOnly: "Preview only. Generation and downloads use the original media.",
  downloadOriginal: "Download original",
  dropMedia: "Drop image or video to create reference",
  previewPresets: {
    none: "Original",
    cinema: "Cinema",
    warm: "Warm",
    cool: "Cool",
    mono: "Monochrome",
  },
};

export const DEFAULT_NODE_WIDTH = 296;
export const MIN_NODE_WIDTH = 240;
export const MIN_NODE_HEIGHT = 224;
const MAX_NODE_SIZE = 1200;

function normalizeNodeSize(size: number | undefined, min: number): number | undefined {
  return typeof size === "number" && Number.isFinite(size)
    ? Math.min(MAX_NODE_SIZE, Math.max(min, Math.round(size)))
    : undefined;
}

export function getNodeSize(node: WorkflowNode): { width: number; height: number | undefined } {
  return {
    width: normalizeNodeSize(node.width, MIN_NODE_WIDTH) ?? DEFAULT_NODE_WIDTH,
    height: normalizeNodeSize(node.height, MIN_NODE_HEIGHT),
  };
}

export function resizeNode(
  state: WorkflowGraphState,
  nodeId: string,
  width: number,
  height: number,
): WorkflowGraphState {
  const node = state.nodes[nodeId];
  if (!node) return state;
  const size = getNodeSize(node);
  const nextWidth = normalizeNodeSize(width, MIN_NODE_WIDTH) ?? size.width;
  const nextHeight = normalizeNodeSize(height, MIN_NODE_HEIGHT) ?? size.height;
  if (nextWidth === size.width && nextHeight === size.height) return state;
  return {
    ...state,
    nodes: {
      ...state.nodes,
      [nodeId]: {
        ...node,
        width: nextWidth,
        ...(nextHeight !== undefined && { height: nextHeight }),
      },
    },
  };
}

export function setNodePreviewPreset(
  state: WorkflowGraphState,
  nodeId: string,
  previewPreset: string,
): WorkflowGraphState {
  const node = state.nodes[nodeId];
  if (
    !node ||
    !Object.hasOwn(LUT_FILTERS, previewPreset) ||
    (node.previewPreset ?? "none") === previewPreset
  )
    return state;
  return {
    ...state,
    nodes: { ...state.nodes, [nodeId]: { ...node, previewPreset: previewPreset as LutPreset } },
  };
}

export function getAssetPreviewKind(asset: WorkflowAsset): "image" | "video" | null {
  const mime = (asset.type || /^data:([^;,]+)/i.exec(asset.url)?.[1] || "").toLowerCase();
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime && mime !== "application/octet-stream") return null;
  const path = asset.url.split(/[?#]/, 1)[0] ?? "";
  for (const name of [path, asset.name ?? ""]) {
    if (/\.(png|jpe?g|gif|webp|avif|svg|bmp|ico)$/i.test(name)) return "image";
    if (/\.(mp4|webm|ogv|mov|m4v)$/i.test(name)) return "video";
  }
  return null;
}

export interface AddNodeInput {
  id?: string;
  title?: string;
  x?: number;
  y?: number;
  prompt?: string;
  variants?: WorkflowVariant[];
  selectedVariantId?: string | null;
}

export interface AddChildInput extends AddNodeInput {
  kind?: WorkflowNodeKind;
  generationSettings?: WorkflowGenerationSettings;
}

type IdFactory = () => string;

let idCounter = 0;

export const createWorkflowId: IdFactory = () => {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  idCounter += 1;
  return `wf-${Date.now().toString(36)}-${idCounter.toString(36)}`;
};

export function createEmptyWorkflowGraphState(): WorkflowGraphState {
  return { nodes: {}, nodeOrder: [] };
}

function cloneNode(node: WorkflowNode): WorkflowNode {
  return {
    ...node,
    variants: node.variants.map((variant) => ({ ...variant })),
  };
}

function cloneState(state: WorkflowGraphState): WorkflowGraphState {
  const nodes: Record<string, WorkflowNode> = {};
  for (const id of state.nodeOrder) {
    const node = state.nodes[id];
    if (node) nodes[id] = cloneNode(node);
  }
  for (const [id, node] of Object.entries(state.nodes)) {
    if (!nodes[id]) nodes[id] = cloneNode(node);
  }
  return { nodes, nodeOrder: [...state.nodeOrder] };
}

function normalizeTitle(title: string | undefined, fallback: string): string {
  const value = title?.trim();
  return value ? value : fallback;
}

function defaultReferenceTitle(state: WorkflowGraphState): string {
  const count = state.nodeOrder.filter((id) => state.nodes[id]?.kind === "reference").length + 1;
  return `Reference ${count}`;
}

function defaultFrameTitle(state: WorkflowGraphState): string {
  const count = state.nodeOrder.filter((id) => state.nodes[id]?.kind === "generation").length + 1;
  return `Frame ${count}`;
}

function nodeExists(state: WorkflowGraphState, id: string | null | undefined): id is string {
  return typeof id === "string" && id.length > 0 && Boolean(state.nodes[id]);
}

function insertNode(state: WorkflowGraphState, node: WorkflowNode): WorkflowGraphState {
  const next = cloneState(state);
  next.nodes[node.id] = cloneNode(node);
  if (!next.nodeOrder.includes(node.id)) next.nodeOrder.push(node.id);
  return next;
}

export function addReference(
  state: WorkflowGraphState,
  input: AddNodeInput = {},
  createId: IdFactory = createWorkflowId,
): WorkflowGraphState {
  const id = input.id ?? createId();
  if (state.nodes[id]) return state;
  const node: WorkflowNode = {
    id,
    kind: "reference",
    title: normalizeTitle(input.title, defaultReferenceTitle(state)),
    x: input.x ?? 48,
    y: input.y ?? 48,
    parentId: null,
    prompt: input.prompt ?? "",
    variants: (input.variants ?? []).map((variant) => ({ ...variant })),
    selectedVariantId: input.selectedVariantId ?? input.variants?.[0]?.id ?? null,
  };
  return insertNode(state, node);
}

export function addChild(
  state: WorkflowGraphState,
  parentId: string | null,
  input: AddChildInput = {},
  createId: IdFactory = createWorkflowId,
): WorkflowGraphState {
  if (parentId !== null && !nodeExists(state, parentId)) return state;
  const id = input.id ?? createId();
  if (state.nodes[id]) return state;
  const kind = input.kind ?? "generation";
  const fallback = kind === "reference" ? defaultReferenceTitle(state) : defaultFrameTitle(state);
  const parent = parentId ? state.nodes[parentId] : null;
  const node: WorkflowNode = {
    id,
    kind,
    title: normalizeTitle(input.title, fallback),
    x: input.x ?? (parent ? parent.x + getNodeSize(parent).width + 44 : 48),
    y: input.y ?? (parent ? parent.y : 48),
    parentId: kind === "reference" ? null : parentId,
    ...(input.generationSettings ? { generationSettings: input.generationSettings } : {}),
    prompt: input.prompt ?? "",
    variants: (input.variants ?? []).map((variant) => ({ ...variant })),
    selectedVariantId: input.selectedVariantId ?? input.variants?.[0]?.id ?? null,
  };
  return insertNode(state, node);
}

export function wouldCreateCycle(
  state: WorkflowGraphState,
  parentId: string,
  childId: string,
): boolean {
  if (!nodeExists(state, parentId) || !nodeExists(state, childId)) return false;
  if (parentId === childId) return true;
  let current: string | null = parentId;
  const visited = new Set<string>();
  while (current) {
    if (current === childId) return true;
    if (visited.has(current)) return true;
    visited.add(current);
    current = state.nodes[current]?.parentId ?? null;
  }
  return false;
}

export function connectNodes(
  state: WorkflowGraphState,
  parentId: string,
  childId: string,
): WorkflowGraphState {
  if (!nodeExists(state, parentId) || !nodeExists(state, childId)) return state;
  if (parentId === childId) return state;
  const child = state.nodes[childId];
  if (!child || child.kind === "reference") return state;
  if (child.parentId === parentId) return state;
  if (wouldCreateCycle(state, parentId, childId)) return state;
  const next = cloneState(state);
  const target = next.nodes[childId];
  if (!target) return state;
  target.parentId = parentId;
  return next;
}

export function disconnectNode(state: WorkflowGraphState, childId: string): WorkflowGraphState {
  if (!nodeExists(state, childId)) return state;
  const child = state.nodes[childId];
  if (!child || child.parentId === null) return state;
  const next = cloneState(state);
  const target = next.nodes[childId];
  if (!target) return state;
  target.parentId = null;
  return next;
}

export function setVariant(
  state: WorkflowGraphState,
  nodeId: string,
  variantId: string,
): WorkflowGraphState {
  const node = state.nodes[nodeId];
  if (!node) return state;
  if (!node.variants.some((variant) => variant.id === variantId)) return state;
  if (node.selectedVariantId === variantId) return state;
  const next = cloneState(state);
  const target = next.nodes[nodeId];
  if (!target) return state;
  target.selectedVariantId = variantId;
  return next;
}

export function moveNode(
  state: WorkflowGraphState,
  nodeId: string,
  x: number,
  y: number,
): WorkflowGraphState {
  const node = state.nodes[nodeId];
  if (!node) return state;
  const nextX = Number.isFinite(x) ? x : node.x;
  const nextY = Number.isFinite(y) ? y : node.y;
  if (node.x === nextX && node.y === nextY) return state;
  return { ...state, nodes: { ...state.nodes, [nodeId]: { ...node, x: nextX, y: nextY } } };
}

export function updateNodePrompt(
  state: WorkflowGraphState,
  nodeId: string,
  prompt: string,
): WorkflowGraphState {
  const node = state.nodes[nodeId];
  if (!node || node.prompt === prompt) return state;
  const next = cloneState(state);
  const target = next.nodes[nodeId];
  if (!target) return state;
  target.prompt = prompt;
  return next;
}

export function updateNodeTitle(
  state: WorkflowGraphState,
  nodeId: string,
  title: string,
): WorkflowGraphState {
  const node = state.nodes[nodeId];
  if (!node) return state;
  const normalized = normalizeTitle(title, node.title);
  if (node.title === normalized) return state;
  const next = cloneState(state);
  const target = next.nodes[nodeId];
  if (!target) return state;
  target.title = normalized;
  return next;
}

export function removeNode(state: WorkflowGraphState, nodeId: string): WorkflowGraphState {
  if (!nodeExists(state, nodeId)) return state;
  const next = cloneState(state);
  delete next.nodes[nodeId];
  next.nodeOrder = next.nodeOrder.filter((id) => id !== nodeId);
  for (const id of next.nodeOrder) {
    const node = next.nodes[id];
    if (node?.parentId === nodeId) node.parentId = null;
  }
  return next;
}

export function appendNodeVariant(
  state: WorkflowGraphState,
  nodeId: string,
  variant: WorkflowVariant,
  select = true,
): WorkflowGraphState {
  const node = state.nodes[nodeId];
  if (!node) return state;
  if (node.variants.some((item) => item.id === variant.id)) return state;
  const next = cloneState(state);
  const target = next.nodes[nodeId];
  if (!target) return state;
  target.variants = [...target.variants, { ...variant }];
  if (select || !target.selectedVariantId) target.selectedVariantId = variant.id;
  return next;
}

export function getSelectedVariant(node: WorkflowNode | null | undefined): WorkflowVariant | null {
  if (!node) return null;
  if (node.selectedVariantId) {
    const selected = node.variants.find((variant) => variant.id === node.selectedVariantId);
    if (selected) return selected;
  }
  return node.variants[0] ?? null;
}

export function getNodeAsset(
  state: WorkflowGraphState,
  nodeId: string | null | undefined,
  assets?: Record<string, WorkflowAsset>,
): WorkflowAsset | null {
  if (!nodeId) return null;
  const node = state.nodes[nodeId];
  const variant = getSelectedVariant(node);
  if (!variant) return null;
  return assets?.[variant.assetId] ?? null;
}

export function getParentAsset(
  state: WorkflowGraphState,
  nodeId: string,
  assets?: Record<string, WorkflowAsset>,
): WorkflowAsset | null {
  const node = state.nodes[nodeId];
  if (!node?.parentId) return null;
  return getNodeAsset(state, node.parentId, assets);
}

export function createVariant(assetId: string, id: string = createWorkflowId()): WorkflowVariant {
  return { id, assetId, createdAt: Date.now() };
}

export function isWorkflowDropFile(file: File): file is File & { type: string } {
  return file.type.startsWith("image/") || file.type.startsWith("video/");
}

export function mapDroppedFilesToAssets(files: Iterable<File>): WorkflowDropAsset[] {
  const result: WorkflowDropAsset[] = [];
  for (const file of Array.from(files)) {
    if (!isWorkflowDropFile(file)) continue;
    const kind = file.type.startsWith("video/") ? "video" : "image";
    result.push({
      file,
      kind,
      name: file.name || (kind === "video" ? "dropped-video" : "dropped-image"),
      type: file.type || (kind === "video" ? "video/mp4" : "image/png"),
    });
  }
  return result;
}
