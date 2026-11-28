import "../../index.css";

import { useState } from "react";
import { page, userEvent } from "vitest/browser";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import type { MediaListModelsResult, ProviderListModelsResult } from "@iishko/contracts";

const catalog = vi.hoisted(() => ({
  coding: {} as Record<string, ProviderListModelsResult["models"]>,
  media: undefined as MediaListModelsResult | undefined,
  refreshModels: vi.fn(async (_provider: string, _instance: string, _refresh: string) => {}),
  refetchMedia: vi.fn(async () => {}),
  checkModel: vi.fn(),
}));

vi.mock("~/nativeApi", () => ({
  ensureNativeApi: () => ({ provider: { checkModel: catalog.checkModel } }),
}));

vi.mock("@tanstack/react-query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-query")>()),
  useQuery: ({ queryKey }: { queryKey: readonly unknown[] }) =>
    queryKey[0] === "provider-media-model-catalog"
      ? { data: catalog.media, refetch: catalog.refetchMedia }
      : { data: { cwd: "/tmp" } },
}));
vi.mock("~/hooks/useProviderModelCatalog", () => ({
  useProviderModelCatalog: () => ({
    modelOptionsByProviderInstance: {},
    runtimeModelsByProviderInstance: catalog.coding,
    refreshModels: catalog.refreshModels,
  }),
}));

import { AppSettingsSchema, type AppSettings } from "~/appSettings";
import { ModelsSettingsPanel } from "./ModelsSettingsPanel";
import { useModelHealthStore } from "~/lib/modelHealth";

const defaults = AppSettingsSchema.makeUnsafe({});

function Harness({ initialSettings = defaults }: { initialSettings?: AppSettings }) {
  const [settings, setSettings] = useState(initialSettings);
  return (
    <div className="p-4">
      <ModelsSettingsPanel
        settings={settings}
        defaults={defaults}
        updateSettings={(patch: Partial<AppSettings>) =>
          setSettings((current) => ({ ...current, ...patch }))
        }
        resetEpoch={0}
        active
      />
    </div>
  );
}

afterEach(cleanup);
beforeEach(() => {
  catalog.coding = {};
  catalog.media = undefined;
  catalog.refreshModels.mockReset();
  catalog.refetchMedia.mockReset();
  catalog.checkModel.mockReset();
  useModelHealthStore.setState({ results: {} });
});

it("shows discovered coding and media models in Models and badges only declared image input", async () => {
  catalog.coding = {
    codex: [
      { slug: "opaque-id", name: "Image-capable model", supportsImageInput: true },
      { slug: "gpt-vision", name: "Unknown capabilities" },
      { slug: "gemini-text", name: "Text-only model", supportsImageInput: false },
    ],
  };
  catalog.media = {
    models: [
      {
        providerInstanceId: "codex",
        providerName: "Codex",
        modelId: "audio-model",
        name: "Audio model",
        kind: "audio",
        status: "listed",
        acceptsImages: false,
        acceptsVideo: false,
        tokensPerSecond: 42,
      },
    ],
    errors: [],
  };
  await render(
    <Harness
      initialSettings={{
        ...defaults,
        providerInstances: {
          codex: { driver: "codex", enabled: true, config: { disabledModels: ["retired-model"] } },
        },
      }}
    />,
  );
  await expect.element(page.getByRole("heading", { name: "Discovered models" })).toBeVisible();
  await expect.element(page.getByText("Audio model", { exact: true })).toBeVisible();
  await expect
    .element(page.getByText("Image-capable model · Vision", { exact: true }))
    .toBeVisible();
  await expect.element(page.getByText("Unknown capabilities", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Text-only model", { exact: true })).toBeVisible();
  expect(page.getByRole("checkbox", { name: /^Codex:/ }).elements()).toHaveLength(0);
  expect(document.body.textContent).not.toContain("42 TPS");
});

it("displays measured response time only after checking a model", async () => {
  catalog.coding = { codex: [{ slug: "model-id", name: "Measured model" }] };
  catalog.checkModel.mockResolvedValue({ status: "succeeded", elapsedMs: 432 });
  await render(<Harness />);
  await expect.element(page.getByText("Not verified", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Check model", exact: true }).click();
  await expect.element(page.getByText("432 ms", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Responds", { exact: true })).toBeVisible();
  expect(catalog.checkModel).toHaveBeenCalledWith({
    instanceId: "codex",
    kind: "text",
    modelId: "model-id",
  });
});

it("keeps catalog refresh available for empty enabled accounts and shows models when they arrive", async () => {
  const settings: AppSettings = {
    ...defaults,
    disabledProviders: defaults.providerOrder.filter((provider) => provider !== "pi"),
    providerInstances: { pi: { driver: "pi", enabled: true, displayName: "Test Pi" } },
  };
  const props = { settings, defaults, updateSettings: vi.fn(), resetEpoch: 0, active: true };
  catalog.refreshModels.mockRejectedValueOnce(new Error("Coding catalog unavailable."));
  await render(<ModelsSettingsPanel {...props} />);
  const refresh = page.getByRole("button", { name: "Refresh model catalogs" });
  expect(page.getByRole("button", { name: /0\/0/ }).elements()).toHaveLength(0);
  await expect.element(page.getByRole("status")).toHaveTextContent("No models discovered yet");
  await refresh.click();
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("Could not load the model catalog");
  expect(catalog.refreshModels).toHaveBeenCalledExactlyOnceWith("pi", "pi", "now");
  expect(catalog.refetchMedia).toHaveBeenCalledTimes(1);
  catalog.refreshModels.mockImplementationOnce(async () => {
    catalog.coding = { pi: [{ slug: "upstream/model", name: "Discovered on retry" }] };
  });
  await refresh.click();
  await expect.element(page.getByText("Discovered on retry", { exact: true })).toBeVisible();
  expect(page.getByRole("alert").elements()).toHaveLength(0);
});

it("switches descriptions, saves custom text, preserves it across styles, and resets the row", async () => {
  await page.viewport(1280, 800);
  await render(<Harness />);
  const picker = page.getByRole("combobox", { name: "Source control writing style" });
  expect(document.body.textContent).toContain(
    "In each project, matches recent change descriptions and change request titles.",
  );
  await picker.click();
  await page.getByRole("option", { name: "Conventional Commits", exact: true }).click();
  expect(document.body.textContent).toContain(
    "Use Conventional Commit prefixes and keep change request text concise.",
  );
  await picker.click();
  await page.getByRole("option", { name: "Custom instructions", exact: true }).click();
  const field = page.getByRole("textbox", { name: "Custom source control writing instructions" });
  await field.fill("Use concise titles.\nUse short bullets.");
  await picker.click();
  await page.getByRole("option", { name: "Repository conventions", exact: true }).click();
  expect(document.querySelector("textarea")?.closest("[inert]")).not.toBeNull();
  await picker.click();
  await page.getByRole("option", { name: "Custom instructions", exact: true }).click();
  expect((field.element() as HTMLTextAreaElement).value).toBe(
    "Use concise titles.\nUse short bullets.",
  );
  await page.getByRole("button", { name: "Reset source control writing style to default" }).click();
  expect(picker.element().textContent).toContain("Repository conventions");
  await picker.click();
  await page.getByRole("option", { name: "Custom instructions", exact: true }).click();
  expect((field.element() as HTMLTextAreaElement).value).toBe("");
});

it("supports keyboard selection and keeps the custom editor within a narrow viewport", async () => {
  await page.viewport(360, 800);
  await render(<Harness />);
  const picker = page.getByRole("combobox", { name: "Source control writing style" });
  (picker.element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  const selectedOption = page.getByRole("option", { name: "Repository conventions", exact: true });
  await expect.element(selectedOption).toHaveFocus();
  await userEvent.keyboard("{End}");
  const customOption = page.getByRole("option", { name: "Custom instructions", exact: true });
  await expect.element(customOption).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  const field = page.getByRole("textbox", { name: "Custom source control writing instructions" });
  await expect.element(field).toBeVisible();
  await field.fill("Keep titles concise.");
  await userEvent.tab();
  const row = picker.element().closest('[data-slot="settings-row"]')!;
  expect(row.getBoundingClientRect().right).toBeLessThanOrEqual(360);
  expect(field.element().getBoundingClientRect().right).toBeLessThanOrEqual(360);
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(360);
});

it("hides disabled providers and their saved models without losing configuration", async () => {
  const settings: AppSettings = {
    ...defaults,
    customCodexModels: ["private-codex-model"],
    customClaudeModels: ["private-claude-model"],
    disabledProviders: ["codex"],
  };
  const props = { defaults, settings, updateSettings: vi.fn(), resetEpoch: 0, active: true };
  const screen = await render(<ModelsSettingsPanel {...props} />);
  expect(document.body.textContent).not.toContain("private-codex-model");
  expect(document.body.textContent).toContain("private-claude-model");
  const picker = page.getByRole("combobox", { name: "Custom model provider", exact: true });
  expect(picker.element().textContent).not.toContain("Codex");
  await picker.click();
  expect(page.getByRole("option", { name: "Codex", exact: true }).elements()).toHaveLength(0);
  await userEvent.keyboard("{Escape}");
  await screen.rerender(
    <ModelsSettingsPanel {...props} settings={{ ...settings, disabledProviders: [] }} />,
  );
  expect(document.body.textContent).toContain("private-codex-model");
  expect(picker.element().textContent).toContain("Codex");
});

it("removes the custom model editor when all its providers are disabled", async () => {
  await render(
    <ModelsSettingsPanel
      defaults={defaults}
      settings={{ ...defaults, disabledProviders: [...defaults.providerOrder] }}
      updateSettings={vi.fn()}
      resetEpoch={0}
      active
    />,
  );
  expect(
    page.getByRole("combobox", { name: "Custom model provider", exact: true }).elements(),
  ).toHaveLength(0);
  expect(page.getByRole("button", { name: "Add", exact: true }).elements()).toHaveLength(0);
});
