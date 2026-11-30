import { describe, expect, it } from "vitest";

import {
  resolveAddProviderAccountFields,
  filterAddProviderModels,
  toggleAddProviderModelSelection,
  type AddProviderAccountConfigField,
} from "./AddProviderAccountDialog";

const fields: ReadonlyArray<AddProviderAccountConfigField> = [
  { key: "agentDir", label: "Agent directory", placeholder: "~/.pi" },
  {
    key: "OPENAI_COMPATIBLE_BASE_URL",
    label: "API URL",
    placeholder: "https://api.example.test/v1",
    target: "environment",
  },
  {
    key: "OPENAI_COMPATIBLE_API_KEY",
    label: "API key",
    placeholder: "sk-…",
    target: "environment",
    sensitive: true,
  },
];

describe("resolveAddProviderAccountFields", () => {
  it("keeps a legacy Pi account valid when custom credentials are blank", () => {
    expect(resolveAddProviderAccountFields(fields, { agentDir: " ~/.pi-work " })).toEqual({
      config: { agentDir: "~/.pi-work" },
      environment: [],
      environmentIncomplete: false,
    });
  });

  it("requires both custom provider fields when either one is filled", () => {
    const result = resolveAddProviderAccountFields(fields, {
      OPENAI_COMPATIBLE_BASE_URL: "https://api.example.test/v1",
    });
    expect(result.environmentIncomplete).toBe(true);
    expect(result.environment).toEqual([
      {
        name: "OPENAI_COMPATIBLE_BASE_URL",
        value: "https://api.example.test/v1",
        sensitive: false,
      },
    ]);
  });

  it("can require both custom-provider environment fields", () => {
    expect(resolveAddProviderAccountFields(fields, {}, true).environmentIncomplete).toBe(true);
    expect(resolveAddProviderAccountFields(fields, {}, false).environmentIncomplete).toBe(false);
  });

  it("separates secret environment credentials from launch config", () => {
    const result = resolveAddProviderAccountFields(fields, {
      agentDir: "~/.pi-work",
      OPENAI_COMPATIBLE_BASE_URL: " https://api.example.test/v1 ",
      OPENAI_COMPATIBLE_API_KEY: " test-secret ",
    });
    expect(result).toEqual({
      config: { agentDir: "~/.pi-work" },
      environment: [
        {
          name: "OPENAI_COMPATIBLE_BASE_URL",
          value: "https://api.example.test/v1",
          sensitive: false,
        },
        { name: "OPENAI_COMPATIBLE_API_KEY", value: "test-secret", sensitive: true },
      ],
      environmentIncomplete: false,
    });
  });
});

describe("add-provider model selection", () => {
  const models = [
    { id: "text-model", name: "Text model", kind: "text" as const },
    { id: "image-model", name: "Image model", kind: "image" as const },
    { id: "video-model", name: "Video model", kind: "video" as const },
  ];

  it("searches by model name and preserves category metadata", () => {
    expect(filterAddProviderModels(models, "image")).toEqual([models[1]]);
    expect(filterAddProviderModels(models, "video-model")).toEqual([models[2]]);
  });

  it("toggles individual models without enabling the others", () => {
    const disabled = toggleAddProviderModelSelection(new Set(), "image-model");
    expect([...disabled]).toEqual(["image-model"]);
    expect(toggleAddProviderModelSelection(disabled, "image-model").size).toBe(0);
  });
});
