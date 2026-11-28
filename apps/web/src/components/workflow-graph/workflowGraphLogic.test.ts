import { describe, expect, it } from "vitest";

import {
  addChild,
  addReference,
  appendNodeVariant,
  connectNodes,
  createEmptyWorkflowGraphState,
  getAssetPreviewKind,
  getNodeSize,
  getParentAsset,
  mapDroppedFilesToAssets,
  removeNode,
  resizeNode,
  setNodePreviewPreset,
  setVariant,
  wouldCreateCycle,
} from "./workflowGraphLogic";

describe("workflowGraphLogic", () => {
  it("falls back for old or invalid dimensions, bounds resize, and positions children beyond resized nodes", () => {
    const original = addReference(createEmptyWorkflowGraphState(), { id: "ref", x: 40 });
    expect(getNodeSize(original.nodes.ref!)).toEqual({ width: 296, height: undefined });
    const resized = resizeNode(original, "ref", 500, 12);
    expect(getNodeSize(resized.nodes.ref!)).toEqual({ width: 500, height: 224 });
    expect(getNodeSize({ ...resized.nodes.ref!, width: Infinity })).toEqual({
      width: 296,
      height: 224,
    });
    expect(resizeNode(resized, "ref", NaN, Infinity)).toBe(resized);
    expect(addChild(resized, "ref", { id: "child" }).nodes.child?.x).toBe(584);
    expect(original.nodes.ref?.width).toBeUndefined();
  });

  it("restricts previews to supported media and stores a color preference without changing the parent asset", () => {
    const original = addReference(createEmptyWorkflowGraphState(), {
      id: "ref",
      variants: [{ id: "v1", assetId: "image" }],
    });
    const withChild = addChild(original, "ref", { id: "child" });
    const image = { url: "/photo.png?v=1" };
    expect(getAssetPreviewKind(image)).toBe("image");
    expect(getAssetPreviewKind({ url: "blob:clip", type: "video/mp4" })).toBe("video");
    expect(getAssetPreviewKind({ url: "/photo.png", type: "text/plain" })).toBeNull();
    expect(setNodePreviewPreset(withChild, "ref", "unknown")).toBe(withChild);
    const filtered = setNodePreviewPreset(withChild, "ref", "mono");
    expect(filtered.nodes.ref?.previewPreset).toBe("mono");
    expect(getParentAsset(filtered, "child", { image })).toBe(image);
  });
  it("rejects cycles", () => {
    let state = createEmptyWorkflowGraphState();
    state = addReference(state, { id: "r1", title: "Ref" });
    state = addChild(state, "r1", { id: "a", title: "A" });
    state = addChild(state, "a", { id: "b", title: "B" });
    state = addChild(state, "b", { id: "c", title: "C" });

    expect(wouldCreateCycle(state, "c", "a")).toBe(true);
    expect(connectNodes(state, "c", "a")).toBe(state);

    const connected = connectNodes(state, "a", "c");
    expect(connected.nodes.c?.parentId).toBe("a");
  });

  it("keeps two branches isolated", () => {
    let state = createEmptyWorkflowGraphState();
    state = addReference(state, { id: "root", title: "Root" });
    state = addChild(state, "root", { id: "a", title: "Branch A" });
    state = addChild(state, "root", { id: "b", title: "Branch B" });
    state = addChild(state, "a", { id: "a1", title: "A1" });
    state = addChild(state, "b", { id: "b1", title: "B1" });

    state = appendNodeVariant(state, "a", { id: "va1", assetId: "asset-a1" });
    state = appendNodeVariant(state, "b", { id: "vb1", assetId: "asset-b1" });

    expect(state.nodes.a1?.parentId).toBe("a");
    expect(state.nodes.b1?.parentId).toBe("b");
    expect(state.nodes.a?.variants).toHaveLength(1);
    expect(state.nodes.b?.variants).toHaveLength(1);

    const removed = removeNode(state, "a");
    expect(removed.nodes.a).toBeUndefined();
    expect(removed.nodes.a1?.parentId).toBeNull();
    expect(removed.nodes.b?.variants[0]?.assetId).toBe("asset-b1");
    expect(removed.nodes.b1?.parentId).toBe("b");
  });

  it("uses selected parent variant for child input", () => {
    let state = createEmptyWorkflowGraphState();
    state = addReference(state, { id: "ref", title: "Ref" });
    state = addChild(state, "ref", { id: "child", title: "Child" });
    state = appendNodeVariant(state, "ref", { id: "v1", assetId: "asset-1" });
    state = appendNodeVariant(state, "ref", { id: "v2", assetId: "asset-2" }, true);

    const assets = {
      "asset-1": { url: "blob:1", name: "one.png" },
      "asset-2": { url: "blob:2", name: "two.png" },
    };

    expect(getParentAsset(state, "child", assets)?.url).toBe("blob:2");
    state = setVariant(state, "ref", "v1");
    expect(getParentAsset(state, "child", assets)?.url).toBe("blob:1");
  });

  it("maps dropped files to image/video workflow assets only", () => {
    const files = [
      new File(["a"], "photo.png", { type: "image/png" }),
      new File(["b"], "clip.mp4", { type: "video/mp4" }),
      new File(["c"], "notes.txt", { type: "text/plain" }),
    ];

    const mapped = mapDroppedFilesToAssets(files);
    expect(mapped).toHaveLength(2);
    expect(mapped[0]).toMatchObject({ kind: "image", name: "photo.png", type: "image/png" });
    expect(mapped[1]).toMatchObject({ kind: "video", name: "clip.mp4", type: "video/mp4" });
  });
});
