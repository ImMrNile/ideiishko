import {
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "~/components/ui/dialog";
import { DownloadIcon, FileIcon, FolderIcon, Maximize2, Trash2, XIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";

import { applyLutFilter } from "../media-editor/mediaEditorLogic";
import {
  addChild,
  addReference,
  connectNodes,
  DEFAULT_NODE_WIDTH,
  defaultWorkflowGraphLabels,
  disconnectNode,
  getAssetPreviewKind,
  getNodeAsset,
  getNodeSize,
  getParentAsset,
  getSelectedVariant,
  mapDroppedFilesToAssets,
  moveNode,
  removeNode,
  resizeNode,
  setNodePreviewPreset,
  setVariant,
  updateNodePrompt,
  updateNodeTitle,
  wouldCreateCycle,
  type WorkflowAsset,
  type WorkflowGraphLabels,
  type WorkflowGraphState,
  type WorkflowNode,
} from "./workflowGraphLogic";

type WorkflowGraphLabelOverrides = Partial<WorkflowGraphLabels> & {
  canvasAriaLabel?: string;
};

export interface WorkflowGraphProps {
  value: WorkflowGraphState;
  onChange: (next: WorkflowGraphState) => void;
  onGenerate?: (node: WorkflowNode, parentAsset: WorkflowAsset | null) => void | Promise<void>;
  onImportFile?: (file: File, kind: "image" | "video") => void | Promise<void>;
  assets?: Record<string, WorkflowAsset>;
  labels?: WorkflowGraphLabelOverrides;
  className?: string;
  selectedNodeId?: string | null;
  onSelectNodeId?: (id: string | null) => void;
  expandedControls?: React.ReactNode;
  onExpandedChange?: (expanded: boolean) => void;
}

interface DragState {
  mode: "move" | "resize";
  nodeId: string;
  pointerId: number;
  startX: number;
  startY: number;
  originX: number;
  originY: number;
  x: number;
  y: number;
}

interface LinkState {
  fromNodeId: string;
  pointerId: number;
  startX: number;
  startY: number;
  currentX: number;
  currentY: number;
}

const NODE_HEIGHT_EST = 520;
const PORT_OFFSET_Y = 24;
const MIN_NODE_POSITION = 8;
const DEFAULT_CANVAS_ARIA_LABEL = "Workflow canvas";

function nodeCenterRight(node: WorkflowNode) {
  return { x: node.x + getNodeSize(node).width - 1, y: node.y + PORT_OFFSET_Y };
}

function nodeCenterLeft(node: WorkflowNode) {
  return { x: node.x + 1, y: node.y + PORT_OFFSET_Y };
}

function bezierPath(x1: number, y1: number, x2: number, y2: number): string {
  const dx = Math.max(48, Math.abs(x2 - x1) * 0.45);
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
}

function downloadAsset(asset: WorkflowAsset, fallbackName: string) {
  const link = document.createElement("a");
  link.href = asset.url;
  link.download = asset.name || fallbackName;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
}

export function WorkflowGraph({
  value,
  onChange,
  onGenerate,
  onImportFile,
  assets = {},
  labels: labelOverrides,
  className,
  selectedNodeId: selectedNodeIdProp,
  onSelectNodeId,
  expandedControls,
  onExpandedChange,
}: WorkflowGraphProps) {
  const labels = useMemo(
    () => ({ ...defaultWorkflowGraphLabels, ...labelOverrides }),
    [labelOverrides],
  );
  const canvasAriaLabel = labelOverrides?.canvasAriaLabel ?? DEFAULT_CANVAS_ARIA_LABEL;
  const canvasRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const expandRef = useRef<HTMLButtonElement>(null);
  const restoreExpandFocus = useRef(false);
  const viewportPosition = useRef({ left: 0, top: 0 });
  const presetHintId = useId();
  const [expanded, setExpanded] = useState(false);
  const [drag, setDrag] = useState<DragState | null>(null);
  const [link, setLink] = useState<LinkState | null>(null);
  const [outputNodeId, setOutputNodeId] = useState<string | null>(null);
  const [selectedNodeIdState, setSelectedNodeIdState] = useState<string | null>(null);
  const selectedNodeId =
    selectedNodeIdProp === undefined ? selectedNodeIdState : selectedNodeIdProp;
  const setSelectedNodeId = useCallback(
    (id: string | null) => {
      if (id === selectedNodeId) return;
      if (selectedNodeIdProp === undefined) setSelectedNodeIdState(id);
      onSelectNodeId?.(id);
    },
    [onSelectNodeId, selectedNodeId, selectedNodeIdProp],
  );

  const lastSelection = useRef(selectedNodeId);
  useLayoutEffect(() => {
    if (lastSelection.current === selectedNodeId) return;
    lastSelection.current = selectedNodeId;
    const canvas = canvasRef.current;
    if (!selectedNodeId || !canvas || canvas.contains(document.activeElement)) return;
    canvas.querySelector(`[data-node-id="${CSS.escape(selectedNodeId)}"]`)?.scrollIntoView({
      block: "nearest",
      inline: "nearest",
    });
  }, [selectedNodeId]);

  const restoreScroll = useCallback((element: HTMLDivElement | null) => {
    scrollRef.current = element;
    if (element) element.scrollTo(viewportPosition.current);
  }, []);

  const changeExpanded = (open: boolean) => {
    const scroll = scrollRef.current;
    if (scroll) viewportPosition.current = { left: scroll.scrollLeft, top: scroll.scrollTop };
    setDrag(null);
    setLink(null);
    setOutputNodeId(null);
    restoreExpandFocus.current = !open;
    setExpanded(open);
  };
  useLayoutEffect(() => {
    if (!expanded && restoreExpandFocus.current) {
      restoreExpandFocus.current = false;
      expandRef.current?.focus({ preventScroll: true });
    }
  }, [expanded]);
  const [announcement, setAnnouncement] = useState("");
  const [busyIds, setBusyIds] = useState<Record<string, boolean>>({});
  const [isDropActive, setIsDropActive] = useState(false);

  const nodes = useMemo(() => {
    const list: WorkflowNode[] = [];
    for (const id of value.nodeOrder) {
      const node = value.nodes[id];
      if (!node) continue;
      if (drag?.nodeId !== id) list.push(node);
      else if (drag.mode === "move") list.push({ ...node, x: drag.x, y: drag.y });
      else list.push({ ...node, width: drag.x, height: drag.y });
    }
    return list;
  }, [drag, value]);
  const displayedNodes = new Map(nodes.map((node) => [node.id, node]));

  const bounds = useMemo(() => {
    let maxX = 960;
    let maxY = 560;
    for (const node of nodes) {
      const size = getNodeSize(node);
      maxX = Math.max(maxX, node.x + size.width + 180);
      maxY = Math.max(maxY, node.y + (size.height ?? NODE_HEIGHT_EST) + 120);
    }
    return { width: maxX, height: maxY };
  }, [nodes]);

  const getCanvasPoint = useCallback((clientX: number, clientY: number) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return { x: clientX - rect.left, y: clientY - rect.top };
  }, []);

  function changeGraph(next: WorkflowGraphState) {
    if (next !== value) onChange(next);
  }

  function geometryChange(mode: DragState["mode"], nodeId: string, x: number, y: number) {
    return mode === "move"
      ? moveNode(value, nodeId, Math.max(MIN_NODE_POSITION, x), Math.max(MIN_NODE_POSITION, y))
      : resizeNode(value, nodeId, x, y);
  }

  function geometryHandlers(mode: DragState["mode"], node: WorkflowNode) {
    function getOrigin(element: HTMLButtonElement) {
      const size = getNodeSize(node);
      const card = element.closest("article");
      return mode === "move"
        ? { x: node.x, y: node.y }
        : { x: size.width, y: size.height ?? card?.offsetHeight ?? NODE_HEIGHT_EST };
    }

    function getUpdate(event: ReactPointerEvent<HTMLButtonElement>) {
      if (drag?.nodeId !== node.id || drag.mode !== mode || drag.pointerId !== event.pointerId) {
        return null;
      }
      const point = getCanvasPoint(event.clientX, event.clientY);
      return {
        ...drag,
        x: drag.originX + point.x - drag.startX,
        y: drag.originY + point.y - drag.startY,
      };
    }

    function cancel(event: ReactPointerEvent<HTMLButtonElement>) {
      if (drag?.pointerId === event.pointerId) setDrag(null);
    }

    return {
      onPointerDown(event: ReactPointerEvent<HTMLButtonElement>) {
        if (event.button !== 0 || drag || link) return;
        const start = getCanvasPoint(event.clientX, event.clientY);
        const origin = getOrigin(event.currentTarget);
        event.currentTarget.focus({ preventScroll: true });
        event.currentTarget.setPointerCapture(event.pointerId);
        setDrag({
          mode,
          nodeId: node.id,
          pointerId: event.pointerId,
          startX: start.x,
          startY: start.y,
          originX: origin.x,
          originY: origin.y,
          ...origin,
        });
      },
      onPointerMove(event: ReactPointerEvent<HTMLButtonElement>) {
        const update = getUpdate(event);
        if (!update) return;
        if (mode === "move") {
          update.x = Math.max(MIN_NODE_POSITION, update.x);
          update.y = Math.max(MIN_NODE_POSITION, update.y);
        }
        setDrag(update);
      },
      onPointerUp(event: ReactPointerEvent<HTMLButtonElement>) {
        const update = getUpdate(event);
        if (!update) return;
        if (update.x !== update.originX || update.y !== update.originY) {
          changeGraph(geometryChange(mode, node.id, update.x, update.y));
        }
        setDrag(null);
      },
      onPointerCancel: cancel,
      onLostPointerCapture: cancel,
      onKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
        const step = event.shiftKey ? 48 : 8;
        const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
        const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
        if (!dx && !dy) return;
        event.preventDefault();
        const origin = getOrigin(event.currentTarget);
        changeGraph(geometryChange(mode, node.id, origin.x + dx, origin.y + dy));
      },
    };
  }

  const handleCanvasDragOver = useCallback((event: ReactDragEvent) => {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setIsDropActive(true);
  }, []);

  const handleCanvasDragLeave = useCallback((event: ReactDragEvent) => {
    const next = event.relatedTarget as Node | null;
    if (next && event.currentTarget.contains(next)) return;
    setIsDropActive(false);
  }, []);

  const handleCanvasDrop = useCallback(
    (event: ReactDragEvent) => {
      event.preventDefault();
      setIsDropActive(false);
      if (!onImportFile) return;
      const dropped = mapDroppedFilesToAssets(event.dataTransfer?.files ?? []);
      for (const asset of dropped) void onImportFile(asset.file, asset.kind);
    },
    [onImportFile],
  );

  function selectOutput(node: WorkflowNode) {
    setOutputNodeId(node.id);
    setAnnouncement(`${labels.connect}: ${node.title}`);
  }

  function connectToInput(sourceId: string, childId: string) {
    if (sourceId === childId) return;
    if (wouldCreateCycle(value, sourceId, childId)) {
      setAnnouncement(labels.cycleError);
      return;
    }
    changeGraph(connectNodes(value, sourceId, childId));
    setOutputNodeId(null);
  }

  function beginLink(event: ReactPointerEvent<HTMLButtonElement>, node: WorkflowNode) {
    if (event.button !== 0 || drag || link) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    selectOutput(node);
    const start = nodeCenterRight(node);
    setLink({
      fromNodeId: node.id,
      pointerId: event.pointerId,
      startX: start.x,
      startY: start.y,
      currentX: start.x,
      currentY: start.y,
    });
  }

  function updateLink(event: ReactPointerEvent<HTMLDivElement>) {
    if (link?.pointerId !== event.pointerId) return;
    const point = getCanvasPoint(event.clientX, event.clientY);
    setLink({ ...link, currentX: point.x, currentY: point.y });
  }

  function finishLink(event: ReactPointerEvent<HTMLDivElement>) {
    if (link?.pointerId !== event.pointerId) return;
    setLink(null);
    const target = document.elementFromPoint(event.clientX, event.clientY);
    const childId = target?.closest<HTMLElement>("[data-input-node-id]")?.dataset.inputNodeId;
    if (childId && event.currentTarget.contains(target)) {
      connectToInput(link.fromNodeId, childId);
    } else if (target === event.currentTarget) {
      const point = getCanvasPoint(event.clientX, event.clientY);
      changeGraph(
        addChild(value, link.fromNodeId, {
          x: Math.max(MIN_NODE_POSITION, point.x - DEFAULT_NODE_WIDTH / 2),
          y: Math.max(MIN_NODE_POSITION, point.y - PORT_OFFSET_Y),
        }),
      );
      setOutputNodeId(null);
    }
  }

  function deleteNode(nodeId: string) {
    changeGraph(removeNode(value, nodeId));
    if (selectedNodeId === nodeId) setSelectedNodeId(null);
    if (outputNodeId === nodeId) setOutputNodeId(null);
    if (link?.fromNodeId === nodeId) setLink(null);
    if (drag?.nodeId === nodeId) setDrag(null);
    canvasRef.current?.focus({ preventScroll: true });
  }

  function handleCanvasKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape" && (drag || link || outputNodeId)) {
      event.preventDefault();
      event.stopPropagation();
      setDrag(null);
      setLink(null);
      setOutputNodeId(null);
      return;
    }
    const target = event.target as HTMLElement;
    if (
      event.defaultPrevented ||
      target.closest("input, textarea, select") ||
      target.isContentEditable
    )
      return;
    if (
      (event.key === "Delete" || event.key === "Backspace") &&
      !event.repeat &&
      selectedNodeId &&
      value.nodes[selectedNodeId]
    ) {
      event.preventDefault();
      deleteNode(selectedNodeId);
    } else if (
      target === event.currentTarget &&
      (event.key === "Enter" || event.key === " ") &&
      outputNodeId
    ) {
      event.preventDefault();
      changeGraph(addChild(value, outputNodeId));
      setOutputNodeId(null);
    }
  }

  const handleGenerate = useCallback(
    async (node: WorkflowNode) => {
      if (!onGenerate || busyIds[node.id]) return;
      setBusyIds((current) => ({ ...current, [node.id]: true }));
      try {
        await onGenerate(node, getParentAsset(value, node.id, assets));
      } finally {
        setBusyIds((current) => ({ ...current, [node.id]: false }));
      }
    },
    [assets, busyIds, onGenerate, value],
  );

  const addReferenceNode = useCallback(() => {
    const scroll = scrollRef.current;
    const offset = (nodes.length % 5) * 24;
    onChange(
      addReference(value, {
        x: (scroll?.scrollLeft ?? 0) + 40 + offset,
        y: (scroll?.scrollTop ?? 0) + 40 + offset,
      }),
    );
  }, [nodes.length, onChange, value]);

  const addFrameNode = useCallback(() => {
    const scroll = scrollRef.current;
    const offset = (nodes.length % 5) * 24;
    onChange(
      addChild(value, null, {
        x: (scroll?.scrollLeft ?? 0) + 72 + offset,
        y: (scroll?.scrollTop ?? 0) + 72 + offset,
      }),
    );
  }, [nodes.length, onChange, value]);

  const workspace = (
    <div
      data-workflow-graph=""
      className={cn(
        "flex flex-col overflow-hidden rounded-2xl border border-border bg-muted/40 text-foreground",
        expanded
          ? "h-full min-h-0 rounded-none border-0 bg-background"
          : cn(nodes.length > 0 ? "h-[460px] md:h-[560px]" : "h-[300px] md:h-[360px]", className),
      )}
    >
      <div className="flex flex-wrap items-center gap-2.5 border-b border-border px-3 py-3 text-ui-sm sm:px-4">
        <button
          type="button"
          className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-border bg-background px-3 py-2 hover:bg-card"
          onClick={addReferenceNode}
        >
          <FileIcon className="size-3.5" aria-hidden="true" />
          {labels.addReference}
        </button>
        <button
          type="button"
          className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-border bg-background px-3 py-2 hover:bg-card"
          onClick={addFrameNode}
        >
          <FolderIcon className="size-3.5" aria-hidden="true" />
          {labels.addFrame}
        </button>
        {outputNodeId ? (
          <button
            type="button"
            className="min-h-9 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-amber-700"
            onClick={() => {
              setOutputNodeId(null);
              setLink(null);
            }}
          >
            {labels.cancelConnect}
          </button>
        ) : null}
        {expanded ? (
          <DialogClose className="ml-auto" render={<Button variant="outline" />}>
            <XIcon aria-hidden="true" />
            {labels.collapseWorkspace}
          </DialogClose>
        ) : (
          <DialogTrigger ref={expandRef} className="ml-auto" render={<Button variant="outline" />}>
            <Maximize2 aria-hidden="true" />
            {labels.expandWorkspace}
          </DialogTrigger>
        )}
      </div>

      <div ref={restoreScroll} className="relative min-h-0 flex-1 overflow-auto overscroll-contain">
        <div
          ref={canvasRef}
          role="region"
          aria-label={canvasAriaLabel}
          tabIndex={0}
          data-testid="workflow-canvas"
          className={cn(
            "relative min-h-full min-w-full outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset",
            isDropActive && "bg-primary/5 ring-2 ring-primary/30 ring-inset",
          )}
          style={{
            width: bounds.width,
            height: bounds.height,
            backgroundImage:
              "radial-gradient(circle, color-mix(in srgb, var(--color-border) 70%, transparent) 1px, transparent 1px)",
            backgroundSize: "24px 24px",
            backgroundPosition: "0 0",
          }}
          onDragOver={handleCanvasDragOver}
          onDragEnter={handleCanvasDragOver}
          onDragLeave={handleCanvasDragLeave}
          onDrop={handleCanvasDrop}
          onKeyDown={handleCanvasKeyDown}
          onPointerMove={updateLink}
          onPointerUp={finishLink}
          onLostPointerCapture={(event) => {
            if (link?.pointerId === event.pointerId) setLink(null);
          }}
          onPointerCancel={(event) => {
            if (link?.pointerId !== event.pointerId) return;
            setLink(null);
            setOutputNodeId(null);
          }}
          onPointerDown={(event) => {
            if (event.target === event.currentTarget) setSelectedNodeId(null);
          }}
        >
          {isDropActive ? (
            <div className="pointer-events-none absolute inset-0 z-20 flex items-start justify-center pt-6">
              <div className="rounded-full border border-primary/30 bg-background/95 px-3 py-1.5 text-ui-xs font-medium text-primary shadow-sm">
                {labels.dropMedia}
              </div>
            </div>
          ) : null}
          {value.nodeOrder.length === 0 && !isDropActive ? (
            <div className="pointer-events-none absolute top-4 left-4 max-w-[calc(100%-2rem)] rounded-xl border border-dashed border-border bg-background/85 px-3 py-2 text-ui-sm text-muted-foreground">
              {labels.emptyCanvas}
            </div>
          ) : null}
          <svg
            className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
            aria-hidden="true"
          >
            {nodes.map((node) => {
              if (!node.parentId) return null;
              const parent = displayedNodes.get(node.parentId);
              if (!parent) return null;
              const start = nodeCenterRight(parent);
              const end = nodeCenterLeft(node);
              return (
                <path
                  key={`${parent.id}-${node.id}`}
                  d={bezierPath(start.x, start.y, end.x, end.y)}
                  fill="none"
                  stroke="currentColor"
                  strokeOpacity="0.45"
                  strokeWidth="2"
                />
              );
            })}
            {link ? (
              <path
                d={bezierPath(link.startX, link.startY, link.currentX, link.currentY)}
                fill="none"
                stroke="currentColor"
                strokeOpacity="0.8"
                strokeWidth="2"
                strokeDasharray="6 6"
              />
            ) : null}
          </svg>

          {nodes.map((node) => {
            const selected = getSelectedVariant(node);
            const asset = getNodeAsset(value, node.id, assets);
            const previewKind = asset ? getAssetPreviewKind(asset) : null;
            const preset = node.previewPreset ?? "none";
            const filter = applyLutFilter(preset);
            const size = getNodeSize(node);
            const parentAsset = getParentAsset(value, node.id, assets);
            const isOutputSelected = outputNodeId === node.id;
            const canInput = node.kind === "generation";

            return (
              <article
                key={node.id}
                data-node-id={node.id}
                className={cn(
                  "absolute flex flex-col rounded-2xl border bg-card/95 shadow-sm transition-shadow",
                  selectedNodeId === node.id
                    ? "z-10 border-primary ring-2 ring-primary/25"
                    : "border-border",
                )}
                style={{ left: node.x, top: node.y, ...size }}
                onPointerDown={(event) => {
                  if (event.button !== 0) return;
                  if (
                    !(event.target as Element).closest("button, input, textarea, select, video")
                  ) {
                    canvasRef.current?.focus({ preventScroll: true });
                  }
                  setSelectedNodeId(node.id);
                }}
                onFocus={() => setSelectedNodeId(node.id)}
              >
                <div className="relative flex h-[46px] shrink-0 items-center gap-2 border-b border-border px-5">
                  {canInput ? (
                    <button
                      type="button"
                      data-input-node-id={node.id}
                      aria-label={`${labels.input}: ${node.title}`}
                      className="absolute -left-px top-1/2 z-10 size-5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-border bg-background text-ui-xs leading-none"
                      onClick={() => {
                        if (outputNodeId) connectToInput(outputNodeId, node.id);
                      }}
                    >
                      •
                    </button>
                  ) : null}
                  <button
                    type="button"
                    data-output-node-id={node.id}
                    aria-label={`${labels.output}: ${node.title}`}
                    aria-pressed={isOutputSelected}
                    className={cn(
                      "absolute -right-px top-1/2 z-10 size-5 -translate-y-1/2 translate-x-1/2 touch-none rounded-full border border-border bg-background text-ui-xs leading-none",
                      isOutputSelected && "bg-amber-400 text-black",
                    )}
                    onPointerDown={(event) => beginLink(event, node)}
                    onClick={(event) => {
                      if (event.detail === 0) selectOutput(node);
                    }}
                  >
                    •
                  </button>
                  <button
                    type="button"
                    aria-label={`${labels.move}: ${node.title}`}
                    title={labels.move}
                    className="grid size-8 shrink-0 cursor-grab touch-none place-items-center rounded-md text-muted-foreground hover:bg-muted active:cursor-grabbing"
                    {...geometryHandlers("move", node)}
                  >
                    <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4 fill-current">
                      {[4, 8, 12].map((y) => (
                        <g key={y}>
                          <circle cx="6" cy={y} r="1.15" />
                          <circle cx="10" cy={y} r="1.15" />
                        </g>
                      ))}
                    </svg>
                  </button>
                  <input
                    className="min-w-0 flex-1 bg-transparent text-ui-sm font-medium outline-none"
                    value={node.title}
                    aria-label={node.title}
                    onChange={(event) =>
                      onChange(updateNodeTitle(value, node.id, event.target.value))
                    }
                  />
                  <button
                    type="button"
                    className="grid size-8 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-destructive"
                    aria-label={`${labels.delete} ${node.title}`}
                    title={labels.delete}
                    onClick={() => deleteNode(node.id)}
                  >
                    <Trash2 className="size-4" aria-hidden="true" />
                  </button>
                </div>

                <div className="min-h-0 flex-1 space-y-3 overflow-auto px-4 pt-3 pb-6">
                  {canInput ? (
                    <div className="flex items-center gap-2 text-ui-xs opacity-75">
                      <span className="truncate">
                        {node.parentId
                          ? (value.nodes[node.parentId]?.title ?? node.parentId)
                          : labels.noParent}
                      </span>
                      {node.parentId ? (
                        <button
                          type="button"
                          className="ml-auto rounded px-1 hover:bg-muted"
                          aria-label={`${labels.disconnect}: ${node.title}`}
                          onClick={() => onChange(disconnectNode(value, node.id))}
                        >
                          ×
                        </button>
                      ) : null}
                    </div>
                  ) : null}

                  {asset ? (
                    <div className="space-y-2">
                      {previewKind === "image" ? (
                        <img
                          src={asset.url}
                          alt={node.title}
                          draggable={false}
                          className="max-h-72 w-full rounded-md border border-border object-contain"
                          style={{ filter }}
                        />
                      ) : previewKind === "video" ? (
                        // Uploaded and generated assets do not provide a caption track.
                        // oxlint-disable-next-line jsx-a11y/media-has-caption
                        <video
                          src={asset.url}
                          aria-label={node.title}
                          className="max-h-72 w-full rounded-md border border-border object-contain"
                          style={{ filter }}
                          controls
                          playsInline
                          preload="metadata"
                        />
                      ) : null}
                      {previewKind ? (
                        <label className="block space-y-1 text-ui-xs">
                          <span>{labels.previewColor}</span>
                          <select
                            className="w-full rounded-md border border-border bg-background px-2 py-1"
                            aria-label={labels.previewColor}
                            value={filter ? preset : "none"}
                            aria-describedby={`${presetHintId}-${node.id}`}
                            onChange={(event) =>
                              changeGraph(setNodePreviewPreset(value, node.id, event.target.value))
                            }
                          >
                            {Object.entries(labels.previewPresets).map(([key, label]) => (
                              <option key={key} value={key}>
                                {label}
                              </option>
                            ))}
                          </select>
                          <span
                            id={`${presetHintId}-${node.id}`}
                            className="block text-muted-foreground"
                          >
                            {labels.previewOnly}
                          </span>
                        </label>
                      ) : null}
                      <div className="flex gap-2">
                        <button
                          type="button"
                          className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-border px-3 py-2 text-ui-xs hover:bg-muted"
                          title={labels.downloadOriginal}
                          aria-label={labels.downloadOriginal}
                          onClick={() => downloadAsset(asset, node.title)}
                        >
                          <DownloadIcon className="size-3.5" aria-hidden="true" />
                          {labels.download}
                        </button>
                        {selected?.assetId ? (
                          <span className="truncate text-ui-xs opacity-60">{selected.assetId}</span>
                        ) : null}
                      </div>
                    </div>
                  ) : (
                    <div className="flex h-36 items-center justify-center rounded-md border border-dashed border-border text-ui-xs opacity-60">
                      {node.kind === "reference" ? labels.addReference : labels.missingParentOutput}
                    </div>
                  )}

                  {node.variants.length > 1 ? (
                    <div className="flex flex-wrap gap-1" aria-label={labels.parentVariant}>
                      {node.variants.map((variant, index) => {
                        const active = variant.id === node.selectedVariantId;
                        return (
                          <button
                            key={variant.id}
                            type="button"
                            aria-pressed={active}
                            className={cn(
                              "rounded border px-2 py-0.5 text-ui-xs",
                              active
                                ? "border-foreground/40 bg-foreground/10"
                                : "border-border opacity-70",
                            )}
                            onClick={() => onChange(setVariant(value, node.id, variant.id))}
                          >
                            {index + 1}
                          </button>
                        );
                      })}
                    </div>
                  ) : null}

                  {node.kind === "generation" ? (
                    <>
                      <label className="block space-y-1">
                        <span className="text-ui-xs opacity-70">{labels.prompt}</span>
                        <textarea
                          className="min-h-24 w-full resize-y rounded-lg border border-border bg-transparent px-3 py-2 text-ui-sm outline-none focus:border-foreground/30"
                          value={node.prompt ?? ""}
                          onChange={(event) =>
                            onChange(updateNodePrompt(value, node.id, event.target.value))
                          }
                        />
                      </label>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          className="min-h-9 rounded-lg bg-card px-3 py-2 text-ui-sm text-foreground disabled:opacity-50"
                          disabled={busyIds[node.id] || !onGenerate}
                          onClick={() => void handleGenerate(node)}
                        >
                          {busyIds[node.id] ? "..." : labels.generate}
                        </button>
                        {node.parentId ? (
                          <span className="truncate text-ui-xs opacity-60">
                            {labels.parentVariant}:{" "}
                            {parentAsset?.name ??
                              getSelectedVariant(value.nodes[node.parentId])?.assetId ??
                              labels.noParent}
                          </span>
                        ) : null}
                      </div>
                    </>
                  ) : null}
                </div>
                <button
                  type="button"
                  aria-label={`${labels.resize}: ${node.title}`}
                  title={labels.resize}
                  className="absolute right-0 bottom-0 grid size-6 cursor-nwse-resize touch-none place-items-center rounded-br-2xl bg-card text-muted-foreground hover:text-foreground"
                  {...geometryHandlers("resize", node)}
                >
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 16 16"
                    className="size-4"
                    fill="none"
                    stroke="currentColor"
                  >
                    <path d="m5 12 7-7m-3 7 3-3" />
                  </svg>
                </button>
              </article>
            );
          })}
        </div>
      </div>

      <div className="sr-only" aria-live="polite">
        {announcement}
      </div>
    </div>
  );
  return (
    <Dialog
      open={expanded}
      onOpenChange={(open) => {
        changeExpanded(open);
        onExpandedChange?.(open);
      }}
    >
      {expanded ? (
        <DialogPopup fullScreen showCloseButton={false} finalFocus={false}>
          <DialogTitle className="sr-only">{canvasAriaLabel}</DialogTitle>
          <div className="flex h-full min-h-0 flex-col pt-[var(--app-top-notch-clearance,2.75rem)]">
            <div className="min-h-0 flex-1">{workspace}</div>
            {expandedControls ? (
              <div className="max-h-[55dvh] shrink-0 overflow-y-auto border-t border-border p-3">
                {expandedControls}
              </div>
            ) : null}
          </div>
        </DialogPopup>
      ) : (
        workspace
      )}
    </Dialog>
  );
}
