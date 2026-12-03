import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import http from "node:http";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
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

const screenshot = process.env.OUTFIT_UI_SCREENSHOT;
const bucket = "wardrobe-images";
const admin = createClient(url, serviceKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const email = `outfit-ui-${randomBytes(12).toString("hex")}@example.com`;
const password = randomBytes(24).toString("base64url");
let userId;
let user;
let browser;
let app;
let page;

async function garment([red, green, blue], width, height) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect x="${width * 0.1}" y="${height * 0.05}" width="${width * 0.8}" height="${height * 0.9}" rx="${width * 0.08}" fill="rgb(${red},${green},${blue})"/></svg>`;
  return sharp(Buffer.from(svg)).webp().toBuffer();
}

const wardrobe = [
  ["shirt", "t-shirt", "navy", [38, 54, 85], 300, 340],
  ["cardigan", "cardigan", "gray", [128, 128, 128], 320, 360],
  ["jeans", "jeans", "denim", [91, 127, 158], 260, 420],
  ["sneakers", "sneakers", "white", [245, 245, 245], 300, 140],
  ["dress", "dress", "red", [207, 52, 56], 300, 520],
  ["tights", "tights", "black", [23, 23, 23], 220, 420],
  ["hat", "hat", "beige", [214, 195, 165], 300, 180],
  ["necklace", "necklace", "yellow", [245, 212, 66], 200, 120],
  ["scarf", "scarf", "teal", [41, 140, 137], 300, 140],
  ["tie", "tie", "purple", [133, 85, 160], 120, 300],
];
const ids = {};

async function seedWardrobe() {
  const codes = [...new Set(wardrobe.map(([, code]) => code))];
  const { data: categories, error } = await user
    .from("category")
    .select("id, code")
    .in("code", codes);
  if (error) throw error;
  const byCode = Object.fromEntries(categories.map((c) => [c.code, c.id]));
  for (const [name, code, color, rgb, width, height] of wardrobe) {
    assert.ok(byCode[code], `Missing built-in category ${code}`);
    const id = randomUUID();
    const version = randomUUID();
    const image = await garment(rgb, width, height);
    const hex = `#${rgb.map((value) => value.toString(16).padStart(2, "0")).join("")}`;
    const inserted = await user.from("item").insert({
      id,
      category_id: byCode[code],
      colors: [{ paletteKey: color, hex, percentage: 100 }],
      seasons: ["autumn", "winter"],
      warmth: 3,
      image_version_id: version,
      image_is_cutout: true,
      image_hash: createHash("sha256").update(image).digest("hex"),
    });
    if (inserted.error) throw inserted.error;
    for (const file of ["cutout.webp", "thumb.webp"]) {
      const uploaded = await user.storage
        .from(bucket)
        .upload(`${userId}/${id}/${version}/${file}`, image, {
          contentType: "image/webp",
        });
      if (uploaded.error) throw uploaded.error;
    }
    ids[name] = id;
  }
}

async function pick(row, itemId) {
  const container = page.getByTestId(`outfit-row-${row}`);
  const slide = container.getByTestId(
    itemId ? `outfit-slide-${itemId}` : "outfit-slide-none",
  );
  await expect(slide).toHaveCount(1);
  for (let attempt = 0; attempt < 12; attempt++) {
    if ((await slide.getAttribute("tabindex")) === "0") return;
    const before = await container
      .locator('button[tabindex="0"]')
      .getAttribute("data-testid");
    const order = await container
      .locator("[data-testid^=outfit-slide-]")
      .evaluateAll((nodes) => nodes.map((node) => node.dataset.testid));
    const forward =
      order.indexOf(await slide.getAttribute("data-testid")) >
      order.indexOf(before);
    await container
      .getByRole("button", {
        name: new RegExp(`^${forward ? "Next" : "Previous"} item for`),
      })
      .click();
    await expect(container.locator('button[tabindex="0"]')).not.toHaveAttribute(
      "data-testid",
      before,
    );
  }
  throw new Error(`Could not reach ${itemId} in ${row}`);
}

// A piece's box as fractions of the preview, so positions can be compared
// across viewports.
async function relativeBox(itemId) {
  const preview = await page.getByTestId("outfit-preview").boundingBox();
  const piece = await page.getByTestId(`outfit-piece-${itemId}`).boundingBox();
  return {
    x: (piece.x - preview.x) / preview.width,
    y: (piece.y - preview.y) / preview.height,
    width: piece.width / preview.width,
    height: piece.height / preview.height,
  };
}

function assertSameBox(actual, expected, message) {
  for (const key of ["x", "y", "width", "height"]) {
    assert.ok(
      Math.abs(actual[key] - expected[key]) < 0.01,
      `${message}: ${key} ${actual[key]} != ${expected[key]}`,
    );
  }
}

async function itemAdjust(itemId) {
  const { data, error } = await user
    .from("item")
    .select("anchor_adjust")
    .eq("id", itemId)
    .single();
  if (error) throw error;
  return data.anchor_adjust;
}

async function savedSlots(outfitId) {
  const { data, error } = await user
    .from("outfit_item")
    .select("item_id, zone, layer_index, position, transform")
    .eq("outfit_id", outfitId)
    .is("deleted_at", null);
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
  await seedWardrobe();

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
  page.on("pageerror", (error) => {
    throw error;
  });
  await page.goto("/en");
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  const wardrobeSection = page.locator("#wardrobe");
  await expect(
    wardrobeSection.getByRole("heading", { name: "Your wardrobe" }),
  ).toBeVisible({ timeout: 20_000 });
  await expect(wardrobeSection.getByText("10 items")).toBeVisible({
    timeout: 20_000,
  });

  // Guided mode: base, mid, outer, lower, feet.
  await wardrobeSection.getByRole("button", { name: "New outfit" }).click();
  const creator = page.getByTestId("outfit-creator");
  await expect(creator.getByText("Step 1 of 5")).toBeVisible();
  await expect(page.getByTestId("outfit-piece-" + ids.shirt)).toHaveCount(0);
  await pick("base", ids.shirt);
  await expect(page.getByTestId(`outfit-piece-${ids.shirt}`)).toBeVisible();
  await creator.getByRole("button", { name: "Next", exact: true }).click();
  await expect(creator.getByText("Step 2 of 5")).toBeVisible();
  await pick("mid", ids.cardigan);
  await creator.getByRole("button", { name: "Next", exact: true }).click();
  await creator.getByRole("button", { name: "Next", exact: true }).click();
  await expect(creator.getByText("Step 4 of 5")).toBeVisible();
  await pick("lower", ids.jeans);
  await creator.getByRole("button", { name: "Next", exact: true }).click();
  const toAccessories = creator.getByRole("button", {
    name: "Continue to accessories",
  });
  await expect(toAccessories).toBeDisabled();
  await pick("feet", ids.sneakers);
  await expect(toAccessories).toBeEnabled();

  // Switching to free mode keeps every pick and persists the preference.
  const freeMode = creator.getByRole("switch", { name: "Free compose" });
  await creator.getByText("Free compose", { exact: true }).click();
  await expect(freeMode).toBeChecked();
  for (const row of ["base", "mid", "outer", "lower", "feet"]) {
    await expect(page.getByTestId(`outfit-row-${row}`)).toBeVisible();
  }
  for (const name of ["shirt", "cardigan", "jeans", "sneakers"]) {
    await expect(page.getByTestId(`outfit-piece-${ids[name]}`)).toBeVisible();
  }
  await expect
    .poll(async () => {
      const { data } = await user
        .from("profile")
        .select("preferences")
        .eq("id", userId)
        .single();
      return data?.preferences?.outfitBuilderMode;
    })
    .toBe("free");

  // Layers are listed bottom to top.
  await creator.getByRole("button", { name: "See layers" }).click();
  await expect(page.getByTestId("outfit-layers").locator("li")).toHaveCount(4);
  await expect(page.getByTestId("outfit-palette").locator("li")).toHaveCount(4);

  // A dress conflicts with the base top and the trousers.
  await pick("base", ids.dress);
  const conflict = page.getByTestId("outfit-conflict");
  await expect(conflict).toBeVisible();
  await conflict.getByRole("button", { name: "Keep current choice" }).click();
  await expect(conflict).toHaveCount(0);
  await expect(
    page.getByTestId("outfit-row-base").locator('button[tabindex="0"]'),
  ).toHaveAttribute("data-testid", `outfit-slide-${ids.shirt}`);
  await expect(page.getByTestId(`outfit-piece-${ids.jeans}`)).toBeVisible();
  await pick("base", ids.dress);
  await conflict.getByRole("button", { name: "Replace" }).click();
  await expect(page.getByTestId(`outfit-piece-${ids.dress}`)).toBeVisible();
  await expect(page.getByTestId(`outfit-piece-${ids.shirt}`)).toHaveCount(0);
  await expect(page.getByTestId(`outfit-piece-${ids.jeans}`)).toHaveCount(0);
  await expect(page.getByTestId(`outfit-piece-${ids.cardigan}`)).toBeVisible();

  // A locked choice cannot be swiped or stepped away until unlocked.
  const baseRow = page.getByTestId("outfit-row-base");
  await baseRow
    .getByRole("button", {
      name: "Lock the choice for Base layer",
      exact: true,
    })
    .click();
  await expect(
    baseRow.getByRole("button", { name: "Previous item for Base layer" }),
  ).toBeDisabled();
  await expect(
    baseRow.getByRole("button", { name: "Next item for Base layer" }),
  ).toBeDisabled();
  await baseRow
    .getByRole("button", {
      name: "Unlock the choice for Base layer",
      exact: true,
    })
    .click();
  await expect(
    baseRow.getByRole("button", { name: "Previous item for Base layer" }),
  ).toBeEnabled();

  // The dress allows tights.
  await pick("hosiery", ids.tights);
  await expect(page.getByTestId(`outfit-piece-${ids.tights}`)).toBeVisible();
  await expect(page.getByTestId("outfit-layers").locator("li")).toHaveCount(4);

  // Accessories: several per zone, capped by the approved limits.
  await toAccessories.click();
  const accessories = page.getByTestId("outfit-accessories");
  // Accessories are optional: skipping goes straight to saving.
  await accessories.getByRole("button", { name: "Skip accessories" }).click();
  const skipDialog = page.getByRole("dialog", { name: "Save outfit" });
  await expect(skipDialog).toBeVisible();
  await skipDialog.getByText("Cancel", { exact: true }).click();
  await expect(skipDialog).toHaveCount(0);
  await accessories
    .getByRole("button", { name: "Add accessory: Head" })
    .click();
  await page.getByTestId(`accessory-option-${ids.hat}`).click();
  await expect(page.getByTestId(`outfit-piece-${ids.hat}`)).toBeVisible();
  await expect(
    accessories.getByRole("button", { name: "Add accessory: Head" }),
  ).toBeDisabled();
  for (const name of ["necklace", "scarf"]) {
    await accessories
      .getByRole("button", { name: "Add accessory: Neck" })
      .click();
    await page.getByTestId(`accessory-option-${ids[name]}`).click();
    await expect(page.getByTestId(`outfit-piece-${ids[name]}`)).toBeVisible();
  }
  await expect(
    accessories.getByRole("button", { name: "Add accessory: Neck" }),
  ).toBeDisabled();
  await expect(page.getByTestId(`outfit-piece-${ids.tie}`)).toHaveCount(0);
  await accessories
    .getByRole("button", { name: "Remove Scarf · Teal" })
    .click();
  await expect(page.getByTestId(`outfit-piece-${ids.scarf}`)).toHaveCount(0);
  await accessories
    .getByRole("button", { name: "Add accessory: Neck" })
    .click();
  await page.getByTestId(`accessory-option-${ids.scarf}`).click();
  await expect(page.getByTestId(`outfit-piece-${ids.scarf}`)).toBeVisible();
  if (screenshot) {
    await page.screenshot({
      path: screenshot.replace(".png", "-accessories.png"),
      fullPage: true,
    });
  }

  // The PNG export is composed in the browser from the private cutouts, in a
  // worker where OffscreenCanvas is available and on the main thread otherwise.
  async function downloadPng() {
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      creator.getByRole("button", { name: "Download PNG" }).click(),
    ]);
    assert.equal(download.suggestedFilename(), "outfit.png");
    const png = sharp(await download.path());
    const pngInfo = await png.metadata();
    assert.equal(pngInfo.format, "png");
    assert.deepEqual([pngInfo.width, pngInfo.height], [480, 1200]);
    const { data: pixels, info: raw } = await png
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    assert.deepEqual([...pixels.subarray(0, 3)], [0xfb, 0xf7, 0xee]);
    let dressPixels = 0;
    for (let index = 0; index < pixels.length; index += raw.channels) {
      if (
        Math.abs(pixels[index] - 207) < 12 &&
        Math.abs(pixels[index + 1] - 52) < 12 &&
        Math.abs(pixels[index + 2] - 56) < 12
      ) {
        dressPixels++;
      }
    }
    assert.ok(
      dressPixels > raw.width * raw.height * 0.01,
      "The dress cutout is missing from the exported PNG.",
    );
  }
  let exportWorkers = 0;
  page.on("worker", (worker) => {
    if (worker.url().includes("outfit-export")) exportWorkers++;
  });
  await downloadPng();
  assert.equal(exportWorkers, 1, "The PNG export did not use a worker.");
  const originalWorker = await page.evaluateHandle(() => window.Worker);
  await page.evaluate(() => {
    window.Worker = undefined;
  });
  await downloadPng();
  assert.equal(exportWorkers, 1);
  await page.evaluate((worker) => {
    window.Worker = worker;
  }, originalWorker);

  // Manual placement: dragging and pinching save the item's default, the
  // buttons adjust one piece only for this outfit.
  const sneakersBefore = await relativeBox(ids.sneakers);
  await creator.getByRole("button", { name: "Adjust position" }).click();
  const adjustPanel = page.getByTestId("outfit-adjust");
  const sneakersPiece = page.getByTestId(`outfit-piece-${ids.sneakers}`);
  const start = await sneakersPiece.boundingBox();
  const centre = {
    x: start.x + start.width / 2,
    y: start.y + start.height / 2,
  };
  await page.mouse.move(centre.x, centre.y);
  await page.mouse.down();
  await page.mouse.move(centre.x + 12, centre.y - 30, { steps: 6 });
  await page.mouse.up();
  await expect(sneakersPiece).toHaveAttribute("aria-pressed", "true");
  await expect(
    adjustPanel.getByLabel("This item, in every outfit"),
  ).toBeChecked();
  const dragged = await relativeBox(ids.sneakers);
  assert.ok(dragged.y < sneakersBefore.y - 0.02, "The drag did not move up.");
  assert.ok(
    dragged.x > sneakersBefore.x + 0.01,
    "The drag did not move right.",
  );

  const touch = await page.context().newCDPSession(page);
  await touch.send("Emulation.setTouchEmulationEnabled", {
    enabled: true,
    maxTouchPoints: 2,
  });
  const pinchAt = await sneakersPiece.boundingBox();
  const pinchCentre = {
    x: pinchAt.x + pinchAt.width / 2,
    y: pinchAt.y + pinchAt.height / 2,
  };
  const fingers = (spread) => [
    { x: pinchCentre.x - spread, y: pinchCentre.y, id: 0 },
    { x: pinchCentre.x + spread, y: pinchCentre.y, id: 1 },
  ];
  await touch.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: fingers(10),
  });
  for (const spread of [12, 14, 16, 18, 20]) {
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: fingers(spread),
    });
  }
  await touch.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  await touch.detach();
  await expect(adjustPanel.getByTestId("outfit-adjust-scale")).toHaveText(
    "200%",
  );
  await adjustPanel.getByRole("button", { name: "Done" }).click();
  await expect(adjustPanel).toHaveCount(0);
  await expect
    .poll(async () => (await itemAdjust(ids.sneakers))?.scale)
    .toBe(2);
  const sneakersAdjust = await itemAdjust(ids.sneakers);
  assert.ok(sneakersAdjust.y < 0 && sneakersAdjust.x > 0);

  await creator.getByRole("button", { name: "Adjust position" }).click();
  await adjustPanel
    .getByRole("button", { name: "Necklace · Yellow", exact: true })
    .click();
  await adjustPanel.getByLabel("Only this outfit").check();
  await adjustPanel.getByRole("button", { name: "Move right" }).click();
  await adjustPanel.getByRole("button", { name: "Make larger" }).click();
  await adjustPanel.getByRole("button", { name: "Make larger" }).click();
  await expect(adjustPanel.getByTestId("outfit-adjust-scale")).toHaveText(
    "110%",
  );
  // Keyboard alternative on the focused piece.
  const necklacePiece = page.getByTestId(`outfit-piece-${ids.necklace}`);
  await necklacePiece.focus();
  await page.keyboard.press("ArrowUp");
  if (screenshot) {
    await page.screenshot({
      path: screenshot.replace(".png", "-adjust.png"),
      fullPage: true,
    });
  }
  await adjustPanel.getByRole("button", { name: "Done" }).click();
  await expect(adjustPanel).toHaveCount(0);
  const adjustedBoxes = {
    sneakers: await relativeBox(ids.sneakers),
    necklace: await relativeBox(ids.necklace),
  };
  assert.deepEqual(await itemAdjust(ids.necklace), {});

  // Save.
  await accessories.getByRole("button", { name: "Save outfit" }).click();
  const dialog = page.getByRole("dialog", { name: "Save outfit" });
  await dialog.getByLabel("Name (optional)").fill("Red evening");
  await dialog.getByRole("button", { name: "Save outfit" }).click();
  await expect(creator.getByText("The outfit was saved.")).toBeVisible();
  const { data: outfits, error: outfitsError } = await user
    .from("outfit")
    .select("id, name, seasons, thumbnail")
    .eq("owner_id", userId);
  if (outfitsError) throw outfitsError;
  assert.equal(outfits.length, 1);
  assert.equal(outfits[0].name, "Red evening");
  assert.deepEqual([...outfits[0].seasons].sort(), ["autumn", "winter"]);
  assert.match(
    outfits[0].thumbnail ?? "",
    new RegExp(`^${userId}/${outfits[0].id}/[0-9a-f-]{36}/thumb\\.webp$`),
  );
  const thumbnail = await user.storage
    .from(bucket)
    .download(outfits[0].thumbnail);
  if (thumbnail.error) throw thumbnail.error;
  const thumbnailInfo = await sharp(
    Buffer.from(await thumbnail.data.arrayBuffer()),
  ).metadata();
  assert.equal(thumbnailInfo.format, "webp");
  assert.deepEqual([thumbnailInfo.width, thumbnailInfo.height], [160, 400]);
  const stored = await savedSlots(outfits[0].id);
  assert.deepEqual(
    stored.map((slot) => slot.item_id).sort(),
    ["cardigan", "dress", "tights", "sneakers", "hat", "necklace", "scarf"]
      .map((name) => ids[name])
      .sort(),
  );
  assert.deepEqual(
    stored
      .filter((slot) => slot.zone === "neck")
      .map((slot) => slot.position)
      .sort(),
    [0, 1],
  );
  for (const slot of stored) {
    assert.deepEqual(
      slot.transform,
      slot.item_id === ids.necklace ? { x: 0.02, y: -0.02, scale: 1.1 } : {},
    );
  }

  // An archived piece shows up as unavailable when the outfit is reopened.
  const archived = await user
    .from("item")
    .update({ archived_at: new Date().toISOString() })
    .eq("id", ids.hat);
  if (archived.error) throw archived.error;
  await page.reload();
  await expect(
    wardrobeSection.getByRole("heading", { name: "Your wardrobe" }),
  ).toBeVisible({ timeout: 20_000 });
  // The device has to know about the archived piece before the outfit opens.
  await expect(wardrobeSection.getByText("9 items")).toBeVisible({
    timeout: 20_000,
  });
  await wardrobeSection.getByRole("button", { name: "Saved outfits" }).click();
  const saved = page.getByTestId("saved-outfits");
  await expect(saved.getByText("Red evening")).toBeVisible({ timeout: 20_000 });
  await expect(
    saved.getByRole("img", { name: "Thumbnail of Red evening" }),
  ).toBeVisible();
  await saved.getByRole("button", { name: "Open" }).click();
  await expect(
    creator.getByRole("heading", { name: "Edit outfit" }),
  ).toBeVisible();
  await expect(
    creator.getByText("One item in this outfit is no longer available."),
  ).toBeVisible();
  await expect(page.getByTestId(`outfit-piece-${ids.hat}`)).toHaveCount(0);
  await expect(page.getByTestId(`outfit-piece-${ids.dress}`)).toBeVisible();
  // Adjustments come back the same after reopening and on another viewport.
  for (const viewport of [null, { width: 1280, height: 900 }]) {
    if (viewport) await page.setViewportSize(viewport);
    await expect(
      page.getByTestId(`outfit-piece-${ids.necklace}`),
    ).toBeVisible();
    for (const name of ["sneakers", "necklace"]) {
      assertSameBox(
        await relativeBox(ids[name]),
        adjustedBoxes[name],
        `${name} on ${viewport ? "desktop" : "reopen"}`,
      );
    }
  }
  await expect(toAccessories).toBeDisabled();
  await creator
    .getByRole("button", { name: "Remove unavailable slots" })
    .click();
  await expect(toAccessories).toBeEnabled();

  // Saving a new mannequin in Settings redraws the open creator without
  // dropping the pieces or the selections.
  const creatorTorso = creator.getByTestId("mannequin-torso");
  const torsoBefore = await creatorTorso.boundingBox();
  const profileForm = page.locator("form", {
    has: page.getByRole("button", { name: "Save profile" }),
  });
  await profileForm.getByLabel("Name").fill("Outfit tester");
  await profileForm.getByLabel("Build").selectOption("full");
  await profileForm.getByRole("button", { name: "Save profile" }).click();
  await expect(page.getByText("Profile saved.")).toBeVisible();
  await expect
    .poll(async () => (await creatorTorso.boundingBox()).width)
    .toBeGreaterThan(torsoBefore.width + 1);
  await expect(
    creator.getByRole("heading", { name: "Edit outfit" }),
  ).toBeVisible();
  for (const name of ["dress", "sneakers", "necklace"]) {
    await expect(page.getByTestId(`outfit-piece-${ids[name]}`)).toBeVisible();
  }
  await expect(toAccessories).toBeEnabled();
  const mannequin = await user
    .from("profile")
    .select("mannequin_config")
    .single();
  if (mannequin.error) throw mannequin.error;
  assert.equal(mannequin.data.mannequin_config.build, "full");

  // Offline: the edit is kept on this device with its thumbnail and waits in
  // the list. Another device changes the same outfit meanwhile, so after
  // reconnecting the user chooses which version wins.
  const outfitId = outfits[0].id;
  await context.setOffline(true);
  await toAccessories.click();
  await accessories.getByRole("button", { name: "Save outfit" }).click();
  await expect(
    dialog.getByText("You are offline. The outfit is saved on this device"),
  ).toBeVisible();
  await dialog.getByLabel("Name (optional)").fill("Offline evening");
  await dialog.getByRole("button", { name: "Save outfit" }).click();
  await expect(
    creator.getByText("The outfit is saved on this device and will sync"),
  ).toBeVisible();
  const elsewhere = await user.rpc("save_outfit", {
    p_outfit_id: outfitId,
    p_name: "Changed elsewhere",
    p_occasions: ["casual"],
    p_seasons: ["summer"],
    p_is_favorite: true,
    p_thumbnail_version_id: null,
    p_items: (await savedSlots(outfitId)).filter(
      (slot) => slot.item_id !== ids.hat,
    ),
  });
  if (elsewhere.error) throw elsewhere.error;
  await creator.getByRole("button", { name: "Close the creator" }).click();
  await wardrobeSection.getByRole("button", { name: "Saved outfits" }).click();
  const offlineRow = saved.locator("li", { hasText: "Offline evening" });
  await expect(offlineRow).toHaveAttribute("data-sync-state", "pending");
  await expect(offlineRow.getByText("Waiting to sync")).toBeVisible();
  await expect(
    offlineRow.getByRole("img", { name: "Thumbnail of Offline evening" }),
  ).toBeVisible();

  await context.setOffline(false);
  await expect(offlineRow).toHaveAttribute("data-sync-state", "conflict", {
    timeout: 20_000,
  });
  await offlineRow.getByRole("button", { name: "Keep my changes" }).click();
  await expect(offlineRow).not.toHaveAttribute("data-sync-state", /./, {
    timeout: 20_000,
  });
  const synced = await user
    .from("outfit")
    .select("name, is_favorite, thumbnail")
    .eq("id", outfitId)
    .single();
  if (synced.error) throw synced.error;
  assert.equal(synced.data.name, "Offline evening");
  assert.equal(synced.data.is_favorite, false);
  assert.notEqual(synced.data.thumbnail, outfits[0].thumbnail);
  const syncedThumbnail = await user.storage
    .from(bucket)
    .download(synced.data.thumbnail);
  if (syncedThumbnail.error) throw syncedThumbnail.error;
  assert.deepEqual(
    (await savedSlots(outfitId)).map((slot) => slot.item_id).sort(),
    ["cardigan", "dress", "tights", "sneakers", "necklace", "scarf"]
      .map((name) => ids[name])
      .sort(),
  );

  // A second device sees the synced outfit and its thumbnail.
  const otherDevice = await browser.newContext({
    baseURL,
    viewport: { width: 1280, height: 900 },
  });
  const otherPage = await otherDevice.newPage();
  await otherPage.goto("/en");
  await otherPage.getByLabel("Email address").fill(email);
  await otherPage.getByLabel("Password", { exact: true }).fill(password);
  await otherPage.getByRole("button", { name: "Sign in", exact: true }).click();
  await otherPage
    .locator("#wardrobe")
    .getByRole("button", { name: "Saved outfits" })
    .click({ timeout: 20_000 });
  await expect(
    otherPage
      .getByTestId("saved-outfits")
      .getByRole("img", { name: "Thumbnail of Offline evening" }),
  ).toBeVisible({ timeout: 20_000 });
  await otherDevice.close();
  if (screenshot) {
    await page.screenshot({
      path: screenshot.replace(".png", "-reopened.png"),
      fullPage: true,
    });
  }

  console.log(
    "Outfit UI guided, free, conflict, hosiery, accessory, adjustment, PNG export, thumbnail, save, reopen, mannequin change and offline sync flows passed.",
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
      .select("image_thumb, image_cutout");
    const paths = (data ?? []).flatMap((row) =>
      [row.image_thumb, row.image_cutout].filter(Boolean),
    );
    const { data: savedOutfits } = await user
      .from("outfit")
      .select("thumbnail");
    paths.push(...(savedOutfits ?? []).flatMap((row) => row.thumbnail ?? []));
    if (paths.length) await user.storage.from(bucket).remove(paths);
  }
  if (userId) {
    const deleted = await admin.auth.admin.deleteUser(userId);
    if (deleted.error && deleted.error.status !== 404) throw deleted.error;
  }
}
