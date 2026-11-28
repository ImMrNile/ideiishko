import type { MediaGenerateInput, MediaGenerationResult } from "@iishko/contracts";
import { executionKey } from "~/lib/hosts/executionContext";
import { awaitIdbRequest, openIndexedDbDatabase, waitForIdbTransaction } from "~/lib/indexedDb";
import {
  appendNodeVariant,
  type WorkflowGraphState,
} from "~/components/workflow-graph/workflowGraphLogic";
import { assetsFromGeneration, type MediaWorkflowAsset } from "./mediaWorkflowLogic";

const DATABASE_NAME = "iishko-studio-generations";
const STORE_NAME = "generations";

export interface StudioGeneration {
  readonly id: string;
  readonly nodeId: string;
  readonly providerInstanceId: MediaGenerateInput["providerInstanceId"];
  readonly modelId: string;
  readonly modelLabel: string;
  readonly kind: MediaGenerateInput["kind"];
  readonly prompt: string;
  readonly createdAt: string;
  readonly status: MediaGenerationResult["status"] | "submitting" | "failed";
  readonly jobId?: string;
  readonly message?: string;
  readonly assets: readonly MediaWorkflowAsset[];
}

export function isActiveStudioGeneration(generation: StudioGeneration): boolean {
  return generation.status === "submitting" || generation.status === "processing";
}

export function applyStudioGenerationResult(
  generation: StudioGeneration,
  result: MediaGenerationResult,
): StudioGeneration {
  const { message: _previousMessage, ...previous } = generation;
  return {
    ...previous,
    status: result.status,
    jobId: generation.jobId ?? result.jobId,
    ...(result.message === undefined ? {} : { message: result.message }),
    assets: result.status === "completed" ? assetsFromGeneration(result, generation.id) : [],
  };
}

export function attachStudioGenerationAssets(
  graph: WorkflowGraphState,
  generation: StudioGeneration,
  select = true,
): WorkflowGraphState {
  if (generation.status !== "completed" || !graph.nodes[generation.nodeId]) return graph;
  return generation.assets.reduce((current, asset) => {
    const node = current.nodes[generation.nodeId];
    if (!node || node.variants.some((variant) => variant.assetId === asset.id)) return current;
    return appendNodeVariant(
      current,
      generation.nodeId,
      { id: asset.id, assetId: asset.id, createdAt: Date.parse(generation.createdAt) },
      select,
    );
  }, graph);
}

export function studioGenerationDatabaseName(): string {
  return executionKey(DATABASE_NAME);
}

function openHistory() {
  return openIndexedDbDatabase({
    name: studioGenerationDatabaseName(),
    version: 1,
    storeName: STORE_NAME,
    keyPath: "id",
    label: "Studio generation history",
  });
}

export async function loadStudioGenerations(): Promise<StudioGeneration[]> {
  const db = await openHistory();
  try {
    const generations: StudioGeneration[] = await awaitIdbRequest(
      db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).getAll(),
      "Could not load Studio generation history.",
    );
    for (const generation of generations) {
      // There is no provider job ID to resume if the submission was interrupted.
      if (generation.status === "submitting") Object.assign(generation, { status: "unknown" });
    }
    return generations.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));
  } finally {
    db.close();
  }
}

export async function saveStudioGeneration(generation: StudioGeneration): Promise<void> {
  const db = await openHistory();
  try {
    const transaction = db.transaction(STORE_NAME, "readwrite");
    transaction.objectStore(STORE_NAME).put(generation);
    await waitForIdbTransaction(transaction, "Studio generation history");
  } finally {
    db.close();
  }
}
