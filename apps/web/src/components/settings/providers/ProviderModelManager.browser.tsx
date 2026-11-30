import "../../../index.css";

import type { MediaListModelsResult, ProviderListModelsResult } from "@iishko/contracts";
import { page } from "vitest/browser";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";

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
    runtimeModelsByProviderInstance: catalog.coding,
    refreshModels: catalog.refreshModels,
  }),
}));

import { AppSettingsSchema, type AppSettings } from "~/appSettings";
import { modelHealthKey, useModelHealthStore } from "~/lib/modelHealth";
import { ProviderModelManager } from "./ProviderModelManager";

const defaults = AppSettingsSchema.makeUnsafe({});

function settingsWithInstances(providerInstances: AppSettings["providerInstances"]): AppSettings {
  return {
    ...defaults,
    disabledProviders: defaults.providerOrder.filter((provider) => provider !== "codex"),
    providerInstances,
  };
}

function renderManager(settings: AppSettings) {
  return render(
    <ProviderModelManager settings={settings} defaults={defaults} updateSettings={vi.fn()} />,
  );
}

beforeEach(() => {
  catalog.coding = {};
  catalog.media = undefined;
  catalog.refreshModels.mockReset();
  catalog.refreshModels.mockResolvedValue(undefined);
  catalog.refetchMedia.mockReset();
  catalog.refetchMedia.mockResolvedValue(undefined);
  catalog.checkModel.mockReset();
  useModelHealthStore.setState(useModelHealthStore.getInitialState(), true);
});

afterEach(() => {
  cleanup();
  useModelHealthStore.setState(useModelHealthStore.getInitialState(), true);
  useModelHealthStore.persist?.clearStorage();
});

it("checks only the selected account's enabled text models in one bounded batch", async () => {
  catalog.coding = {
    codex: Array.from({ length: 14 }, (_, index) => ({
      slug: `model-${index}`,
      name: `Model ${index}`,
      ...(index === 0 ? { resolvedModel: "resolved-model-0" } : {}),
    })),
    codex_other: [{ slug: "other-model", name: "Other account model" }],
  };
  catalog.media = {
    models: [
      {
        providerInstanceId: "codex",
        providerName: "Work",
        modelId: "image-model",
        name: "Image model",
        kind: "image",
        status: "listed",
        acceptsImages: false,
        acceptsVideo: false,
      },
    ],
    errors: [],
  };
  catalog.checkModel.mockResolvedValue({ status: "succeeded", elapsedMs: 125 });
  await renderManager(
    settingsWithInstances({
      codex: {
        driver: "codex",
        displayName: "Work",
        enabled: true,
        config: { disabledModels: ["model-13"] },
      },
      codex_other: { driver: "codex", displayName: "Other", enabled: true },
    }),
  );

  await page.getByRole("button", { name: "Work: Refresh status", exact: true }).click();
  await expect
    .element(page.getByRole("button", { name: "Work: Refresh status", exact: true }))
    .toBeEnabled();

  expect(catalog.checkModel).toHaveBeenCalledTimes(12);
  const inputs = catalog.checkModel.mock.calls.map(([input]) => input);
  expect(inputs.every((input) => input.instanceId === "codex" && input.kind === "text")).toBe(true);
  expect(inputs.some((input) => input.modelId === "resolved-model-0")).toBe(true);
  expect(inputs.some((input) => input.modelId === "model-13")).toBe(false);
  expect(inputs.some((input) => input.modelId === "other-model")).toBe(false);
  expect(inputs.some((input) => input.modelId === "image-model")).toBe(false);
});

it("filters each account independently and exposes health status with measured latency", async () => {
  catalog.coding = {
    codex: [
      { slug: "alpha-slug", name: "Alpha model" },
      { slug: "beta-id", name: "Beta model" },
    ],
    codex_personal: [{ slug: "personal-id", name: "Personal model" }],
  };
  catalog.media = {
    models: [
      {
        providerInstanceId: "codex",
        providerName: "Work",
        modelId: "alpha-image",
        name: "Alpha image",
        kind: "image",
        status: "listed",
        acceptsImages: false,
        acceptsVideo: false,
      },
    ],
    errors: [],
  };
  useModelHealthStore.setState({
    results: {
      [modelHealthKey("codex", "text", "alpha-slug")]: {
        status: "rateLimited",
        elapsedMs: 275,
        checkedAt: 1,
      },
    },
  });
  await renderManager(
    settingsWithInstances({
      codex: { driver: "codex", displayName: "Work", enabled: true },
      codex_personal: { driver: "codex", displayName: "Personal", enabled: true },
    }),
  );

  await expect.element(page.getByText("Rate limited · 275 ms", { exact: true })).toBeVisible();
  const workSearch = page.getByRole("searchbox", { name: "Work: Search models", exact: true });
  await workSearch.fill("BETA");
  await expect
    .element(page.getByRole("checkbox", { name: "Work: Beta model", exact: true }))
    .toBeVisible();
  expect(page.getByRole("checkbox", { name: "Work: Alpha model" }).elements()).toHaveLength(0);
  expect(page.getByRole("checkbox", { name: "Work: Alpha image" }).elements()).toHaveLength(0);

  await workSearch.fill("alpha-slug");
  await expect
    .element(page.getByRole("checkbox", { name: "Work: Alpha model", exact: true }))
    .toBeVisible();
  expect(page.getByRole("checkbox", { name: "Work: Beta model" }).elements()).toHaveLength(0);

  await page.getByText("Personal", { exact: true }).click();
  const personalSearch = page.getByRole("searchbox", {
    name: "Personal: Search models",
    exact: true,
  });
  await expect.element(personalSearch).toHaveValue("");
  await personalSearch.fill("no-match");
  await expect.element(page.getByText("No results", { exact: true })).toBeVisible();
  expect(page.getByRole("checkbox", { name: "Personal: Personal model" }).elements()).toHaveLength(
    0,
  );

  await page.getByText("Work", { exact: true }).click();
  await expect.element(workSearch).toHaveValue("alpha-slug");
});

it("keeps more than four accounts in a keyboard-focusable scroll region", async () => {
  const providerInstances = Object.fromEntries(
    Array.from({ length: 6 }, (_, index) => [
      `codex_account_${index + 1}`,
      { driver: "codex", displayName: `Account ${index + 1}`, enabled: true },
    ]),
  ) as AppSettings["providerInstances"];
  catalog.coding = Object.fromEntries(
    Array.from({ length: 6 }, (_, index) => [
      `codex_account_${index + 1}`,
      [{ slug: `model-${index + 1}`, name: `Model ${index + 1}` }],
    ]),
  );
  await renderManager(settingsWithInstances(providerInstances));

  const region = page.getByRole("region", { name: "Discovered models", exact: true });
  await expect.element(region).toHaveAttribute("tabindex", "0");
  const element = region.element() as HTMLElement;
  expect(element.querySelectorAll("section")).toHaveLength(6);
  await expect.poll(() => element.scrollHeight).toBeGreaterThan(element.clientHeight);
  element.focus();
  element.scrollTop = element.scrollHeight;
  await expect.poll(() => element.scrollTop).toBeGreaterThan(0);
  await page.getByText("Account 6", { exact: true }).click();
  await expect
    .element(page.getByRole("searchbox", { name: "Account 6: Search models", exact: true }))
    .toBeVisible();
});
