/**
 * Real Playwright + Electron workflow for the Studio generative-media surface.
 *
 * This spec drives the actual desktop app (same launch path as studioChrome.e2e.ts)
 * but never touches a paid provider. A tiny OpenAI-compatible mock server is started
 * in-process on loopback and its catalog/image responses are wired into the renderer
 * by intercepting the `nativeApi` module route and replacing only `api.media.*`.
 *
 * Why not configure a real provider instance? The server's outbound HTTP policy pins
 * OpenAI-compatible media calls to HTTPS and refuses loopback, so a local `http://`
 * provider can never be reached from the real RPC path. Replacing the media RPC in the
 * renderer keeps the rest of the desktop API (projects, settings, orchestration) real,
 * stays offline, and needs no production settings or secret store writes.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { dismissOnboarding, resolveStudioPage } from "./studioTestUtils";

import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Locator,
  type Page,
} from "playwright/test";

const WEB_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DESKTOP_DIR = resolve(WEB_DIR, "../desktop");
const requireFromDesktop = createRequire(resolve(DESKTOP_DIR, "package.json"));

const DEV_ROOT = DESKTOP_DIR;
const MAIN_ENTRY = "dist-electron/main.js";
const DEFAULT_RENDERER_URL = process.env.IISHKO_E2E_RENDERER_URL ?? "http://localhost:5734/";
const SCREENSHOT_DIR = "/tmp/kilo";
const MOCK_ARTIFACT_DIR = "/tmp/kilo";

const WORKFLOW_TRIGGER = /^(Workflow|Воркфлоу)$/;
const OPEN_WORKFLOW_ITEM = /^(Open|Открыть)$/;
const GENERATE_BUTTON = /^(Generate|Создать)$/;

const MOCK_PROVIDER_INSTANCE_ID = "pi_e2e_mock";
const MOCK_PROVIDER_NAME = "Mock OpenAI";
const MOCK_IMAGE_MODEL_ID = "mock-image-model";
const DUMMY_ACCESS_TOKEN = "dummy-test-token";

/** Tabs are declared as literal labels in studioWorkflow.ts, so they are locale-stable. */
const STUDIO_TABS = [
  { id: "workflow", label: "Воркфлоу" },
  { id: "brief", label: "Бриф" },
  { id: "assets", label: "Ассеты" },
  { id: "storyboard", label: "Раскадровка" },
  { id: "images", label: "Картинки" },
  { id: "video", label: "Видео" },
  { id: "qc", label: "QC" },
  { id: "edit", label: "Монтаж" },
  { id: "export", label: "Экспорт" },
  { id: "queue", label: "Очередь генераций" },
] as const;

const SCREENSHOT_SIZES = [
  { width: 320, height: 800 },
  { width: 720, height: 900 },
  { width: 1024, height: 900 },
  { width: 1440, height: 1000 },
] as const;

interface MockGenerateInput {
  providerInstanceId?: string;
  modelId?: string;
  kind?: "image" | "video" | "audio";
  prompt?: string;
}

interface MockGenerationResult {
  providerInstanceId: string;
  modelId: string;
  kind: "image" | "video" | "audio";
  jobId: string;
  status: "completed";
  assets: Array<{ kind: "image" | "video" | "audio"; mimeType: string; url: string }>;
  createdAt: string;
}

/**
 * Injected at the end of the Vite-transformed `nativeApi` module. It runs during module
 * evaluation, so the island's mount effect already sees the patched media namespace.
 */
const MEDIA_MOCK_MODULE_PATCH = [
  "",
  "// studioWorkflowMock.e2e.ts: swap only the media RPC for the offline mock.",
  ";(() => {",
  "  try {",
  '    if (typeof window.__iishkoE2EMediaListModels !== "function") {',
  '      console.error("[studioWorkflowMock] media mock bindings are missing");',
  "      return;",
  "    }",
  "    const api = readNativeApi();",
  "    if (!api || !api.media) {",
  '      console.error("[studioWorkflowMock] media namespace unavailable");',
  "      return;",
  "    }",
  "    api.media.listModels = () => window.__iishkoE2EMediaListModels();",
  "    api.media.generate = (input) => window.__iishkoE2EMediaGenerate(input);",
  "    api.media.getGeneration = (input) => window.__iishkoE2EMediaGenerate(input);",
  "  } catch (error) {",
  '    console.error("[studioWorkflowMock] failed to install media mock", error);',
  "  }",
  "})();",
  "",
].join("\n");

function crc32(input: Buffer): number {
  let crc = 0xffffffff;
  for (let index = 0; index < input.length; index += 1) {
    crc ^= input[index]!;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBytes = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0);
  return Buffer.concat([length, typeBytes, data, crc]);
}

/** Deterministic RGB PNG so the Frames tab renders a real image without any dependency. */
function createMockPng(width: number, height: number): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // color type: truecolor RGB
  const rowBytes = width * 3;
  const raw = Buffer.alloc((rowBytes + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (rowBytes + 1);
    raw[rowStart] = 0; // filter: none
    for (let x = 0; x < width; x += 1) {
      const pixel = rowStart + 1 + x * 3;
      raw[pixel] = Math.floor(40 + (x / width) * 180);
      raw[pixel + 1] = Math.floor(90 + (y / height) * 130);
      raw[pixel + 2] = Math.floor(160 + ((x + y) / (width + height)) * 80);
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

interface MockProviderServer {
  readonly port: number;
  readonly imageBase64: string;
  readonly close: () => Promise<void>;
}

function writeJsonBody(response: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(payload),
  });
  response.end(payload);
}

/**
 * Minimal OpenAI-compatible surface: `GET /v1/models` and `POST /v1/images/generations`.
 * Only the fields the media discovery/generation code reads are produced.
 */
async function startMockProviderServer(): Promise<MockProviderServer> {
  mkdirSync(MOCK_ARTIFACT_DIR, { recursive: true });
  const png = createMockPng(512, 320);
  const pngPath = join(MOCK_ARTIFACT_DIR, "studio-workflow-mock.png");
  writeFileSync(pngPath, png);
  const imageBase64 = png.toString("base64");

  const server: Server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const authorization = request.headers.authorization ?? "";
    if (authorization !== `Bearer ${DUMMY_ACCESS_TOKEN}`) {
      writeJsonBody(response, 401, { error: { message: "missing mock access token" } });
      return;
    }
    if (request.method === "GET" && url.pathname.endsWith("/models")) {
      writeJsonBody(response, 200, {
        object: "list",
        data: [
          {
            id: MOCK_IMAGE_MODEL_ID,
            name: "Mock Image",
            status: "active",
            architecture: { input_modalities: ["text", "image"] },
          },
          {
            id: "zvid-mock",
            name: "Mock Video",
            status: "active",
            supported_resolutions: ["720p", "1080p"],
            supported_durations: [5, 10],
            supported_formats: ["mp4", "webm"],
            default_resolution: "720p",
            default_duration_seconds: 5,
            default_format: "mp4",
          },
        ],
      });
      return;
    }
    if (request.method === "POST" && url.pathname.endsWith("/images/generations")) {
      // Drain the request body so the socket can be reused, then answer with a mock image.
      request.resume();
      writeJsonBody(response, 200, {
        created: Math.floor(Date.now() / 1000),
        data: [{ b64_json: imageBase64, mime_type: "image/png" }],
      });
      return;
    }
    writeJsonBody(response, 404, { error: { message: "unknown mock route" } });
  });

  await new Promise<void>((done, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      done();
    });
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("mock provider server did not bind a TCP port");
  }

  const catalogPath = join(MOCK_ARTIFACT_DIR, "studio-workflow-mock-provider.json");
  writeFileSync(
    catalogPath,
    JSON.stringify(
      { baseUrl: `http://127.0.0.1:${address.port}/v1`, model: MOCK_IMAGE_MODEL_ID },
      null,
      2,
    ),
  );

  return {
    port: address.port,
    imageBase64,
    close: () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}

async function listModelsFromMock(port: number) {
  const response = await fetch(`http://127.0.0.1:${port}/v1/models`, {
    headers: { authorization: `Bearer ${DUMMY_ACCESS_TOKEN}` },
  });
  const payload = (await response.json()) as {
    data?: Array<{
      id?: string;
      name?: string;
      supported_resolutions?: string[];
      supported_durations?: number[];
      supported_formats?: Array<"mp4" | "webm">;
      default_resolution?: string;
      default_duration_seconds?: number;
      default_format?: "mp4" | "webm";
    }>;
  };
  const models = (payload.data ?? [])
    .filter(
      (entry): entry is NonNullable<typeof payload.data>[number] & { id: string } =>
        typeof entry.id === "string",
    )
    .map((entry) => ({
      providerInstanceId: MOCK_PROVIDER_INSTANCE_ID,
      providerName: MOCK_PROVIDER_NAME,
      modelId: entry.id,
      name: entry.name ?? entry.id,
      kind: entry.id.startsWith("zvid") ? ("video" as const) : ("image" as const),
      acceptsImages: true,
      acceptsVideo: false,
      status: "available" as const,
      supportedResolutions: entry.supported_resolutions,
      supportedDurationsSeconds: entry.supported_durations,
      supportedFormats: entry.supported_formats,
      defaultResolution: entry.default_resolution,
      defaultDurationSeconds: entry.default_duration_seconds,
      defaultFormat: entry.default_format,
    }));
  return { models, errors: [] };
}

async function generateFromMock(
  port: number,
  input: MockGenerateInput | undefined,
): Promise<MockGenerationResult> {
  const response = await fetch(`http://127.0.0.1:${port}/v1/images/generations`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${DUMMY_ACCESS_TOKEN}`,
    },
    body: JSON.stringify({
      model: input?.modelId ?? MOCK_IMAGE_MODEL_ID,
      prompt: input?.prompt ?? "",
      size: "1024x1024",
    }),
  });
  const payload = (await response.json()) as {
    data?: Array<{ b64_json?: string; mime_type?: string }>;
  };
  const first = payload.data?.[0];
  const mimeType = first?.mime_type ?? "image/png";
  const assets =
    first?.b64_json !== undefined
      ? [{ kind: "image" as const, mimeType, url: `data:${mimeType};base64,${first.b64_json}` }]
      : [];
  return {
    providerInstanceId: input?.providerInstanceId ?? MOCK_PROVIDER_INSTANCE_ID,
    modelId: input?.modelId ?? MOCK_IMAGE_MODEL_ID,
    kind: input?.kind ?? "image",
    jobId: `mock-job-${Date.now()}`,
    status: "completed",
    assets,
    createdAt: new Date().toISOString(),
  };
}

function ensureIsolatedHome(): string {
  const provided = process.env.IISHKO_E2E_HOME?.trim();
  if (provided) return provided;

  mkdirSync(SCREENSHOT_DIR, { recursive: true });
  const home = mkdtempSync(join(SCREENSHOT_DIR, "iishko-studio-workflow-home-"));

  // VITE_DEV_SERVER_URL makes the server resolve its state dir under <home>/dev. Seed an
  // onboarding marker so the first-run tour never blocks the notch. Nothing here is a
  // secret and nothing touches the user's real home.
  const settings = {
    revision: 0,
    migrationVersion: 3,
    settings: { onboardingCompletedAt: "2026-01-01T00:00:00.000Z" },
  };
  for (const stateDirName of ["dev", "userdata"]) {
    const stateDir = join(home, stateDirName);
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(join(stateDir, "settings.json"), JSON.stringify(settings));
  }
  return home;
}

async function launchStudio(home: string): Promise<ElectronApplication> {
  const rendererUrl = process.env.IISHKO_E2E_RENDERER_URL ?? DEFAULT_RENDERER_URL;
  const env = {
    ...process.env,
    HOME: home,
    IISHKO_HOME: home,
    VITE_DEV_SERVER_URL: rendererUrl,
    IISHKO_DISABLE_DEVTOOLS: "1",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  return electron.launch({
    executablePath: requireFromDesktop("electron") as string,
    args: [`--iishko-dev-root=${DEV_ROOT}`, MAIN_ENTRY],
    cwd: DESKTOP_DIR,
    env,
  });
}

async function closeStudio(application: ElectronApplication): Promise<void> {
  const closing = application.close().catch(() => undefined);
  const timeout = new Promise<"timeout">((done) =>
    setTimeout(() => done("timeout"), 5_000).unref(),
  );
  if ((await Promise.race([closing, timeout])) === "timeout") {
    application.process().kill("SIGKILL");
  }
}

async function installMediaMock(page: Page, server: MockProviderServer): Promise<void> {
  // Let the first navigation settle before re-loading with route interception active.
  await page.waitForLoadState("domcontentloaded").catch(() => undefined);

  await page.exposeFunction("__iishkoE2EMediaListModels", () => listModelsFromMock(server.port));
  await page.exposeFunction("__iishkoE2EMediaGenerate", (input: MockGenerateInput | undefined) =>
    generateFromMock(server.port, input),
  );

  await page.route("**/src/nativeApi.ts*", async (route) => {
    // A cache-busting query avoids a 304 from Vite leaving us without module text to patch.
    const requestUrl = new URL(route.request().url());
    requestUrl.searchParams.set("iishko-e2e", String(Date.now()));
    const response = await route.fetch({ url: requestUrl.toString() });
    const original = await response.text();
    if (original.length === 0) {
      await route.continue();
      return;
    }
    // Set only the content type: Playwright recomputes length for the longer patched body.
    await route.fulfill({
      status: 200,
      headers: { "content-type": "text/javascript; charset=utf-8" },
      body: original + MEDIA_MOCK_MODULE_PATCH,
    });
  });

  // The very first load already mounted the island; reload with interception in place.
  await page.reload({ waitUntil: "domcontentloaded" });
}

function workflowPanel(page: Page): Locator {
  return page.locator("[data-studio-workflow-panel]");
}

async function openWorkflowPanel(page: Page): Promise<Locator> {
  const panel = workflowPanel(page);
  if (!(await panel.isVisible())) {
    await page.getByRole("button", { name: WORKFLOW_TRIGGER }).click();
    await expect(panel)
      .toBeVisible({ timeout: 5_000 })
      .catch(() => undefined);
    if (!(await panel.isVisible())) {
      await page.getByRole("menuitem", { name: OPEN_WORKFLOW_ITEM }).click();
    }
  }
  await expect(panel).toBeVisible();
  await dismissOnboarding(page);
  return panel;
}

async function selectTab(page: Page, label: string): Promise<Locator> {
  await page.getByRole("tab", { name: label }).click();
  const tab = STUDIO_TABS.find((entry) => entry.label === label);
  if (!tab) throw new Error(`unknown studio tab ${label}`);
  const panel = page.locator(`#studio-panel-${tab.id}`);
  await expect(panel).toBeVisible();
  return panel;
}

async function expectTabHasContent(page: Page, id: string, label: string): Promise<void> {
  const panel = await selectTab(page, label);
  if (id === "workflow") {
    await expect(panel.locator("#studio-prompt")).toBeVisible();
    await expect(panel.locator("[data-workflow-graph]")).toBeVisible();
    return;
  }
  if (id === "brief") {
    await expect(panel.locator("#studio-brief")).toBeVisible();
    return;
  }
  const text = (await panel.innerText()).trim();
  const structural = await panel
    .locator("img, video, canvas, input, textarea, button, [role='radio'], [role='tabpanel']")
    .count();
  expect(text.length + structural).toBeGreaterThan(0);
}

test.describe.configure({ mode: "serial" });

let application: ElectronApplication;
let page: Page;
let mockServer: MockProviderServer;
let isolatedHome: string;

test.beforeAll(async () => {
  isolatedHome = ensureIsolatedHome();
  mockServer = await startMockProviderServer();
  application = await launchStudio(isolatedHome);
  page = await resolveStudioPage(application, DEFAULT_RENDERER_URL);
  await dismissOnboarding(page);
  page.on("pageerror", (error) => console.error("STUDIO PAGE ERROR", error.stack));
  page.on("console", (message) => {
    if (message.type() === "error") console.error("STUDIO CONSOLE", message.text());
  });
  await installMediaMock(page, mockServer);
  await expect(page.locator("[data-app-top-notch]")).toBeVisible({ timeout: 60_000 });
});

test.afterAll(async () => {
  if (application) await closeStudio(application);
  if (mockServer) await mockServer.close();
  if (!process.env.IISHKO_E2E_HOME && isolatedHome) {
    rmSync(isolatedHome, { recursive: true, force: true });
  }
});

test("the workflow opens and every studio tab renders content", async () => {
  await openWorkflowPanel(page);
  for (const tab of STUDIO_TABS) {
    await expectTabHasContent(page, tab.id, tab.label);
  }
});

test("selects an image model, generates from the mock provider, and exposes the result", async () => {
  const panel = await openWorkflowPanel(page);
  await selectTab(page, "Воркфлоу");
  const footer = panel.locator("[data-workflow-footer]");
  const actions = footer.locator("[data-workflow-actions]");
  const composer = footer.locator("[data-workflow-composer]");
  await expect(actions.getByRole("button", { name: "Прикрепить ассеты" })).toBeVisible();
  await expect(actions.getByRole("button", { name: "Изображение", exact: true })).toBeVisible();
  await expect(actions.getByRole("button", { name: "Видео", exact: true })).toBeVisible();
  await expect(composer.locator("#studio-prompt")).toBeVisible();
  await expect(composer.getByRole("button", { name: GENERATE_BUTTON })).toBeVisible();

  // The model catalog came from the mock OpenAI-compatible server (proves media.listModels).
  const modelTrigger = composer.getByRole("button", { name: new RegExp(MOCK_PROVIDER_NAME) });
  await expect(modelTrigger).toBeVisible({ timeout: 30_000 });
  await modelTrigger.click();
  const modelItem = page.getByRole("menuitem", {
    name: new RegExp(`${MOCK_PROVIDER_NAME} · Mock Image`),
  });
  await expect(modelItem).toBeVisible();
  await modelItem.click();
  await expect(panel.getByRole("button", { name: new RegExp(MOCK_PROVIDER_NAME) })).toBeVisible();

  await panel.getByRole("button", { name: "Видео", exact: true }).click();
  await panel.locator("#studio-video-resolution").selectOption("1080p");
  await panel.locator("#studio-video-duration").selectOption("10");
  await panel.locator("#studio-media-format").selectOption("mp4");
  await page.screenshot({ path: "/tmp/kilo/studio-generation-video-settings.png" });

  await panel.getByRole("button", { name: "Изображение", exact: true }).click();
  await panel.locator("#studio-image-size").selectOption("1024x1024");
  await panel.locator("#studio-media-format").selectOption("png");
  await page.screenshot({ path: "/tmp/kilo/studio-generation-image-settings.png" });

  await panel.locator("#studio-prompt").fill("A calm blue square under soft studio light");

  await page
    .locator("[data-workflow-footer]")
    .getByRole("button", { name: GENERATE_BUTTON })
    .click();

  const images = await selectTab(page, "Картинки");
  const generatedImage = images.locator('img[src^="data:image/png"]').first();
  await expect(generatedImage).toBeVisible({ timeout: 30_000 });
  await expect(images.locator("img").first()).toHaveAttribute("src", /^data:image\/png;base64,/);

  const assets = await selectTab(page, "Ассеты");
  await expect(assets.locator('img[src^="data:image/png"]').first()).toBeVisible();
  const queue = await selectTab(page, "Очередь генераций");
  await expect(
    queue.getByText("A calm blue square under soft studio light", { exact: true }),
  ).toBeVisible();
  const graph = await selectTab(page, "Воркфлоу");
  await expect(
    graph.getByTestId("workflow-canvas").locator('img[src^="data:image/png"]').first(),
  ).toBeVisible();
  await graph.getByRole("button", { name: "Расширить рабочую область" }).click();
  const workspace = page.getByRole("dialog");
  await expect(workspace.locator("[data-workflow-footer] #studio-prompt")).toBeVisible();
  await workspace.getByRole("button", { name: "Вернуть обычную ширину" }).click();

  const qc = await selectTab(page, "QC");
  await expect(qc.locator(".text-green")).toHaveCount(4);

  const edit = await selectTab(page, "Монтаж");
  expect((await edit.innerText()).trim().length).toBeGreaterThan(0);

  const exportPanel = await selectTab(page, "Экспорт");
  await expect(exportPanel.locator('input[type="radio"]').first()).toBeVisible();
  await expect(exportPanel.getByRole("button").first()).toBeVisible();
});

test("captures workflow screenshots at the supported breakpoints", async () => {
  mkdirSync(SCREENSHOT_DIR, { recursive: true });
  await openWorkflowPanel(page);
  await selectTab(page, "Картинки");

  for (const size of SCREENSHOT_SIZES) {
    await page.setViewportSize(size);
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(size.width);

    const panel = workflowPanel(page);
    await expect(panel).toBeVisible();
    await page.screenshot({
      path: resolve(SCREENSHOT_DIR, `studio-workflow-mock-${size.width}.png`),
    });

    const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    const box = await panel.boundingBox();
    expect(box, `panel should be laid out at ${size.width}x${size.height}`).not.toBeNull();
    if (!box) continue;
    expect(box.x).toBeGreaterThanOrEqual(-1);
    expect(box.y).toBeGreaterThanOrEqual(-1);
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 1);
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height + 1);
  }
});
