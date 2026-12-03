import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import http from "node:http";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { deflateSync } from "node:zlib";
import { chromium, expect } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import sharp from "sharp";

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

const screenshot = process.env.WARDROBE_UI_SCREENSHOT;
const bucket = "wardrobe-images";
const admin = createClient(url, serviceKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const email = `wardrobe-ui-${randomBytes(12).toString("hex")}@example.com`;
const password = randomBytes(24).toString("base64url");
let userId;
let user;
let browser;
let app;
let page;

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(bytes) {
  let c = 0xffffffff;
  for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}
// A light background with a solid garment-coloured rectangle in the middle.
function syntheticPhoto([red, green, blue], width = 300, height = 400) {
  const rows = [];
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 3);
    for (let x = 0; x < width; x++) {
      const garment = x > width * 0.15 && x < width * 0.85 && y > height * 0.1;
      row.set(garment ? [red, green, blue] : [244, 242, 238], 1 + x * 3);
    }
    rows.push(row);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(Buffer.concat(rows))),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}
const sweaterPhoto = syntheticPhoto([38, 54, 85]);
const jeansPhoto = syntheticPhoto([91, 127, 158], 320, 420);

function webpChunks(bytes) {
  assert.equal(bytes.subarray(0, 4).toString("ascii"), "RIFF");
  assert.equal(bytes.subarray(8, 12).toString("ascii"), "WEBP");
  const chunks = [];
  for (let offset = 12; offset + 8 <= bytes.length;) {
    chunks.push(bytes.subarray(offset, offset + 4).toString("ascii"));
    const size = bytes.readUInt32LE(offset + 4);
    offset += 8 + size + (size % 2);
  }
  return chunks;
}

async function storedFile(objectPath) {
  const { data, error } = await user.storage.from(bucket).download(objectPath);
  if (error) return null;
  return Buffer.from(await data.arrayBuffer());
}

async function assertTransparentCutout(bytes) {
  const { data, info } = await sharp(bytes)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  assert.ok(info.width <= 1200 && info.height <= 1200);
  let hasTransparentPixel = false;
  for (let offset = 3; offset < data.length; offset += info.channels) {
    if (data[offset] < 255) {
      hasTransparentPixel = true;
      break;
    }
  }
  assert.ok(hasTransparentPixel, "cutout contains transparent pixels");
}

async function itemRows() {
  const { data, error } = await user
    .from("item")
    .select(
      "id, brand, colors, seasons, materials, archived_at, deleted_at, image_thumb, image_cutout, image_original, image_is_cutout",
    )
    .eq("owner_id", userId)
    .order("created_at");
  if (error) throw error;
  return data;
}

try {
  const created = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (created.error) throw created.error;
  userId = created.data.user.id;
  user = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const signedIn = await user.auth.signInWithPassword({ email, password });
  if (signedIn.error) throw signedIn.error;
  const generated = await user.rpc("create_recovery_setup_code");
  if (generated.error) throw generated.error;
  const confirmed = await user.rpc("confirm_recovery_setup_code", {
    code: generated.data,
  });
  if (confirmed.error) throw confirmed.error;

  const socket = http.createServer();
  await new Promise((resolve, reject) => {
    socket.once("error", reject);
    socket.listen(0, "127.0.0.1", resolve);
  });
  const port = socket.address().port;
  await new Promise((resolve, reject) =>
    socket.close((error) => (error ? reject(error) : resolve())),
  );
  app = spawn(
    process.execPath,
    [
      path.join(appDir, "node_modules/next/dist/bin/next"),
      "dev",
      "--hostname",
      "127.0.0.1",
      "--port",
      String(port),
    ],
    {
      cwd: appDir,
      env: {
        ...process.env,
        NODE_ENV: "development",
        NEXT_PUBLIC_SUPABASE_URL: url,
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: key,
        NEXT_PUBLIC_ENABLE_ACCOUNTS: undefined,
        SUPABASE_SERVICE_ROLE_KEY: serviceKey,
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
  });
  page = await context.newPage();
  await page.goto("/en");
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  const wardrobe = page.locator("#wardrobe");
  await expect(
    wardrobe.getByRole("heading", { name: "Your wardrobe" }),
  ).toBeVisible({ timeout: 20_000 });
  await expect(
    wardrobe.getByText("Your wardrobe is empty. Add your first item"),
  ).toBeVisible();
  if (screenshot) {
    await page.screenshot({
      path: screenshot.replace(".png", "-empty.png"),
      fullPage: true,
    });
  }

  const gallery = page.getByTestId("wardrobe-gallery-input");
  await gallery.setInputFiles([
    { name: "sweater.png", mimeType: "image/png", buffer: sweaterPhoto },
    { name: "jeans.png", mimeType: "image/png", buffer: jeansPhoto },
  ]);
  await expect(wardrobe.getByText("Photo 1 of 2")).toBeVisible();
  await expect(wardrobe.getByRole("button", { name: "Save item" })).toBeVisible(
    { timeout: 20_000 },
  );
  await expect(
    wardrobe.getByRole("button", { name: /^Navy/, pressed: true }),
  ).toBeVisible();

  await wardrobe.getByRole("button", { name: "Save item" }).click();
  await expect(wardrobe.getByText("Choose what the item is.")).toBeVisible();
  await wardrobe
    .getByRole("button", { name: "Knitwear & sweatshirts", exact: true })
    .click();
  await wardrobe.getByRole("button", { name: "Sweater", exact: true }).click();
  await wardrobe.getByRole("button", { name: "Wool", exact: true }).click();
  await expect(
    wardrobe.getByRole("button", { name: "Autumn", pressed: true }),
  ).toBeVisible();
  await expect(
    wardrobe.getByRole("button", { name: "Winter", pressed: true }),
  ).toBeVisible();
  await expect(
    wardrobe.getByRole("button", { name: "Summer", pressed: false }),
  ).toBeVisible();
  await wardrobe.getByRole("button", { name: "Office", exact: true }).click();
  await wardrobe
    .getByLabel("Also keep the resized photo (up to 1600 px)", { exact: false })
    .check();
  if (screenshot) {
    await page.screenshot({
      path: screenshot.replace(".png", "-form.png"),
      fullPage: true,
    });
  }
  await wardrobe.getByRole("button", { name: "Save item" }).click();

  await expect(wardrobe.getByText("Photo 2 of 2")).toBeVisible({
    timeout: 20_000,
  });
  await expect(wardrobe.getByRole("button", { name: "Save item" })).toBeVisible(
    { timeout: 20_000 },
  );
  await wardrobe.getByPlaceholder("Search types").fill("jeans");
  await wardrobe.getByRole("button", { name: "Jeans", exact: true }).click();
  await expect(wardrobe.getByText("Sleeve length")).toHaveCount(0);
  await wardrobe.getByRole("button", { name: "Save item" }).click();

  const grid = page.getByTestId("wardrobe-grid");
  await expect(grid.getByRole("listitem")).toHaveCount(2, { timeout: 20_000 });
  await expect(wardrobe.getByText("2 items")).toBeVisible();
  await expect(grid.locator("img")).toHaveCount(2, { timeout: 20_000 });

  let rows = await itemRows();
  assert.equal(rows.length, 2);
  assert.ok(Array.isArray(rows[0].colors) && rows[0].colors.length > 0);
  assert.deepEqual(rows[0].materials, ["wool"]);
  assert.deepEqual(rows[0].seasons, ["autumn", "winter"]);
  assert.equal(rows[0].image_is_cutout, true);
  assert.ok(rows[0].image_original);
  assert.equal(rows[1].image_original, null);
  assert.equal(rows[1].image_is_cutout, true);
  for (const [index, row] of rows.entries()) {
    const cutout = await storedFile(row.image_cutout);
    assert.ok(cutout, `cutout ${index + 1} was uploaded`);
    await assertTransparentCutout(cutout);
  }
  for (const objectPath of [
    rows[0].image_thumb,
    rows[0].image_cutout,
    rows[0].image_original,
    rows[1].image_thumb,
    rows[1].image_cutout,
  ]) {
    const file = await storedFile(objectPath);
    assert.ok(file, `${objectPath} was uploaded`);
    const chunks = webpChunks(file);
    for (const chunk of ["EXIF", "XMP ", "ICCP"]) {
      assert.ok(!chunks.includes(chunk), `${objectPath} has no ${chunk}`);
    }
  }
  assert.equal(
    await storedFile(rows[1].image_original ?? `${userId}/none`),
    null,
  );

  await gallery.setInputFiles({
    name: "again.png",
    mimeType: "image/png",
    buffer: sweaterPhoto,
  });
  await expect(
    wardrobe.getByText("You already saved this exact photo."),
  ).toBeVisible({ timeout: 20_000 });
  await wardrobe.getByRole("button", { name: "Cancel" }).click();
  await expect(grid.getByRole("listitem")).toHaveCount(2);

  await wardrobe.getByPlaceholder("Search your wardrobe").fill("pulover");
  await expect(
    wardrobe.getByText("No items match these filters."),
  ).toBeVisible();
  await wardrobe.getByPlaceholder("Search your wardrobe").fill("sweater wool");
  await expect(grid.getByRole("listitem")).toHaveCount(1);
  await wardrobe.getByPlaceholder("Search your wardrobe").fill("sweatshirt");
  await expect(
    wardrobe.getByText("No items match these filters."),
  ).toBeVisible();
  await expect(grid).toHaveCount(0);
  await wardrobe.getByPlaceholder("Search your wardrobe").fill("");
  await page.goto("/ro");
  const searchRo = wardrobe.getByPlaceholder("Caută în garderobă");
  await searchRo.fill("hanorac");
  await expect(
    wardrobe.getByText("Niciun articol nu corespunde acestor filtre."),
  ).toBeVisible();
  await expect(grid).toHaveCount(0);
  await searchRo.fill("pulover");
  await expect(grid.getByRole("listitem")).toHaveCount(1);
  await searchRo.fill("");
  await expect(grid.getByRole("listitem")).toHaveCount(2);
  await page.goto("/en");
  await expect(grid.getByRole("listitem")).toHaveCount(2);
  await wardrobe.getByText("Filters", { exact: true }).click();
  await wardrobe.getByLabel("Category").selectOption("trousers");
  await expect(grid.getByRole("listitem")).toHaveCount(1);
  await expect(grid.getByRole("button", { name: /^Jeans/ })).toBeVisible();
  await wardrobe.getByRole("button", { name: "Clear filters" }).click();
  await expect(grid.getByRole("listitem")).toHaveCount(2);
  if (screenshot) {
    await page.screenshot({ path: screenshot, fullPage: true });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.screenshot({
      path: screenshot.replace(".png", "-desktop.png"),
      fullPage: true,
    });
    await page.setViewportSize({ width: 390, height: 844 });
  }

  await grid.getByRole("button", { name: /^Sweater/ }).click();
  await expect(
    wardrobe.getByRole("heading", { name: "Sweater" }),
  ).toBeVisible();
  await wardrobe.getByRole("button", { name: "Edit" }).click();
  await wardrobe.getByText("More details (optional)").click();
  await wardrobe.getByLabel("Brand").fill("Synthetic Brand");
  await wardrobe.getByLabel("Price").fill("49,90");
  await wardrobe.getByRole("button", { name: "Save changes" }).click();
  await expect(wardrobe.getByText("Synthetic Brand")).toBeVisible();
  rows = await itemRows();
  assert.equal(rows[0].brand, "Synthetic Brand");

  const changed = await user
    .from("item")
    .update({ notes: "Changed on another device" })
    .eq("id", rows[0].id);
  if (changed.error) throw changed.error;
  await wardrobe.getByRole("button", { name: "Archive" }).click();
  await expect(
    wardrobe.getByText("This item was changed on another device."),
  ).toBeVisible();
  await expect(
    wardrobe.getByText("Changed on another device", { exact: true }),
  ).toBeVisible();
  await wardrobe.getByRole("button", { name: "Archive" }).click();
  await expect(
    wardrobe.getByRole("button", { name: "Restore from archive" }),
  ).toBeVisible();
  await wardrobe.getByRole("button", { name: "Back to wardrobe" }).click();
  await expect(grid.getByRole("listitem")).toHaveCount(1);
  await expect(wardrobe.getByText("1 item", { exact: true })).toBeVisible();
  await wardrobe.getByText("Filters", { exact: true }).click();
  await wardrobe.getByLabel("Show archived items").check();
  await expect(grid.getByRole("button", { name: /^Sweater/ })).toBeVisible();
  await wardrobe.getByLabel("Show archived items").uncheck();
  await expect(page.getByTestId("account-item-count")).toHaveText(
    "Your wardrobe has one item.",
  );

  await context.setOffline(true);
  await expect(wardrobe.getByText("You are offline.")).toBeVisible();
  await expect(
    wardrobe.getByText("Adding clothes requires an internet connection."),
  ).toBeVisible();
  await grid.getByRole("button", { name: /^Jeans/ }).click();
  await expect(
    wardrobe.getByRole("button", { name: "Delete", exact: true }),
  ).toBeDisabled();
  await wardrobe.getByRole("button", { name: "Archive" }).click();
  await expect(
    wardrobe.getByRole("button", { name: "Restore from archive" }),
  ).toBeVisible();
  await expect(
    wardrobe.getByText("One change is waiting to sync."),
  ).toBeVisible();
  rows = await itemRows();
  assert.equal(rows[1].archived_at, null);
  await context.setOffline(false);
  await expect(
    wardrobe.getByText("One change is waiting to sync."),
  ).toHaveCount(0, { timeout: 20_000 });
  rows = await itemRows();
  assert.ok(rows[1].archived_at, "offline archive synced");
  await wardrobe.getByRole("button", { name: "Restore from archive" }).click();
  await expect(
    wardrobe.getByRole("button", { name: "Archive", exact: true }),
  ).toBeVisible();
  rows = await itemRows();
  assert.equal(rows[1].archived_at, null);
  await wardrobe.getByRole("button", { name: "Back to wardrobe" }).click();

  await grid.getByRole("button", { name: /^Jeans/ }).click();
  await wardrobe.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(
    wardrobe.getByText("Delete this item and its photos?"),
  ).toBeVisible();
  await wardrobe.getByRole("button", { name: "Delete permanently" }).click();
  await expect(wardrobe.getByText("No items match these filters.")).toBeVisible(
    { timeout: 20_000 },
  );
  await expect(wardrobe.getByText("No items yet")).toBeVisible();
  rows = await itemRows();
  assert.ok(rows[1].deleted_at);
  assert.equal(await storedFile(rows[1].image_thumb), null);
  assert.equal(await storedFile(rows[1].image_cutout), null);

  await page.reload();
  await expect(
    wardrobe.getByRole("heading", { name: "Your wardrobe" }),
  ).toBeVisible({ timeout: 20_000 });
  await expect(
    wardrobe.getByText("No items match these filters."),
  ).toBeVisible();
  await wardrobe.getByText("Filters", { exact: true }).click();
  await wardrobe.getByLabel("Show archived items").check();
  await expect(grid.getByRole("listitem")).toHaveCount(1);

  let failProcessing = true;
  let processCalls = 0;
  await page.route("**/api/items/process", async (route) => {
    processCalls += 1;
    if (failProcessing) {
      await route.fulfill({ status: 503, json: { status: "unavailable" } });
    } else {
      await route.fallback();
    }
  });
  await gallery.setInputFiles([
    {
      name: "red.png",
      mimeType: "image/png",
      buffer: syntheticPhoto([150, 40, 40]),
    },
    {
      name: "green.png",
      mimeType: "image/png",
      buffer: syntheticPhoto([40, 120, 60], 310, 410),
    },
  ]);
  await expect(wardrobe.getByText("Photo 1 of 2")).toBeVisible();
  const processingAlert = wardrobe
    .getByRole("alert")
    .filter({ hasText: "The server couldn't remove the background." });
  await expect(processingAlert).toBeVisible({ timeout: 20_000 });
  await expect(
    wardrobe.getByRole("button", { name: "Save item" }),
  ).toBeDisabled();
  const callsBeforeRetry = processCalls;
  await wardrobe
    .getByRole("button", { name: "Retry background removal" })
    .click();
  await expect.poll(() => processCalls).toBeGreaterThan(callsBeforeRetry);
  await expect(processingAlert).toBeVisible({ timeout: 20_000 });
  await wardrobe
    .getByRole("button", { name: "Save without background removal" })
    .click();
  await expect(
    wardrobe.getByRole("button", { name: "Saving without removal" }),
  ).toBeDisabled();
  await wardrobe.getByPlaceholder("Search types").fill("jeans");
  await wardrobe.getByRole("button", { name: "Jeans", exact: true }).click();
  await wardrobe.getByRole("button", { name: "Save item" }).click();

  await expect(wardrobe.getByText("Photo 1 of 1")).toBeVisible({
    timeout: 20_000,
  });
  await expect(processingAlert).toBeVisible({ timeout: 20_000 });
  failProcessing = false;
  await wardrobe
    .getByRole("button", { name: "Retry background removal" })
    .click();
  await expect(processingAlert).toHaveCount(0, { timeout: 20_000 });
  await expect(
    wardrobe.getByRole("button", { name: "Save item" }),
  ).toBeEnabled();
  await wardrobe.getByPlaceholder("Search types").fill("jeans");
  await wardrobe.getByRole("button", { name: "Jeans", exact: true }).click();
  await wardrobe.getByRole("button", { name: "Save item" }).click();
  await expect
    .poll(async () => (await itemRows()).length, {
      timeout: 20_000,
    })
    .toBe(4);
  await page.unroute("**/api/items/process");

  rows = await itemRows();
  const [uncut, retried] = rows.slice(2);
  assert.equal(uncut.image_is_cutout, false);
  assert.equal(uncut.image_original, null);
  const uncutImage = await storedFile(uncut.image_cutout);
  assert.ok(uncutImage, "uncut photo was uploaded");
  assert.ok(
    !webpChunks(uncutImage).includes("EXIF"),
    "uncut photo has no EXIF",
  );
  assert.equal(
    (await sharp(uncutImage).stats()).isOpaque,
    true,
    "uncut photo keeps its background",
  );
  assert.ok(await storedFile(uncut.image_thumb), "uncut thumbnail uploaded");
  assert.equal(retried.image_is_cutout, true);
  await assertTransparentCutout(await storedFile(retried.image_cutout));

  console.log(
    "Wardrobe UI add, search, edit, archive, delete and processing fallback flows passed.",
  );
} catch (error) {
  if (page && screenshot) {
    await page.screenshot({
      path: screenshot.replace(".png", "-failure.png"),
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
  if (userId && user) {
    const { data } = await user
      .from("item")
      .select("image_thumb, image_cutout, image_original");
    const paths = (data ?? []).flatMap((row) =>
      [row.image_thumb, row.image_cutout, row.image_original].filter(Boolean),
    );
    if (paths.length) await user.storage.from(bucket).remove(paths);
  }
  if (userId) {
    const deleted = await admin.auth.admin.deleteUser(userId);
    if (deleted.error && deleted.error.status !== 404) throw deleted.error;
  }
}
