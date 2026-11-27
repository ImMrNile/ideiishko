import { describe, expect, it } from "vitest";

import { AppSettingsSchema } from "~/appSettings";

import type { AddProviderAccountInput } from "./AddProviderAccountDialog";
import {
  createProviderAccountInstance,
  hasCustomOpenAiCredentials,
  providerAccountIdentityFields,
} from "./providerAccountCreation";

const input: AddProviderAccountInput = {
  provider: "pi",
  instanceId: "pi_numes",
  displayName: "Numes",
  accentColor: undefined,
  config: {},
  environment: [
    { name: "OPENAI_COMPATIBLE_BASE_URL", value: "https://api.numes.ai/api/v1", sensitive: false },
    { name: "OPENAI_COMPATIBLE_API_KEY", value: "test-secret", sensitive: true },
  ],
};

describe("providerAccountCreation", () => {
  it("builds an isolated custom provider with secure environment metadata", () => {
    const settings = AppSettingsSchema.makeUnsafe({});
    const instance = createProviderAccountInstance(input, settings);

    expect(hasCustomOpenAiCredentials(input)).toBe(true);
    expect(instance).toMatchObject({
      driver: "pi",
      displayName: "Numes",
      enabled: true,
      environment: [
        { name: "OPENAI_COMPATIBLE_BASE_URL", value: "https://api.numes.ai/api/v1" },
        { name: "OPENAI_COMPATIBLE_API_KEY", value: "test-secret", sensitive: true },
        { name: "OPENAI_COMPATIBLE_PROVIDER_NAME", value: "Numes", sensitive: false },
      ],
    });
  });

  it("keeps regular Pi accounts free of custom endpoint metadata", () => {
    const regular = { ...input, environment: [] };
    const instance = createProviderAccountInstance(regular, AppSettingsSchema.makeUnsafe({}));

    expect(hasCustomOpenAiCredentials(regular)).toBe(false);
    expect(instance.environment).toBeUndefined();
  });

  it("exposes API URL and sensitive key fields for Pi", () => {
    expect(providerAccountIdentityFields("pi")).toMatchObject([
      { key: "OPENAI_COMPATIBLE_BASE_URL", target: "environment" },
      { key: "OPENAI_COMPATIBLE_API_KEY", target: "environment", sensitive: true },
    ]);
  });
});
