import { describe, expect, it } from "vitest";

import { createEmptyWorkflowGraphState } from "~/components/workflow-graph/workflowGraphLogic";
import {
  STUDIO_GRAPH_STORAGE_KEY,
  STUDIO_TAB_ITEMS,
  assetToAttachment,
  isPersistableAssetUrl,
  loadWorkflowGraphState,
  mergeWorkflowAssets,
  readFileAsDataUrl,
  runStudioQCChecks,
  saveWorkflowGraphState,
  sanitizeWorkflowGraphState,
  workflowAssetsFromAttachments,
  workflowAssetsFromMediaAssets,
  type StudioTabId,
} from "./studioWorkflow";

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(key: string) {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.map.set(key, value);
  }
}

describe("studioWorkflow", () => {
  it("identifies persistable asset URLs", () => {
    expect(isPersistableAssetUrl("data:image/png;base64,abc")).toBe(true);
    expect(isPersistableAssetUrl("https://example.com/a.png")).toBe(true);
    expect(isPersistableAssetUrl("blob:abc")).toBe(false);
    expect(isPersistableAssetUrl(undefined)).toBe(false);
  });

  it("exposes stable studio tab order", () => {
    expect(STUDIO_TAB_ITEMS.map((tab) => tab.id)).toEqual([
      "workflow",
      "brief",
      "assets",
      "storyboard",
      "images",
      "video",
      "qc",
      "edit",
      "export",
      "queue",
    ]);
  });

  it("maps studio tabs to icons for preview", () => {
    expect(STUDIO_TAB_ITEMS.map((tab) => tab.icon)).toEqual([
      "workflow",
      "file",
      "folder",
      "storyboard",
      "image",
      "video",
      "check",
      "code",
      "download",
      "queue",
    ]);
  });

  it("sanitizes workflow graph state by dropping blob-only variants", () => {
    const state = {
      nodes: {
        a: {
          id: "a",
          kind: "reference" as const,
          title: "A",
          x: 0,
          y: 0,
          parentId: null,
          prompt: "",
          variants: [
            { id: "v1", assetId: "asset-blob" },
            { id: "v2", assetId: "asset-data" },
          ],
          selectedVariantId: "v1",
        },
      },
      nodeOrder: ["a"],
    };
    const assets = {
      "asset-blob": { url: "blob:1" },
      "asset-data": { url: "data:image/png;base64,aQ==" },
    };
    const sanitized = sanitizeWorkflowGraphState(state, assets);
    expect(sanitized.nodes.a?.variants).toHaveLength(1);
    expect(sanitized.nodes.a?.variants[0]?.assetId).toBe("asset-data");
    expect(sanitized.nodes.a?.selectedVariantId).toBe("v2");
  });

  it("saves and loads graph state through storage", () => {
    const storage = new MemoryStorage();
    const state = {
      ...createEmptyWorkflowGraphState(),
      nodes: {
        n1: {
          id: "n1",
          kind: "generation" as const,
          title: "N1",
          x: 1,
          y: 2,
          parentId: null,
          prompt: "p",
          variants: [{ id: "v1", assetId: "a1" }],
          selectedVariantId: "v1",
        },
      },
      nodeOrder: ["n1"],
    };
    saveWorkflowGraphState(storage, state, { a1: { url: "data:image/png;base64,aQ==" } });
    const loaded = loadWorkflowGraphState(storage, STUDIO_GRAPH_STORAGE_KEY);
    expect(loaded?.nodeOrder).toEqual(["n1"]);
    expect(loaded?.nodes.n1?.prompt).toBe("p");
  });

  it("maps media assets and attachments to workflow assets", () => {
    const media = workflowAssetsFromMediaAssets([
      {
        id: "m1",
        kind: "image",
        mimeType: "image/png",
        url: "data:image/png;base64,aQ==",
        name: "img",
      },
    ]);
    const attachments = workflowAssetsFromAttachments([
      {
        id: "att1",
        name: "a.png",
        mimeType: "image/png",
        dataBase64: "aQ==",
        previewUrl: "blob:1",
      },
    ]);
    const merged = mergeWorkflowAssets(media, attachments);
    expect(merged.m1?.url).toContain("data:");
    expect(merged.att1?.url).toBe("blob:1");
  });

  it("converts data url asset to attachment", async () => {
    const attachment = await assetToAttachment({
      url: "data:text/plain;base64,aGVsbG8=",
      name: "hello.txt",
      type: "text/plain",
    });
    expect(attachment?.dataBase64).toBe("aGVsbG8=");
    expect(attachment?.mimeType).toBe("text/plain");
  });

  it("maps every studio panel id to a switchable tab", () => {
    const expected: StudioTabId[] = [
      "workflow",
      "brief",
      "assets",
      "storyboard",
      "images",
      "video",
      "qc",
      "edit",
      "export",
      "queue",
    ];
    const ids = STUDIO_TAB_ITEMS.map((tab) => tab.id);
    expect(ids).toEqual(expected);
    expect(new Set(ids).size).toBe(expected.length);
    for (const tab of STUDIO_TAB_ITEMS) {
      expect(tab.label.trim().length).toBeGreaterThan(0);
    }
  });

  it("computes real QC checks", () => {
    expect(
      runStudioQCChecks({
        prompt: "  ",
        attachmentCount: 0,
        generatedAssetCount: 0,
        hasCompletedResult: false,
      }).every((check) => check.passed === false),
    ).toBe(true);
    expect(
      runStudioQCChecks({
        prompt: "scene",
        attachmentCount: 1,
        generatedAssetCount: 1,
        hasCompletedResult: true,
      }).every((check) => check.passed),
    ).toBe(true);
  });

  it("reads dropped file as data url for workflow import", async () => {
    const file = new File(["hello"], "hello.png", { type: "image/png" });
    const dataUrl = await readFileAsDataUrl(file);
    expect(dataUrl.startsWith("data:image/png")).toBe(true);
  });
});
