import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

import { DownloadIcon, FileIcon, FolderIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";

import {
  addChild,
  addReference,
  connectNodes,
  createEmptyWorkflowGraphState,
  defaultWorkflowGraphLabels,
  disconnectNode,
  getNodeAsset,
  getParentAsset,
  getSelectedVariant,
  mapDroppedFilesToAssets,
  moveNode,
  removeNode,
  setVariant,
  updateNodePrompt,
  updateNodeTitle,
  wouldCreateCycle,
  type WorkflowAsset,
  type WorkflowDropAsset,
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
}

interface DragState {
  nodeId: string;
  pointerId: number;
  startX: number;
  startY: number;
  originX: number;
  originY: number;
}

interface LinkState {
  fromNodeId: string;
  startX: number;
  startY: number;
  currentX: number;
  currentY: number;
}

interface SelectedPort {
  nodeId: string;
  port: "input" | "output";
}

const NODE_WIDTH = 296;
const NODE_HEIGHT_EST = 360;
const PORT_OFFSET_X = 14;
const PORT_OFFSET_Y = 28;
const DEFAULT_CANVAS_ARIA_LABEL = "Workflow canvas";

function nodeCenterRight(node: WorkflowNode) {
  return { x: node.x + NODE_WIDTH - PORT_OFFSET_X, y: node.y + PORT_OFFSET_Y };
}

function nodeCenterLeft(node: WorkflowNode) {
  return { x: node.x + PORT_OFFSET_X, y: node.y + PORT_OFFSET_Y };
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
}: WorkflowGraphProps) {
  const labels = useMemo(
    () => ({ ...defaultWorkflowGraphLabels, ...labelOverrides }),
    [labelOverrides],
  );
  const canvasAriaLabel = labelOverrides?.canvasAriaLabel ?? DEFAULT_CANVAS_ARIA_LABEL;
  const canvasRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<DragState | null>(null);
  const [link, setLink] = useState<LinkState | null>(null);
  const [selectedPort, setSelectedPort] = useState<SelectedPort | null>(null);
  const [selectedNodeIdState, setSelectedNodeIdState] = useState<string | null>(null);
  const selectedNodeId = selectedNodeIdProp ?? selectedNodeIdState;
  const setSelectedNodeId = useCallback(
    (id: string | null) => {
      if (selectedNodeIdProp === undefined) setSelectedNodeIdState(id);
      onSelectNodeId?.(id);
    },
    [onSelectNodeId, selectedNodeIdProp],
  );

  useEffect(() => {
    if (!selectedNodeId) return;
    const node = value.nodes[selectedNodeId];
    const scroll = scrollRef.current;
    if (!node || !scroll) return;
    const left = Math.max(0, node.x - 24);
    const top = Math.max(0, node.y - 24);
    scroll.scrollTo({ left, top, behavior: "smooth" });
  }, [selectedNodeId, value.nodes]);
  const [announcement, setAnnouncement] = useState("");
  const [busyIds, setBusyIds] = useState<Record<string, boolean>>({});
  const [isDropActive, setIsDropActive] = useState(false);

  const nodes = useMemo(
    () =>
      value.nodeOrder
        .map((id) => value.nodes[id])
        .filter((node): node is WorkflowNode => Boolean(node)),
    [value],
  );

  const bounds = useMemo(() => {
    let maxX = 960;
    let maxY = 560;
    for (const node of nodes) {
      maxX = Math.max(maxX, node.x + NODE_WIDTH + 180);
      maxY = Math.max(maxY, node.y + NODE_HEIGHT_EST + 120);
    }
    return { width: maxX, height: maxY };
  }, [nodes]);

  const getCanvasPoint = useCallback((clientX: number, clientY: number) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return { x: clientX - rect.left, y: clientY - rect.top };
  }, []);

  useEffect(() => {
    if (!drag) return;
    const handleMove = (event: PointerEvent) => {
      if (event.pointerId !== drag.pointerId) return;
      const point = getCanvasPoint(event.clientX, event.clientY);
      onChange(
        moveNode(
          value,
          drag.nodeId,
          Math.max(8, drag.originX + (point.x - drag.startX)),
          Math.max(8, drag.originY + (point.y - drag.startY)),
        ),
      );
    };
    const handleUp = (event: PointerEvent) => {
      if (event.pointerId !== drag.pointerId) return;
      setDrag(null);
    };
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    window.addEventListener("pointercancel", handleUp);
    return () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
      window.removeEventListener("pointercancel", handleUp);
    };
  }, [drag, getCanvasPoint, onChange, value]);

  useEffect(() => {
    if (!link) return;
    const handleMove = (event: PointerEvent) => {
      const point = getCanvasPoint(event.clientX, event.clientY);
      setLink((current) =>
        current ? { ...current, currentX: point.x, currentY: point.y } : current,
      );
    };
    const handleUp = (event: PointerEvent) => {
      const target = document.elementFromPoint(event.clientX, event.clientY);
      const inputPort =
        target instanceof Element ? target.closest<HTMLElement>("[data-input-node-id]") : null;
      const outputPort =
        target instanceof Element ? target.closest<HTMLElement>("[data-output-node-id]") : null;
      const point = getCanvasPoint(event.clientX, event.clientY);

      setLink((current) => {
        if (!current) return null;
        if (inputPort?.dataset.inputNodeId) {
          const childId = inputPort.dataset.inputNodeId;
          if (childId !== current.fromNodeId) {
            if (wouldCreateCycle(value, current.fromNodeId, childId)) {
              setAnnouncement(labels.cycleError);
            } else {
              const next = connectNodes(value, current.fromNodeId, childId);
              if (next !== value) onChange(next);
            }
          }
        } else if (!outputPort) {
          const next = addChild(value, current.fromNodeId, {
            x: Math.max(8, point.x - NODE_WIDTH / 2),
            y: Math.max(8, point.y - 24),
          });
          onChange(next);
        }
        return null;
      });
    };
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setLink(null);
    };
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    window.addEventListener("keydown", handleKey);
    return () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
      window.removeEventListener("keydown", handleKey);
    };
  }, [getCanvasPoint, labels.cycleError, link, onChange, value]);

  const beginDrag = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>, node: WorkflowNode) => {
      if (event.button !== 0) return;
      const point = getCanvasPoint(event.clientX, event.clientY);
      setDrag({
        nodeId: node.id,
        pointerId: event.pointerId,
        startX: point.x,
        startY: point.y,
        originX: node.x,
        originY: node.y,
      });
      event.currentTarget.setPointerCapture?.(event.pointerId);
    },
    [getCanvasPoint],
  );

  const beginLink = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>, nodeId: string) => {
      if (event.button !== 0) return;
      event.stopPropagation();
      const point = getCanvasPoint(event.clientX, event.clientY);
      setSelectedPort({ nodeId, port: "output" });
      setLink({
        fromNodeId: nodeId,
        startX: point.x,
        startY: point.y,
        currentX: point.x,
        currentY: point.y,
      });
    },
    [getCanvasPoint],
  );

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

  const completeLinkToInput = useCallback(
    (childId: string) => {
      if (!link) return;
      if (childId === link.fromNodeId) {
        setLink(null);
        return;
      }
      if (wouldCreateCycle(value, link.fromNodeId, childId)) {
        setAnnouncement(labels.cycleError);
        setLink(null);
        return;
      }
      onChange(connectNodes(value, link.fromNodeId, childId));
      setLink(null);
    },
    [labels.cycleError, link, onChange, value],
  );

  const handlePortKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLButtonElement>, nodeId: string, port: "input" | "output") => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      event.stopPropagation();
      if (port === "output") {
        setSelectedPort({ nodeId, port: "output" });
        setAnnouncement(`${labels.connect}: ${nodeId}`);
        return;
      }
      if (selectedPort?.port === "output") {
        if (selectedPort.nodeId === nodeId) return;
        if (wouldCreateCycle(value, selectedPort.nodeId, nodeId)) {
          setAnnouncement(labels.cycleError);
          return;
        }
        onChange(connectNodes(value, selectedPort.nodeId, nodeId));
        setSelectedPort(null);
        return;
      }
      setSelectedPort({ nodeId, port: "input" });
    },
    [labels.connect, labels.cycleError, onChange, selectedPort, value],
  );

  const handleCanvasKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.key === "Escape") {
        setSelectedPort(null);
        setLink(null);
        return;
      }
      if ((event.key === "Enter" || event.key === " ") && selectedPort?.port === "output") {
        const target = event.target as HTMLElement;
        if (target === event.currentTarget) {
          event.preventDefault();
          const source = value.nodes[selectedPort.nodeId];
          const next = addChild(value, selectedPort.nodeId, {
            x: (source?.x ?? 40) + NODE_WIDTH + 80,
            y: source?.y ?? 40,
          });
          onChange(next);
          setSelectedPort(null);
        }
      }
    },
    [onChange, selectedPort, value],
  );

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
    const offset = nodes.length * 24;
    onChange(
      addReference(value, {
        x: (scroll?.scrollLeft ?? 0) + 40 + offset,
        y: (scroll?.scrollTop ?? 0) + 40 + offset,
      }),
    );
  }, [nodes.length, onChange, value]);

  const addFrameNode = useCallback(() => {
    const scroll = scrollRef.current;
    const offset = nodes.length * 24;
    onChange(
      addChild(value, null, {
        x: (scroll?.scrollLeft ?? 0) + 72 + offset,
        y: (scroll?.scrollTop ?? 0) + 72 + offset,
      }),
    );
  }, [nodes.length, onChange, value]);

  return (
    <div
      data-workflow-graph=""
      className={cn(
        "flex flex-col overflow-hidden rounded-2xl border border-border bg-muted/40 text-foreground",
        Object.keys(value.nodes).length > 0 ? "h-[460px] md:h-[560px]" : "h-[300px] md:h-[360px]",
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
        {selectedPort?.port === "output" ? (
          <button
            type="button"
            className="min-h-9 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-amber-700"
            onClick={() => setSelectedPort(null)}
          >
            {labels.cancelConnect}
          </button>
        ) : null}
        <div className="ml-auto hidden max-w-64 text-right text-ui-xs text-muted-foreground sm:block">
          {labels.emptyCanvas}
        </div>
      </div>

      <div ref={scrollRef} className="relative flex-1 overflow-auto">
        <div
          ref={canvasRef}
          role="region"
          aria-label={canvasAriaLabel}
          tabIndex={0}
          data-testid="workflow-canvas"
          className={cn(
            "relative min-h-full outline-none transition-colors",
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
          onKeyDown={(event) => {
            if ((event.key === "Delete" || event.key === "Backspace") && selectedNodeId) {
              const target = event.target as HTMLElement;
              const tag = target.tagName.toLowerCase();
              if (tag === "input" || tag === "textarea" || target.isContentEditable) return;
              event.preventDefault();
              onChange(removeNode(value, selectedNodeId));
              setSelectedNodeId(null);
              setSelectedPort((current) => (current?.nodeId === selectedNodeId ? null : current));
            }
          }}
          onPointerDown={(event) => {
            if (event.target === event.currentTarget) setSelectedNodeId(null);
          }}
        >
          {isDropActive ? (
            <div className="pointer-events-none absolute inset-0 z-20 flex items-start justify-center pt-6">
              <div className="rounded-full border border-primary/30 bg-background/95 px-3 py-1.5 text-ui-xs font-medium text-primary shadow-sm">
                Drop image or video to create reference
              </div>
            </div>
          ) : null}
          <svg
            className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
            aria-hidden="true"
          >
            {nodes.map((node) => {
              if (!node.parentId) return null;
              const parent = value.nodes[node.parentId];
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
            const parentAsset = getParentAsset(value, node.id, assets);
            const isOutputSelected =
              selectedPort?.port === "output" && selectedPort.nodeId === node.id;
            const isInputSelected =
              selectedPort?.port === "input" && selectedPort.nodeId === node.id;
            const canInput = node.kind === "generation";

            return (
              <article
                key={node.id}
                data-node-id={node.id}
                className={cn(
                  "absolute rounded-2xl border bg-card/95 shadow-sm transition-shadow",
                  selectedNodeId === node.id
                    ? "border-primary ring-2 ring-primary/25"
                    : "border-border",
                )}
                style={{ left: node.x, top: node.y, width: NODE_WIDTH }}
                onPointerDown={() => setSelectedNodeId(node.id)}
              >
                <div
                  className="relative flex cursor-grab items-center gap-2.5 border-b border-border px-4 py-3 active:cursor-grabbing"
                  onPointerDown={(event) => beginDrag(event, node)}
                >
                  <button
                    type="button"
                    data-output-node-id={node.id}
                    aria-label={`${labels.output}: ${node.title}`}
                    aria-pressed={isOutputSelected}
                    className={cn(
                      "absolute right-0 top-1/2 z-10 h-5 w-5 -translate-y-1/2 translate-x-1/2 rounded-full border border-border bg-background text-ui-xs leading-none",
                      isOutputSelected && "bg-amber-400 text-black",
                    )}
                    onPointerDown={(event) => beginLink(event, node.id)}
                    onKeyDown={(event) => handlePortKeyDown(event, node.id, "output")}
                  >
                    •
                  </button>
                  <input
                    className="min-w-0 flex-1 bg-transparent text-ui-sm font-medium outline-none"
                    value={node.title}
                    aria-label={node.title}
                    onPointerDown={(event) => event.stopPropagation()}
                    onChange={(event) =>
                      onChange(updateNodeTitle(value, node.id, event.target.value))
                    }
                  />
                  <button
                    type="button"
                    className="rounded px-1 text-ui-xs opacity-60 hover:bg-muted hover:opacity-100"
                    aria-label={`${labels.delete} ${node.title}`}
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={() => onChange(removeNode(value, node.id))}
                  >
                    ×
                  </button>
                </div>

                <div className="space-y-4 p-4">
                  {canInput ? (
                    <div className="relative flex items-center gap-2 pl-4 text-ui-xs opacity-75">
                      <button
                        type="button"
                        data-input-node-id={node.id}
                        aria-label={`${labels.input}: ${node.title}`}
                        aria-pressed={isInputSelected}
                        className={cn(
                          "absolute left-0 top-1/2 z-10 h-5 w-5 -translate-y-1/2 -translate-x-1/2 rounded-full border border-border bg-background text-ui-xs leading-none",
                          isInputSelected && "bg-amber-400 text-black",
                        )}
                        onPointerDown={(event) => {
                          event.stopPropagation();
                          if (link) completeLinkToInput(node.id);
                        }}
                        onKeyDown={(event) => handlePortKeyDown(event, node.id, "input")}
                      >
                        •
                      </button>
                      <span className="truncate">
                        {node.parentId
                          ? (value.nodes[node.parentId]?.title ?? node.parentId)
                          : labels.noParent}
                      </span>
                      {node.parentId ? (
                        <button
                          type="button"
                          className="ml-auto rounded px-1 hover:bg-muted"
                          onPointerDown={(event) => event.stopPropagation()}
                          onClick={() => onChange(disconnectNode(value, node.id))}
                        >
                          ×
                        </button>
                      ) : null}
                    </div>
                  ) : null}

                  {asset ? (
                    <div className="space-y-2">
                      <img
                        src={asset.url}
                        alt={node.title}
                        className="max-h-48 w-full rounded-md border border-border object-contain"
                      />
                      <div className="flex gap-2">
                        <button
                          type="button"
                          className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-border px-3 py-2 text-ui-xs hover:bg-muted"
                          onPointerDown={(event) => event.stopPropagation()}
                          onClick={() => downloadAsset(asset, `${node.title}.png`)}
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
                            onPointerDown={(event) => event.stopPropagation()}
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
                          onPointerDown={(event) => event.stopPropagation()}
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
}
