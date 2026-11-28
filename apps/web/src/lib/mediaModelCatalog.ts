import { queryOptions } from "@tanstack/react-query";
import { ensureNativeApi } from "~/nativeApi";

export const mediaModelCatalogKey = ["provider-media-model-catalog"] as const;

export function mediaModelCatalogOptions() {
  return queryOptions({
    queryKey: mediaModelCatalogKey,
    queryFn: () => ensureNativeApi().media.listModels({}),
    staleTime: Infinity,
    gcTime: Infinity,
    retryOnMount: false,
  });
}
