import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type ElectronApplication, type Page } from "playwright/test";
import { dismissOnboarding, resolveStudioPage } from "./studioTestUtils";

const desktopRequire = createRequire("/home/neals/Проекты/iishko-ide/apps/desktop/package.json");
const HOME = process.env.IISHKO_E2E_HOME ?? mkdtempSync("/tmp/kilo/iishko-video-home-");
const RENDERER = process.env.IISHKO_E2E_RENDERER_URL ?? "http://localhost:5734/";
let application: ElectronApplication;
let page: Page;

test.beforeAll(async () => {
  const settings = {
    revision: 0,
    migrationVersion: 3,
    settings: { onboardingCompletedAt: "2026-01-01T00:00:00.000Z" },
  };
  for (const stateDirName of ["dev", "userdata"]) {
    const stateDir = join(HOME, stateDirName);
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(join(stateDir, "settings.json"), JSON.stringify(settings));
  }
  const env = {
    ...process.env,
    HOME,
    IISHKO_HOME: HOME,
    VITE_DEV_SERVER_URL: RENDERER,
    IISHKO_DISABLE_DEVTOOLS: "1",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  application = await (
    await import("playwright/test")
  )._electron.launch({
    executablePath: desktopRequire("electron") as string,
    args: [
      "--iishko-dev-root=/home/neals/Проекты/iishko-ide/apps/desktop",
      "dist-electron/main.js",
    ],
    cwd: "/home/neals/Проекты/iishko-ide/apps/desktop",
    env,
  });
  page = await resolveStudioPage(application, RENDERER);
  await dismissOnboarding(page);
  await page.waitForLoadState("domcontentloaded");
});

test.afterAll(async () => {
  if (application) {
    await application.evaluate(({ app }) => app.exit(0)).catch(() => undefined);
    await application.close().catch(() => undefined);
  }
});

test("exports a real WebM with trim and LUT through MediaRecorder", async () => {
  const result = await page.evaluate(async () => {
    const sourceCanvas = document.createElement("canvas");
    sourceCanvas.width = 320;
    sourceCanvas.height = 180;
    const sourceContext = sourceCanvas.getContext("2d");
    if (!sourceContext) throw new Error("No source canvas context");
    const chunks: BlobPart[] = [];
    const recorder = new MediaRecorder(sourceCanvas.captureStream(30), {
      mimeType: "video/webm",
    });
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) chunks.push(event.data);
    };
    const stopped = new Promise<void>((resolve) => (recorder.onstop = () => resolve()));
    recorder.start();
    for (let frame = 0; frame < 20; frame += 1) {
      sourceContext.fillStyle = frame % 2 === 0 ? "#5452dc" : "#202635";
      sourceContext.fillRect(0, 0, 320, 180);
      sourceContext.fillStyle = "#ffffff";
      sourceContext.fillRect(frame * 12, 70, 30, 30);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    recorder.stop();
    await stopped;
    const sourceBlob = new Blob(chunks, { type: "video/webm" });
    const video = document.createElement("video");
    video.muted = true;
    video.preload = "auto";
    video.src = URL.createObjectURL(sourceBlob);
    video.style.width = "1px";
    video.style.height = "1px";
    document.body.append(video);
    await new Promise<void>((resolve, reject) => {
      video.onloadedmetadata = () => resolve();
      video.onerror = () =>
        reject(
          new Error(
            `Source video failed: ${video.error?.code ?? "unknown"} ${video.error?.message ?? ""}`,
          ),
        );
    });
    video.load();
    const outputCanvas = document.createElement("canvas");
    const { exportVideoFromCanvas } =
      await import("/src/components/media-editor/mediaEditorLogic.ts");
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30000);
    try {
      const blob = await exportVideoFromCanvas({
        canvas: outputCanvas,
        video,
        trimStart: 0,
        trimEnd: 0.4,
        audioElement: null,
        mimeType: "video/webm",
        filter: "grayscale(1)",
        videoVolume: 1,
        audioVolume: 0,
        signal: controller.signal,
      });
      return {
        size: blob.size,
        type: blob.type,
        sourceSize: sourceBlob.size,
        sourceDuration: video.duration,
      };
    } finally {
      clearTimeout(timeout);
      video.pause();
      URL.revokeObjectURL(video.src);
      video.remove();
    }
  });
  console.log("studio-video-export", result);
  writeFileSync("/tmp/kilo/studio-video-export-e2e.json", JSON.stringify(result, null, 2));
  expect(result.sourceSize).toBeGreaterThan(0);
  expect(result.size).toBeGreaterThan(0);
  expect(result.type).toContain("webm");
});
