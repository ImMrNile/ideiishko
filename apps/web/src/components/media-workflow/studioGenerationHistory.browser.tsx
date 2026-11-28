import { afterAll, expect, it } from "vitest";
import type { MediaGenerationResult } from "@iishko/contracts";
import { initializeExecutionContext } from "~/lib/hosts/executionContext";
import { executionStorage } from "~/lib/hosts/executionStorage";
import {
  addChild,
  createEmptyWorkflowGraphState,
  getNodeAsset,
  removeNode,
} from "~/components/workflow-graph/workflowGraphLogic";
import { useStudioUiStore } from "./studioUiStore";
import { STUDIO_GRAPH_STORAGE_KEY, workflowAssetsFromMediaAssets } from "./studioWorkflow";
import {
  applyStudioGenerationResult,
  attachStudioGenerationAssets,
  loadStudioGenerations,
  saveStudioGeneration,
  studioGenerationDatabaseName,
  type StudioGeneration,
} from "./studioGenerationHistory";

const execution = {
  environmentId: `studio-test-${crypto.randomUUID()}` as Parameters<
    typeof initializeExecutionContext
  >[0]["execution"]["environmentId"],
  label: "Studio fixture",
  platform: { os: "linux" as const, arch: "x64" as const },
  serverVersion: "1",
  capabilities: { repositoryIdentity: true },
};
initializeExecutionContext({
  controller: execution,
  execution,
  remote: {
    environmentId: execution.environmentId,
    accountAuthority: "studio-test",
    userId: "user",
    organizationId: "organization",
    channel: "dev",
  },
});

afterAll(async () => {
  executionStorage.removeItem(STUDIO_GRAPH_STORAGE_KEY);
  useStudioUiStore.setState(useStudioUiStore.getInitialState(), true);
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(studioGenerationDatabaseName());
    request.addEventListener("success", () => resolve());
    request.addEventListener("error", () => reject(request.error));
  });
});

const image: StudioGeneration = {
  id: "image-run",
  nodeId: "image-node",
  providerInstanceId: "pi_media" as StudioGeneration["providerInstanceId"],
  modelId: "image-model",
  modelLabel: "Image model",
  kind: "image",
  prompt: "A still frame",
  createdAt: "2026-11-28T00:00:00.000Z",
  status: "submitting",
  assets: [],
};

function result(
  generation: StudioGeneration,
  status: MediaGenerationResult["status"],
): MediaGenerationResult {
  const { providerInstanceId, modelId, kind, createdAt } = generation;
  return {
    providerInstanceId,
    modelId,
    kind,
    createdAt,
    // Providers need not use globally unique job IDs.
    jobId: "42",
    status,
    assets:
      status === "completed"
        ? [
            {
              kind,
              mimeType: kind === "image" ? "image/png" : "video/mp4",
              url:
                kind === "image"
                  ? `data:image/png;base64,${"AAAA".repeat(1_400_000)}`
                  : "https://example.test/clip.mp4",
            },
          ]
        : [],
  };
}

it("restores job history and large inline assets, and attaches a refreshed video to its original node", async () => {
  const video: StudioGeneration = {
    ...image,
    id: "video-run",
    nodeId: "video-node",
    kind: "video",
    prompt: "Animate the scene",
    createdAt: "2026-11-28T00:01:00.000Z",
  };
  const interrupted = { ...image, id: "interrupted", createdAt: "2026-11-28T00:02:00.000Z" };
  await saveStudioGeneration(applyStudioGenerationResult(video, result(video, "processing")));
  const completedImage = applyStudioGenerationResult(image, result(image, "completed"));
  await saveStudioGeneration(completedImage);
  await saveStudioGeneration(interrupted);

  const restored = await loadStudioGenerations();
  expect(restored.map(({ id, status }) => [id, status])).toEqual([
    ["interrupted", "unknown"],
    ["video-run", "processing"],
    ["image-run", "completed"],
  ]);
  expect(restored[2]?.assets[0]?.url).toBe(completedImage.assets[0]?.url);
  const pending = restored[1]!;
  expect(pending).toMatchObject({ nodeId: "video-node", jobId: "42", prompt: "Animate the scene" });
  const completedVideo = applyStudioGenerationResult(pending, {
    ...result(pending, "completed"),
    jobId: "different-status-response-id",
  });
  await saveStudioGeneration(completedVideo);
  const history = await loadStudioGenerations();
  expect(history).toHaveLength(3);
  expect(history[1]?.jobId).toBe("42");

  const graph = addChild(
    addChild(createEmptyWorkflowGraphState(), null, { id: image.nodeId }),
    null,
    {
      id: video.nodeId,
    },
  );
  executionStorage.setItem(STUDIO_GRAPH_STORAGE_KEY, JSON.stringify(graph));
  await useStudioUiStore.getState().hydrateWorkflow();
  const { generations, workflowGraph: withOutputs } = useStudioUiStore.getState();
  const assets = workflowAssetsFromMediaAssets(
    generations.flatMap((generation) => generation.assets),
  );
  expect(Object.keys(assets)).toEqual(["video-run:0", "image-run:0"]);
  expect(getNodeAsset(withOutputs, video.nodeId, assets)).toMatchObject({ type: "video/mp4" });
  expect(getNodeAsset(withOutputs, image.nodeId, assets)).toMatchObject({ type: "image/png" });
  expect(attachStudioGenerationAssets(withOutputs, completedVideo)).toBe(withOutputs);
  const deleted = removeNode(withOutputs, video.nodeId);
  expect(attachStudioGenerationAssets(deleted, completedVideo)).toBe(deleted);
});
