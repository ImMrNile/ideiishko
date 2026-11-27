import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Locator,
  type Page,
} from "playwright/test";
import { dismissOnboarding, resolveStudioPage } from "./studioTestUtils";

const WEB_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DESKTOP_DIR = resolve(WEB_DIR, "../desktop");
const requireFromDesktop = createRequire(resolve(DESKTOP_DIR, "package.json"));

const DEV_ROOT = DESKTOP_DIR;
const MAIN_ENTRY = "dist-electron/main.js";
const DEFAULT_RENDERER_URL = process.env.IISHKO_E2E_RENDERER_URL ?? "http://localhost:5734/";
const SCREENSHOT_DIR = "/tmp/kilo";

const WORKFLOW_TRIGGER = /^(Workflow|Воркфлоу)$/;
const OPEN_WORKFLOW_ITEM = /^(Open|Открыть)$/;
const MINIMIZE_WINDOW = /^(Minimize|Свернуть)$/;
const MAXIMIZE_WINDOW = /^(Maximize|Развернуть|Restore|Восстановить)$/;
const CLOSE_WINDOW = /^(Close|Закрыть)$/;
const BACK = /^(Back|Назад)$/;
const FORWARD = /^(Forward|Вперёд)$/;

const SCREENSHOT_SIZES = [
  { width: 320, height: 800 },
  { width: 720, height: 900 },
  { width: 1024, height: 900 },
  { width: 1440, height: 1000 },
] as const;

function requireIsolatedHome(): string {
  const provided = process.env.IISHKO_E2E_HOME?.trim();
  if (provided) return provided;
  const home = mkdtempSync(join(SCREENSHOT_DIR, "iishko-studio-chrome-home-"));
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

async function launchStudio(): Promise<ElectronApplication> {
  const home = requireIsolatedHome();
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

async function countVisible(locator: Locator): Promise<number> {
  return locator.evaluateAll(
    (elements) =>
      elements.filter((element) => {
        const view = element.ownerDocument.defaultView;
        if (!view) return false;
        const rect = element.getBoundingClientRect();
        const style = view.getComputedStyle(element);
        return (
          rect.width > 0 &&
          rect.height > 0 &&
          style.display !== "none" &&
          style.visibility !== "hidden" &&
          style.opacity !== "0"
        );
      }).length,
  );
}

function workflowPanel(page: Page): Locator {
  return page.locator("[data-studio-workflow-panel]");
}

async function openWorkflowPanel(page: Page): Promise<Locator> {
  const panel = workflowPanel(page);
  if (!(await panel.isVisible())) {
    await page.getByRole("button", { name: WORKFLOW_TRIGGER }).click();
    console.log("workflow url after trigger", page.url());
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

test.describe.configure({ mode: "serial" });

let application: ElectronApplication;
let page: Page;

test.beforeAll(async () => {
  application = await launchStudio();
  application.on("console", (message) =>
    console.log("electron-main", message.type(), message.text()),
  );
  page = await resolveStudioPage(application, DEFAULT_RENDERER_URL);
  await dismissOnboarding(page);
  await expect(page.locator("[data-app-top-notch]")).toBeVisible({ timeout: 60_000 });
});

test.afterAll(async () => {
  if (application) await closeStudio(application);
});

test("the studio notch exposes the media workflow entry and opens the graph panel", async () => {
  await expect(page.locator("[data-app-top-notch]")).toBeVisible();
  await expect(page.getByRole("button", { name: WORKFLOW_TRIGGER })).toBeVisible();

  const panel = await openWorkflowPanel(page);
  await expect(panel).toBeVisible();
  await expect(page.locator("[data-workflow-graph]")).toBeVisible();
});

test("global window controls stay hidden while the notch is mounted", async () => {
  expect(await page.evaluate(() => document.body.dataset.appTopNotchMounted)).toBe("true");
  await expect(page.locator("[data-global-window-controls]")).toBeHidden();
});

test("the notch keeps exactly one window-control set visible before and after hover", async () => {
  const minimize = page.getByRole("button", { name: MINIMIZE_WINDOW });
  const close = page.getByRole("button", { name: CLOSE_WINDOW });

  await page.mouse.move(2, 2);
  await expect.poll(() => countVisible(minimize)).toBe(1);
  await expect.poll(() => countVisible(close)).toBe(1);

  await page.locator("[data-app-top-notch]").hover();
  await expect.poll(() => countVisible(minimize)).toBe(1);
  await expect.poll(() => countVisible(close)).toBe(1);
});

test("window controls stay inside the viewport at narrow widths", async () => {
  for (const width of [320, 720, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const name of [MINIMIZE_WINDOW, MAXIMIZE_WINDOW, CLOSE_WINDOW]) {
      const button = page.getByRole("button", { name }).last();
      await expect(button).toBeVisible();
      const box = await button.boundingBox();
      expect(box, `missing bounds for ${String(name)} at ${width}`).not.toBeNull();
      if (!box) continue;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
    }
    await page.screenshot({ path: `/tmp/kilo/window-controls-${width}.png` });
  }
});

test("maximize and restore invoke the real desktop window bridge", async () => {
  const maximize = page.getByRole("button", { name: MAXIMIZE_WINDOW }).last();
  const before = await page.evaluate(() => window.desktopBridge?.windowControls.getState());
  expect(before).toBeDefined();

  await maximize.click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.desktopBridge?.windowControls.getState().then((state) => state.isMaximized),
      ),
    )
    .toBe(!before!.isMaximized);

  await page.getByRole("button", { name: MAXIMIZE_WINDOW }).last().click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.desktopBridge?.windowControls.getState().then((state) => state.isMaximized),
      ),
    )
    .toBe(before!.isMaximized);
});

test("minimize and restore use real desktop window state", async () => {
  const isMinimized = () =>
    application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.isMinimized());
  expect(await isMinimized()).toBe(false);
  await page.getByRole("button", { name: MINIMIZE_WINDOW }).last().click();
  await expect.poll(isMinimized).toBe(true);
  await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.restore());
  await expect.poll(isMinimized).toBe(false);
});

test("route back and forward controls are not duplicated by default", async () => {
  for (const name of [BACK, FORWARD]) {
    const controls = page.getByRole("button", { name });
    expect(await controls.count()).toBeLessThanOrEqual(1);
    expect(await countVisible(controls)).toBeLessThanOrEqual(1);
  }
});

test("leaves workflow directly to Home without a second navigation step", async () => {
  await openWorkflowPanel(page);
  await page.locator('[data-app-rail-item="home"]').click();
  await expect.poll(() => page.url()).toMatch(/#\/$/u);
});

test("opening, closing, and reopening the workflow panel stays stable", async () => {
  const panel = workflowPanel(page);
  await openWorkflowPanel(page);
  await expect(page.locator("[data-workflow-graph]")).toBeVisible();

  await panel
    .locator(
      'button[aria-label="Закрыть медиа-воркфлоу"],button[aria-label="Close media workflow"]',
    )
    .click();
  await expect(panel).toBeHidden();

  await openWorkflowPanel(page);
  await expect(panel).toBeVisible();
  await expect(page.locator("[data-workflow-graph]")).toBeVisible();
});

test("captures studio screenshots at the supported breakpoints", async () => {
  mkdirSync(SCREENSHOT_DIR, { recursive: true });
  const panel = await openWorkflowPanel(page);

  for (const size of SCREENSHOT_SIZES) {
    await page.setViewportSize(size);
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(size.width);

    const path = resolve(SCREENSHOT_DIR, `studio-e2e-${size.width}.png`);
    await page.screenshot({ path });

    const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    await expect(panel).toBeVisible();
    const box = await panel.boundingBox();
    expect(box, `panel should be laid out at ${size.width}x${size.height}`).not.toBeNull();
    if (!box) continue;
    expect(box.x).toBeGreaterThanOrEqual(-1);
    expect(box.y).toBeGreaterThanOrEqual(-1);
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 1);
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height + 1);
  }
});

test("the island has no reciprocal dropdowns and the gear opens restored settings", async () => {
  await expect(page.locator("[data-app-top-notch]")).toBeVisible();
  await expect(
    page.locator("[data-app-top-notch] [data-app-rail-item][aria-expanded]"),
  ).toHaveCount(0);

  await page.locator('[data-app-rail-item="settings"]').click();
  await expect.poll(() => page.url()).toMatch(/#\/settings$/u);
  await expect(page.getByRole("button", { name: /^(Providers|Провайдеры)$/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /^(Devices|Устройства)$/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /^(Appearance|Внешний вид)$/ })).toBeVisible();
});

test("settings supports account creation and mobile section navigation", async () => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.locator('[data-app-rail-item="settings"]').click();
  await page.getByRole("button", { name: /^(Accounts|Аккаунты)$/ }).click();
  await page
    .getByRole("button", { name: /^(Add account|Добавить аккаунт)$/ })
    .first()
    .click();
  await expect(
    page.getByRole("heading", { name: /^(Add account|Добавить аккаунт)$/ }),
  ).toBeVisible();
  await page.getByRole("button", { name: /^(Cancel|Отмена)$/ }).click();

  for (const size of SCREENSHOT_SIZES) {
    await page.setViewportSize(size);
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(size.width);
    if (size.width < 1024) {
      const sectionPicker = page.getByRole("combobox", {
        name: /^(Settings sections|Разделы настроек)$/,
      });

      await expect(sectionPicker).toBeVisible();
      await sectionPicker.selectOption("appearance");
    }
    await expect(page.getByRole("heading", { name: /^(Appearance|Внешний вид)$/ })).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    ).toBe(true);
    await page.screenshot({ path: resolve(SCREENSHOT_DIR, `settings-e2e-${size.width}.png`) });
  }
});

test("settings can scroll to the bottom and the profile menu clears the island", async () => {
  await page.setViewportSize({ width: 1280, height: 560 });
  const island = page.locator("[data-app-top-notch]");
  await island.locator('[data-app-rail-item="settings"]').click();
  const navigation = page.locator('[data-settings-scroll="navigation"]');
  const advanced = navigation.getByRole("button", { name: /^(Advanced|Дополнительно)$/ });
  await advanced.scrollIntoViewIfNeeded();
  await advanced.click();
  await expect.poll(() => page.url()).toContain("section=advanced");
  await navigation.getByRole("button", { name: /^Telegram$/ }).click();

  const content = page.locator('[data-settings-scroll="content"]');
  await expect
    .poll(() => content.evaluate((node) => node.scrollHeight - node.clientHeight))
    .toBeGreaterThan(0);
  const remaining = await content.evaluate((node) => {
    node.scrollTop = node.scrollHeight;
    return node.scrollHeight - node.clientHeight - node.scrollTop;
  });
  expect(remaining).toBeLessThanOrEqual(1);

  await island.getByTestId("iishko-profile-trigger").click();
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  await expect
    .poll(async () => {
      const [islandBox, menuBox] = await Promise.all([island.boundingBox(), menu.boundingBox()]);
      return islandBox && menuBox ? menuBox.y - (islandBox.y + islandBox.height) : -1;
    })
    .toBeGreaterThanOrEqual(10);
  await page.keyboard.press("Escape");
});

test("Spaces is a distinct adaptive overview and New chat sits outside the composer card", async () => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.locator('[data-app-rail-item="home"]').click();
  await expect(page.locator("[data-chat-composer-form]")).toBeVisible({ timeout: 30_000 });
  const newChat = page.getByRole("button", { name: /^(New chat|Новый чат)$/ }).last();
  await expect(newChat).toBeVisible();
  expect(
    await newChat.evaluate((button) => button.closest("[data-chat-composer-surface]")),
  ).toBeNull();

  await page
    .locator("[data-app-top-notch]")
    .getByRole("button", { name: /^(Spaces|Пространства)$/ })
    .click();
  await expect.poll(() => page.url()).toMatch(/#\/spaces$/u);
  await expect(page.locator('[data-page="spaces"]')).toBeVisible();
  await expect(page.getByRole("heading", { name: /^(Spaces|Пространства)$/ })).toBeVisible();
  await expect(page.locator("[data-chat-composer-form]")).toHaveCount(0);

  for (const size of SCREENSHOT_SIZES) {
    await page.setViewportSize(size);
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(size.width);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    ).toBe(true);
    await page.screenshot({ path: resolve(SCREENSHOT_DIR, `spaces-e2e-${size.width}.png`) });
  }

  await page.locator('[data-app-rail-item="home"]').click();
  await expect.poll(() => page.url()).not.toContain("/spaces");
  await expect(page.locator("[data-chat-composer-form]")).toBeVisible({ timeout: 30_000 });
});

test("provider catalog and workspace settings sections are interactive", async () => {
  await page.locator('[data-app-rail-item="settings"]').click();
  await page.getByRole("button", { name: /^(Providers|Провайдеры)$/ }).click();
  await expect(
    page.getByRole("heading", { name: /^(Discovered models|Обнаруженные модели)$/ }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /^(Refresh model catalogs|Обновить каталоги моделей)$/ }),
  ).toBeVisible();
  await page.getByRole("button", { name: /^(Search|Поиск)$/ }).click();
  await expect(
    page.getByText(/semantic project search|семантического поиска по проекту/).last(),
  ).toBeVisible();
  await page.getByRole("button", { name: /^(Go to Search|Перейти к разделу Поиск)$/ }).click();
  await expect.poll(() => page.url()).toMatch(/#\/agents$/u);

  await page.locator('[data-app-rail-item="settings"]').click();
  await page.getByRole("button", { name: /^(Telegram|Телеграм)$/ }).click();
  await expect(
    page.getByRole("heading", {
      name: /^(Telegram user account and WhatsApp|Аккаунт Telegram и WhatsApp)$/,
    }),
  ).toBeVisible();
  await expect(page.getByText(/my\.telegram\.org/)).toBeVisible();
  await expect(page.getByText(/WhatsApp Business/)).toBeVisible();
  await page.getByRole("combobox", { name: "Channel" }).selectOption("telegram");
  await page.getByRole("combobox", { name: "Telegram mode" }).selectOption("user");
  await expect(page.getByRole("textbox", { name: "Telegram API ID" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Telegram StringSession" })).toBeVisible();

  await page.getByRole("button", { name: /^(Advanced|Дополнительно)$/ }).scrollIntoViewIfNeeded();
  await expect(page.getByRole("button", { name: /^(Advanced|Дополнительно)$/ })).toBeVisible();
});

test("agent control center exposes the builder and real tools at all breakpoints", async () => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const notch = page.locator("[data-app-top-notch]");
  await notch.getByRole("button", { name: /^(Agents|Агенты)$/ }).click();
  await page
    .getByRole("menuitem", { name: /^(Agent Control Center|Центр управления агентами)$/ })
    .click();
  await expect.poll(() => page.url()).toMatch(/#\/agents/u);
  await expect(page.getByRole("heading", { name: "Agent Control Center" })).toBeVisible();

  await page.getByRole("button", { name: "New Agent" }).click();
  await expect(page.getByRole("heading", { name: "Custom Agent Builder" })).toBeVisible();
  await page.getByRole("textbox", { name: "Agent name" }).fill("QA Agent");
  await page.getByRole("button", { name: "Create agent", exact: true }).click();

  await page.getByRole("tab", { name: "Process", exact: true }).click();
  await page.getByRole("textbox", { name: "Initial goal" }).fill("Initial QA goal");
  await page.getByRole("textbox", { name: "Current goal" }).fill("Current QA goal");
  await page.getByRole("button", { name: "Save goals" }).click();
  await page.getByRole("textbox", { name: "New process step" }).fill("Verify process persistence");
  await page.getByRole("button", { name: "Add step" }).click();
  await page.getByLabel("Status for Verify process persistence").selectOption("done");
  await page.getByRole("textbox", { name: "Schedule prompt" }).fill("Queue QA review");
  await page.getByLabel("Schedule interval").selectOption("1");
  await page.getByRole("button", { name: "Create schedule" }).click();
  await expect(page.getByText(/Every 1m · Queue QA review/)).toBeVisible();

  await page.getByRole("tab", { name: "Tools", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Agent tools" })).toBeVisible();
  await expect(page.getByLabel("Parameters (JSON)")).toBeVisible();
  await expect(page.getByText("Tool result cache")).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Tool result cache" })).toHaveValue("auto");

  await page.getByRole("tab", { name: "Voice", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Voice conversation" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Contact calls and tasks" })).toBeVisible();

  await page.getByRole("tab", { name: "Tools", exact: true }).click();

  for (const size of SCREENSHOT_SIZES) {
    await page.setViewportSize(size);
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(size.width);
    await expect(page.getByRole("heading", { name: "Agent Control Center" })).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    ).toBe(true);
    await page.screenshot({ path: resolve(SCREENSHOT_DIR, `agents-e2e-${size.width}.png`) });
  }
});

test("close invokes the real desktop window close path", async () => {
  const closeButton = page.getByRole("button", { name: CLOSE_WINDOW }).last();
  await closeButton.click();
  const closed = page.waitForEvent("close", { timeout: 10_000 });
  await page.getByRole("button", { name: /^(Quit|Выйти)$/ }).click();
  await closed;
});
