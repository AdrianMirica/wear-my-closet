import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import http from "node:http";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, expect } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";

let input = "";
for await (const chunk of process.stdin) input += chunk;
const {
  API_URL: url,
  PUBLISHABLE_KEY: key,
  SERVICE_ROLE_KEY: serviceKey,
} = JSON.parse(input);
const appDir = process.env.SUPABASE_TEST_APP_DIR;
if (
  !url ||
  !["127.0.0.1", "localhost"].includes(new URL(url).hostname) ||
  !key ||
  !serviceKey ||
  !appDir
) {
  throw new Error(
    "An isolated local Supabase stack and app directory are required.",
  );
}

const admin = createClient(url, serviceKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const email = `ui-${randomBytes(12).toString("hex")}@example.com`;
const initialPassword = randomBytes(24).toString("base64url");
const newPassword = randomBytes(24).toString("base64url");
let userId;
let browser;
let app;
let page;

try {
  if (process.env.ACCOUNT_UI_TEST_SIGNUP !== "1") {
    const created = await admin.auth.admin.createUser({
      email,
      password: initialPassword,
      email_confirm: true,
    });
    if (created.error) throw created.error;
    userId = created.data.user.id;
  }

  const socket = http.createServer();
  await new Promise((resolve, reject) => {
    socket.once("error", reject);
    socket.listen(0, "127.0.0.1", resolve);
  });
  const port = socket.address().port;
  await new Promise((resolve, reject) =>
    socket.close((error) => (error ? reject(error) : resolve())),
  );
  const production = process.env.ACCOUNT_UI_PRODUCTION === "1";
  const appEnvironment = {
    ...process.env,
    NODE_ENV: production ? "production" : "development",
    NEXT_PUBLIC_SUPABASE_URL: url,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: key,
    NEXT_PUBLIC_ENABLE_ACCOUNTS: undefined,
    ENABLE_PASSWORD_RECOVERY: undefined,
    SUPABASE_SERVICE_ROLE_KEY: serviceKey,
    GITHUB_SHA: "local-isolated-test",
  };
  if (production) {
    for (const command of [
      ["node_modules/next/dist/bin/next", "build"],
      ["node_modules/@serwist/cli/cli.js", "build"],
    ]) {
      const build = spawn(
        process.execPath,
        [path.join(appDir, command[0]), command[1]],
        { cwd: appDir, env: appEnvironment, stdio: "ignore" },
      );
      const result = await new Promise((resolve, reject) => {
        build.once("error", reject);
        build.once("exit", resolve);
      });
      if (result !== 0) throw new Error("Isolated production build failed.");
    }
  }
  app = spawn(
    process.execPath,
    [
      path.join(appDir, "node_modules/next/dist/bin/next"),
      production ? "start" : "dev",
      "--hostname",
      "127.0.0.1",
      "--port",
      String(port),
    ],
    {
      cwd: appDir,
      env: {
        ...appEnvironment,
        ...(production ? { VERCEL: "1" } : {}),
      },
      stdio: "ignore",
    },
  );
  const baseURL = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let attempt = 0; attempt < 120; attempt++) {
    if (app.exitCode !== null) throw new Error("Isolated app failed to start.");
    try {
      if ((await fetch(`${baseURL}/en`)).ok) {
        ready = true;
        break;
      }
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
    }
    await delay(500);
  }
  if (!ready) throw new Error("Isolated app did not become ready.");

  browser = await chromium.launch({
    ...(process.env.PLAYWRIGHT_USE_SYSTEM_CHROME === "1"
      ? { channel: "chrome" }
      : {}),
  });
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
    permissions: ["clipboard-read", "clipboard-write"],
  });
  page = await context.newPage();
  if (production) {
    await page.route("**/api/auth/recover", (route) =>
      route.continue({
        headers: {
          ...route.request().headers(),
          "x-forwarded-for": "127.0.0.1",
        },
      }),
    );
  }
  await page.goto("/en");
  await expect(
    page.getByRole("heading", { name: "Sign in", exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("Email address")).toBeVisible();
  if (process.env.ACCOUNT_UI_SCREENSHOT) {
    await page.screenshot({
      path: process.env.ACCOUNT_UI_SCREENSHOT,
      fullPage: true,
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.screenshot({
      path: process.env.ACCOUNT_UI_SCREENSHOT.replace(".png", "-desktop.png"),
      fullPage: true,
    });
    await page.setViewportSize({ width: 390, height: 844 });
  }
  await page.getByRole("link", { name: "Switch language to Romanian" }).click();
  await expect(page.getByLabel("Adresa de email")).toBeVisible({
    timeout: 20_000,
  });
  await page.getByRole("link", { name: "Schimbă limba în Engleză" }).click();
  await expect(page.getByLabel("Email address")).toBeVisible();

  async function signIn(password) {
    await page.getByLabel("Email address").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
  }

  if (process.env.ACCOUNT_UI_TEST_SIGNUP === "1") {
    await page.getByRole("button", { name: "Create an account" }).click();
    await page.getByLabel("Email address").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(initialPassword);
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(
      page.getByRole("heading", { name: "Save your recovery code" }),
    ).toBeVisible();
    const users = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
    if (users.error) throw users.error;
    userId = users.data.users.find((user) => user.email === email)?.id;
    if (!userId) throw new Error("Synthetic signup was not found.");
  } else {
    await signIn(initialPassword);
  }
  await expect(
    page.getByRole("heading", { name: "Save your recovery code" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Generate recovery code" }).click();
  const originalCode = await page.locator("output").innerText();
  assert.match(originalCode, /^[0-9a-f]{32}$/);
  await page.getByRole("button", { name: "Copy" }).click();
  assert.equal(
    await page.evaluate(() => navigator.clipboard.readText()),
    originalCode,
  );
  await page
    .getByLabel("I have saved my recovery code somewhere safe.")
    .check();
  await page.getByRole("button", { name: "Confirm saved code" }).click();
  await expect(
    page.getByRole("heading", { name: "Your account" }),
  ).toBeVisible();
  const mannequin = page.getByRole("img", { name: "Mannequin preview" });
  const torso = page.getByTestId("mannequin-torso");
  await expect(mannequin).toBeVisible();
  const initialTorso = await torso.getAttribute("d");
  const initialTone = await mannequin.locator("g").getAttribute("fill");
  await page.getByLabel("Name", { exact: true }).fill("Synthetic User");
  await page.getByLabel("City or location (optional)").fill("Test City");
  await page.getByLabel("Body type").selectOption("feminine");
  const bodyTypeTorso = await torso.getAttribute("d");
  assert.notEqual(bodyTypeTorso, initialTorso);
  await page.getByLabel("Height in cm").fill("180");
  const tallerTorso = await torso.getAttribute("d");
  assert.notEqual(tallerTorso, bodyTypeTorso);
  await page.getByLabel("Build").selectOption("full");
  assert.notEqual(await torso.getAttribute("d"), tallerTorso);
  await page.getByLabel("Height in cm").fill("170");
  await page.getByLabel("Build").selectOption("medium");
  await page.getByLabel("Skin tone").selectOption("medium");
  const configuredTorso = await torso.getAttribute("d");
  const configuredTone = await mannequin.locator("g").getAttribute("fill");
  assert.notEqual(configuredTorso, initialTorso);
  assert.notEqual(configuredTone, initialTone);
  if (process.env.MANNEQUIN_UI_SCREENSHOT) {
    await mannequin.scrollIntoViewIfNeeded();
    await page.screenshot({ path: process.env.MANNEQUIN_UI_SCREENSHOT });
    await page.setViewportSize({ width: 1440, height: 900 });
    await mannequin.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: process.env.MANNEQUIN_UI_SCREENSHOT.replace(".png", "-desktop.png"),
    });
    await page.setViewportSize({ width: 390, height: 844 });
  }
  await page.getByRole("button", { name: "Save profile" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Profile saved." }),
  ).toBeVisible();
  await page.getByLabel("Build").selectOption("full");
  await expect(
    page.getByRole("status").filter({ hasText: "Profile saved." }),
  ).toHaveCount(0);
  await page.reload();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue(
    "Synthetic User",
  );
  await expect(page.getByLabel("Height in cm")).toHaveValue("170");
  await expect(page.getByLabel("Skin tone")).toHaveValue("medium");
  await expect(page.getByLabel("City or location (optional)")).toHaveValue(
    "Test City",
  );
  await expect(page.getByLabel("Body type")).toHaveValue("feminine");
  await expect(page.getByLabel("Build")).toHaveValue("medium");
  assert.equal(await torso.getAttribute("d"), configuredTorso);
  assert.equal(
    await mannequin.locator("g").getAttribute("fill"),
    configuredTone,
  );
  await page.getByRole("combobox", { name: "Language" }).selectOption("ro");
  await page.getByRole("button", { name: "Save profile" }).click();
  await expect(page.getByLabel("Nume", { exact: true })).toHaveValue(
    "Synthetic User",
  );
  await expect(page.getByRole("combobox", { name: "Limbă" })).toHaveValue("ro");
  await page.getByRole("combobox", { name: "Limbă" }).selectOption("en");
  await page.getByRole("button", { name: "Salvează profilul" }).click();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue(
    "Synthetic User",
  );

  await page.evaluate(async (id) => {
    const request = indexedDB.open("wear-my-closet-user-cache");
    const db = await new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const tx = db.transaction("mutations", "readwrite");
    tx.objectStore("mutations").add({
      userId: id,
      id: crypto.randomUUID(),
      kind: "synthetic",
      payload: {},
      createdAt: Date.now(),
    });
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, userId);
  const dismissed = new Promise((resolve, reject) =>
    page.once("dialog", (dialog) => {
      dialog.dismiss().then(resolve, reject);
    }),
  );
  await page.getByRole("button", { name: "Sign out" }).click();
  await dismissed;
  await expect(
    page.getByRole("heading", { name: "Your account" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeEnabled();
  const accepted = new Promise((resolve, reject) =>
    page.once("dialog", (dialog) => {
      dialog.accept().then(resolve, reject);
    }),
  );
  await page.getByRole("button", { name: "Sign out" }).click();
  await accepted;
  await page.getByRole("button", { name: "Forgot your password?" }).click();
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Recovery code", { exact: true }).fill(originalCode);
  await page.getByRole("button", { name: "Recover account" }).click();
  await expect(
    page.getByRole("heading", { name: "Your temporary password" }),
  ).toBeVisible();
  const temporaryPassword = await page.locator("output").innerText();
  assert.match(temporaryPassword, /^[0-9a-f]{48}$/);
  await page.getByRole("button", { name: "Continue to sign in" }).click();
  await signIn(temporaryPassword);
  await expect(
    page.getByRole("heading", { name: "Choose a new password" }),
  ).toBeVisible();
  await page.getByLabel("Current password").fill(temporaryPassword);
  await page.getByLabel("New password", { exact: true }).fill(newPassword);
  await page.getByLabel("Confirm new password").fill(newPassword);
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(
    page.getByRole("heading", { name: "Save your new recovery code" }),
  ).toBeVisible();
  const newCode = await page.locator("output").innerText();
  assert.match(newCode, /^[0-9a-f]{32}$/);
  assert.notEqual(newCode, originalCode);
  await page
    .getByLabel("I have saved my recovery code somewhere safe.")
    .check();
  await page.getByRole("button", { name: "Continue to sign in" }).click();
  await signIn(newPassword);
  await expect(
    page.getByRole("heading", { name: "Save your recovery code" }),
  ).toBeVisible();
  assert.equal(await page.locator("output").innerText(), newCode);
  await page.getByRole("button", { name: "Confirm saved code" }).click();
  await expect(
    page.getByRole("heading", { name: "Your account" }),
  ).toBeVisible();
  const settingsPassword = randomBytes(24).toString("base64url");
  await page.getByText("Security", { exact: true }).click();
  await page.getByRole("button", { name: "Change password" }).click();
  await page.getByLabel("Current password").fill("incorrect");
  await page.getByLabel("New password", { exact: true }).fill(settingsPassword);
  await page.getByLabel("Confirm new password").fill(settingsPassword);
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(
    page.getByText("The password could not be changed.", { exact: false }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Change password" }),
  ).toBeEnabled();
  await page.getByLabel("Current password").fill(newPassword);
  await page.getByLabel("New password", { exact: true }).fill(settingsPassword);
  await page.getByLabel("Confirm new password").fill(settingsPassword);
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(
    page.getByRole("heading", { name: "Save your new recovery code" }),
  ).toBeVisible();
  const settingsCode = await page.locator("output").innerText();
  assert.notEqual(settingsCode, newCode);
  await page
    .getByLabel("I have saved my recovery code somewhere safe.")
    .check();
  await page.getByRole("button", { name: "Continue to sign in" }).click();
  await signIn(settingsPassword);
  await expect(
    page.getByRole("heading", { name: "Save your recovery code" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Confirm saved code" }).click();
  await expect(
    page.getByRole("heading", { name: "Your account" }),
  ).toBeVisible();
  await page.getByText("Security", { exact: true }).click();
  await page.getByRole("button", { name: "Regenerate recovery code" }).click();
  await page.getByLabel("Current password").fill("incorrect");
  await page.getByRole("button", { name: "Regenerate recovery code" }).click();
  await expect(
    page.getByText("The password could not be verified.", { exact: false }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Regenerate recovery code" }),
  ).toBeEnabled();
  await page.getByLabel("Current password").fill(settingsPassword);
  await page.getByRole("button", { name: "Regenerate recovery code" }).click();
  await expect(
    page.getByRole("heading", { name: "Save your recovery code" }),
  ).toBeVisible();
  const rotatedCode = await page.locator("output").innerText();
  assert.notEqual(rotatedCode, settingsCode);
  await page
    .getByLabel("I have saved my recovery code somewhere safe.")
    .check();
  await page.getByRole("button", { name: "Confirm saved code" }).click();
  await expect(
    page.getByRole("heading", { name: "Your account" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).click();
  await signIn(initialPassword);
  await expect(
    page.getByText("Sign in or account creation failed.", { exact: false }),
  ).toBeVisible();
  await signIn(settingsPassword);
  await expect(
    page.getByRole("heading", { name: "Your account" }),
  ).toBeVisible();
  await page.getByText("Security", { exact: true }).click();
  await page.getByRole("button", { name: "Delete account" }).click();
  const confirmation = page.getByLabel(
    "I understand this permanently deletes my account and data.",
  );
  await expect(
    page.getByRole("button", { name: "Delete account" }),
  ).toBeDisabled();
  await confirmation.check();
  await page.getByLabel("Current password").fill("incorrect");
  await page.getByRole("button", { name: "Delete account" }).click();
  await expect(
    page.getByText("The password could not be verified.", { exact: false }),
  ).toBeVisible();
  await expect(confirmation).not.toBeChecked();
  await confirmation.check();
  await page.getByLabel("Current password").fill(settingsPassword);
  let executeAttempts = 0;
  await page.route("**/api/auth/delete-account", async (route) => {
    const body = route.request().postDataJSON();
    if (body.action === "execute" && executeAttempts++ < 2) {
      await route.fulfill({
        status: executeAttempts === 1 ? 410 : 503,
        contentType: "application/json",
        body: JSON.stringify({
          status: executeAttempts === 1 ? "expired" : "unavailable",
        }),
      });
    } else {
      await route.continue();
    }
  });
  await page.getByRole("button", { name: "Delete account" }).click();
  await expect(
    page.getByRole("heading", { name: "Finish deleting your account" }),
  ).toBeVisible();
  await expect(
    page.getByText("The deletion retry has expired.", {
      exact: false,
    }),
  ).toBeVisible();
  if (process.env.ACCOUNT_UI_SCREENSHOT) {
    await page.screenshot({
      path: process.env.ACCOUNT_UI_SCREENSHOT.replace(".png", "-expired.png"),
      fullPage: true,
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.screenshot({
      path: process.env.ACCOUNT_UI_SCREENSHOT.replace(
        ".png",
        "-expired-desktop.png",
      ),
      fullPage: true,
    });
    await page.setViewportSize({ width: 390, height: 844 });
  }
  await page.getByRole("button", { name: "Back to sign in" }).click();
  await signIn(settingsPassword);
  await expect(
    page.getByRole("heading", { name: "Delete your account" }),
  ).toBeVisible();
  await confirmation.check();
  await page.getByLabel("Current password").fill(settingsPassword);
  await page.getByRole("button", { name: "Delete account" }).click();
  await expect(
    page.getByRole("heading", { name: "Finish deleting your account" }),
  ).toBeVisible();
  assert.equal(executeAttempts, 2);
  assert.equal((await admin.auth.admin.getUserById(userId)).error, null);
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Finish deleting your account" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(
    page.getByRole("heading", { name: "Account deleted" }),
  ).toBeVisible();
  assert.equal((await admin.auth.admin.getUserById(userId)).error?.status, 404);
  console.log("Account UI recovery and deletion flows passed.");
} catch (error) {
  if (page && process.env.ACCOUNT_UI_SCREENSHOT) {
    await page.screenshot({
      path: process.env.ACCOUNT_UI_SCREENSHOT.replace(".png", "-failure.png"),
      fullPage: true,
    });
  }
  throw error;
} finally {
  if (browser) await browser.close();
  if (app && app.exitCode === null) {
    app.kill("SIGTERM");
    await new Promise((resolve) => app.once("exit", resolve));
  }
  if (!userId && process.env.ACCOUNT_UI_TEST_SIGNUP === "1") {
    const users = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
    if (users.error) throw users.error;
    userId = users.data.users.find((user) => user.email === email)?.id;
  }
  if (userId) {
    const deleted = await admin.auth.admin.deleteUser(userId);
    if (deleted.error && deleted.error.status !== 404) throw deleted.error;
  }
}
