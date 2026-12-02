import { expect, test } from "@playwright/test";

test("the manifest and install icons are available", async ({ page }) => {
  await page.goto("/ro");

  const manifestPath = await page
    .locator('link[rel="manifest"]')
    .getAttribute("href");
  if (!manifestPath) {
    throw new Error("The document did not link to a web app manifest.");
  }
  expect(manifestPath).toBe("/manifest.webmanifest");

  const manifestResponse = await page.request.get(manifestPath);
  expect(manifestResponse.ok()).toBe(true);
  const manifest = await manifestResponse.json();
  expect(manifest).toMatchObject({
    start_url: "/ro",
    scope: "/",
    display: "standalone",
  });
  expect(manifest.icons).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ sizes: "192x192", type: "image/png" }),
      expect.objectContaining({
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      }),
    ]),
  );

  for (const icon of manifest.icons) {
    const response = await page.request.get(icon.src);
    expect(response.ok()).toBe(true);
    expect(response.headers()["content-type"]).toContain("image/png");
  }
});

test("a visited shell falls back to the Romanian offline page", async ({
  page,
  context,
}) => {
  await page.goto("/ro");
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);

  const cacheNames = await page.evaluate(() => caches.keys());
  expect(
    cacheNames.some((name) => name.startsWith("wear-my-closet-shell-v1")),
  ).toBe(true);
  expect(cacheNames.some((name) => name.includes("runtime-v1"))).toBe(false);

  await context.setOffline(true);
  await page.goto("/ro/not-cached", { waitUntil: "domcontentloaded" });
  await expect(
    page.getByRole("heading", { name: "Ești offline." }),
  ).toBeVisible();
});

test("explains when IndexedDB is unavailable", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "indexedDB", {
      configurable: true,
      value: undefined,
    });
  });
  await page.goto("/ro");

  await expect(
    page.locator('[role="alert"]').filter({
      hasText: "IndexedDB nu este disponibil.",
    }),
  ).toContainText("IndexedDB nu este disponibil.");
});

test("offers the browser-provided install prompt", async ({ page }) => {
  await page.goto("/ro");
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.evaluate(() => {
    const event = new Event("beforeinstallprompt", { cancelable: true });
    Object.defineProperties(event, {
      prompt: {
        value: async () => {
          window.localStorage.setItem("wmc-install-prompt", "opened");
        },
      },
      userChoice: {
        value: Promise.resolve({ outcome: "accepted", platform: "web" }),
      },
    });
    window.dispatchEvent(event);
  });

  const installButton = page.getByRole("button", {
    name: "Instalează aplicația",
  });
  await expect(installButton).toBeVisible();
  await installButton.click();
  await expect(installButton).toBeHidden();
  expect(
    await page.evaluate(() =>
      window.localStorage.getItem("wmc-install-prompt"),
    ),
  ).toBe("opened");
});

test("announces and activates a waiting service worker update", async ({
  page,
}) => {
  await page.addInitScript(() => {
    class FakeRegistration extends EventTarget {
      installing = null;
      waiting = {
        postMessage(message: { type: string }) {
          window.localStorage.setItem("wmc-update-message", message.type);
        },
      };
    }

    const registration = new FakeRegistration();
    const serviceWorker = new EventTarget();
    Object.defineProperty(serviceWorker, "controller", { value: {} });
    Object.defineProperty(serviceWorker, "register", {
      value: async () => registration,
    });
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: serviceWorker,
    });
  });
  await page.goto("/ro");

  await expect(
    page.getByRole("status").filter({
      hasText: "Este disponibilă o versiune nouă.",
    }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Reîncarcă pentru actualizare" })
    .click();
  expect(
    await page.evaluate(() =>
      window.localStorage.getItem("wmc-update-message"),
    ),
  ).toBe("ACTIVATE_UPDATE");
});
