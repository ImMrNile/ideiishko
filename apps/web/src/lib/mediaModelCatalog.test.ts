import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { mediaModelCatalogKey, mediaModelCatalogOptions } from "./mediaModelCatalog";

const { listModels } = vi.hoisted(() => ({ listModels: vi.fn() }));
vi.mock("~/nativeApi", () => ({ ensureNativeApi: () => ({ media: { listModels } }) }));

it("reuses the catalog on navigation and reloads after explicit invalidation", async () => {
  const client = new QueryClient();
  listModels.mockResolvedValue({ models: [], errors: [] });
  try {
    await client.fetchQuery(mediaModelCatalogOptions());
    const observer = new QueryObserver(client, mediaModelCatalogOptions());
    const unsubscribe = observer.subscribe(() => {});
    try {
      expect(observer.getCurrentResult().data).toEqual({ models: [], errors: [] });
      expect(listModels).toHaveBeenCalledTimes(1);
      await client.invalidateQueries({ queryKey: mediaModelCatalogKey });
      expect(listModels).toHaveBeenCalledTimes(2);
    } finally {
      unsubscribe();
    }
  } finally {
    client.clear();
    listModels.mockReset();
  }
});
