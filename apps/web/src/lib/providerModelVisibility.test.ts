import { ProviderInstanceId } from "@iishko/contracts";
import { describe, expect, it } from "vitest";

import { AppSettingsSchema } from "~/appSettings";
import {
  disabledModelIdsForInstance,
  patchInstanceDisabledModels,
} from "./providerModelVisibility";

const instanceId = ProviderInstanceId.makeUnsafe("pi_work");

describe("providerModelVisibility", () => {
  it("stores and restores disabled model ids per provider instance", () => {
    const settings = AppSettingsSchema.makeUnsafe({
      providerInstances: {
        [instanceId]: { driver: "pi", enabled: true, config: { disabledModels: ["model-b"] } },
      },
    });

    expect(disabledModelIdsForInstance(settings, instanceId)).toEqual(new Set(["model-b"]));
  });

  it("updates only the selected instance and preserves other config", () => {
    const settings = AppSettingsSchema.makeUnsafe({
      providerInstances: {
        [instanceId]: { driver: "pi", enabled: true, config: { custom: true } },
        pi_other: { driver: "pi", enabled: true },
      },
    });

    const patch = patchInstanceDisabledModels(
      settings,
      instanceId,
      new Set(["model-a", "model-b"]),
    );
    expect(patch.providerInstances?.[instanceId]).toMatchObject({
      driver: "pi",
      enabled: true,
      config: { custom: true, disabledModels: ["model-a", "model-b"] },
    });
    expect(patch.providerInstances?.pi_other).toEqual(settings.providerInstances.pi_other);
  });

  it("treats malformed config as no disabled models", () => {
    const settings = AppSettingsSchema.makeUnsafe({
      providerInstances: { [instanceId]: { driver: "pi", enabled: true, config: null } },
    });
    expect(disabledModelIdsForInstance(settings, instanceId).size).toBe(0);
  });
});
