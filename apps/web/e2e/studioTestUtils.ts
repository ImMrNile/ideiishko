import type { ElectronApplication, Page } from "playwright/test";

/** DevTools may be the first Electron window; assertions must target the renderer. */
export async function dismissOnboarding(page: Page): Promise<void> {
  let dismissed = false;
  const button = page.getByRole("button", { name: /Не сейчас|Not now|Skip/i });
  await button.waitFor({ state: "visible", timeout: 5_000 }).catch(() => undefined);
  if (await button.isVisible().catch(() => false)) {
    await button.dispatchEvent("click").catch(() => undefined);
    dismissed = true;
  }
  if (dismissed) await page.keyboard.press("Escape").catch(() => undefined);
  const closeTour = page.getByRole("button", { name: /Закрыть обзор|Close tour/i });
  await closeTour.waitFor({ state: "visible", timeout: 5_000 }).catch(() => undefined);
  if (await closeTour.isVisible().catch(() => false)) {
    await closeTour.click({ force: true }).catch(() => undefined);
    dismissed = true;
  }
  // Never send an unconditional Escape: it closes the Studio panel between serial tests.
  if (dismissed) await page.keyboard.press("Escape").catch(() => undefined);
}

export async function resolveStudioPage(
  application: ElectronApplication,
  rendererUrl: string,
): Promise<Page> {
  const existing = application.windows().find((page) => page.url().startsWith(rendererUrl));
  if (existing) return existing;
  console.log(
    "studio windows",
    application.windows().map((page) => page.url()),
  );
  return application.waitForEvent("window", {
    predicate: (page) => page.url().startsWith(rendererUrl),
    timeout: 30_000,
  });
}
