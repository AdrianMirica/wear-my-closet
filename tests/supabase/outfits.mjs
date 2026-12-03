import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

let input = "";
for await (const chunk of process.stdin) input += chunk;
const {
  API_URL: url,
  PUBLISHABLE_KEY: key,
  SERVICE_ROLE_KEY: serviceKey,
} = JSON.parse(input);
const projectId = process.env.SUPABASE_TEST_PROJECT_ID;
if (
  !url ||
  !["127.0.0.1", "localhost"].includes(new URL(url).hostname) ||
  !key ||
  !serviceKey ||
  !projectId ||
  !/^[a-z0-9][a-z0-9_-]*$/.test(projectId)
) {
  throw new Error(
    "An isolated local Supabase stack and project ID are required.",
  );
}

const client = (apiKey = key) =>
  createClient(url, apiKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
const database = (statement) =>
  execFileSync(
    "docker",
    [
      "exec",
      `supabase_db_${projectId}`,
      "psql",
      "-XAtq",
      "-U",
      "postgres",
      "-d",
      "postgres",
      "-v",
      "ON_ERROR_STOP=1",
      "-c",
      statement,
    ],
    { encoding: "utf8" },
  ).trim();
const admin = client(serviceKey);
const bucket = "wardrobe-images";
const users = [];
const uploaded = [];
const testImage = Buffer.from(
  "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA",
  "base64",
);

async function createUser() {
  const email = `outfits-${randomUUID()}@example.com`;
  const password = randomBytes(24).toString("base64url");
  const created = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (created.error) throw created.error;
  const id = created.data.user.id;
  users.push(id);
  const user = client();
  const signedIn = await user.auth.signInWithPassword({ email, password });
  if (signedIn.error) throw signedIn.error;
  const generated = await user.rpc("create_recovery_setup_code");
  if (generated.error) throw generated.error;
  const confirmed = await user.rpc("confirm_recovery_setup_code", {
    code: generated.data,
  });
  if (confirmed.error) throw confirmed.error;
  return { id, user };
}

async function dataOf(request) {
  const { data, error } = await request;
  if (error) throw error;
  return data;
}

async function insertItem(user, categoryId) {
  const id = randomUUID();
  const { error } = await user.user.from("item").insert({
    id,
    category_id: categoryId,
    colors: [{ paletteKey: "navy", hex: "#101040", percentage: 100 }],
    seasons: ["autumn", "winter"],
    warmth: 3,
    image_version_id: randomUUID(),
    image_is_cutout: false,
    image_hash: randomUUID().replaceAll("-", "").padEnd(64, "0").slice(0, 64),
  });
  if (error) throw error;
  return id;
}

function slot(itemId, zone, layerIndex, position = 0) {
  return { item_id: itemId, zone, layer_index: layerIndex, position };
}

async function save(user, outfitId, items, overrides = {}) {
  return user.user.rpc("save_outfit", {
    p_outfit_id: outfitId,
    p_name: "  Blue outfit  ",
    p_occasions: ["casual"],
    p_seasons: ["autumn"],
    p_is_favorite: false,
    p_thumbnail_version_id: null,
    p_items: items,
    ...overrides,
  });
}

async function testOutfitPersistence(alice, bob) {
  const categories = await dataOf(
    alice.user
      .from("category")
      .select("id, code")
      .in("code", ["t-shirt", "jeans", "sneakers", "dress", "tights"]),
  );
  const byCode = Object.fromEntries(
    categories.map(({ id, code }) => [code, id]),
  );
  for (const code of ["t-shirt", "jeans", "sneakers", "dress", "tights"]) {
    assert.ok(byCode[code], `Missing built-in category ${code}`);
  }

  const shirt = await insertItem(alice, byCode["t-shirt"]);
  const jeans = await insertItem(alice, byCode.jeans);
  const shoes = await insertItem(alice, byCode.sneakers);
  const dress = await insertItem(alice, byCode.dress);
  const tights = await insertItem(alice, byCode.tights);
  const outfitId = randomUUID();
  const thumbnailVersion = randomUUID();
  const initialSlots = [
    slot(shirt, "upper", 1),
    slot(jeans, "lower", 1),
    slot(shoes, "feet", 0),
  ];

  assert.ok((await save(alice, randomUUID(), [slot(shirt, "upper", 1)])).error);
  assert.ok(
    (
      await save(alice, randomUUID(), [
        slot(dress, "whole", 1),
        slot(shirt, "upper", 1),
        slot(shoes, "feet", 0),
      ])
    ).error,
  );
  assert.ok(
    (
      await save(alice, randomUUID(), [
        slot(shirt, "upper", 1),
        slot(jeans, "lower", 1),
        slot(shoes, "feet", 0),
        slot(shirt, "upper", 2),
      ])
    ).error,
  );
  assert.ok(
    (
      await save(alice, randomUUID(), [
        slot(shirt, "upper", 4),
        slot(jeans, "lower", 1),
        slot(shoes, "feet", 0),
      ])
    ).error,
  );
  assert.ok(
    (
      await save(bob, randomUUID(), [
        slot(shirt, "upper", 1),
        slot(jeans, "lower", 1),
        slot(shoes, "feet", 0),
      ])
    ).error,
  );

  const inserted = await dataOf(
    save(alice, outfitId, initialSlots, {
      p_thumbnail_version_id: thumbnailVersion,
    }),
  );
  assert.equal(inserted.owner_id, alice.id);
  assert.equal(inserted.visibility, "private");
  assert.equal(inserted.name, "Blue outfit");
  assert.deepEqual(inserted.seasons, ["autumn"]);
  assert.equal(inserted.version, 1);
  assert.throws(
    () =>
      database(
        `insert into public.outfit_item (outfit_id, item_id, zone, layer_index, position) values ('${outfitId}', '${shirt}', 'upper', 2, 0)`,
      ),
    /outfit_item_unique_item/,
  );
  assert.deepEqual(
    await dataOf(bob.user.from("outfit").select("id").eq("id", outfitId)),
    [],
  );

  const changed = await save(
    alice,
    outfitId,
    [slot(dress, "whole", 1), slot(tights, "lower", 0), slot(shoes, "feet", 0)],
    { p_thumbnail_version_id: thumbnailVersion },
  );
  assert.equal(changed.error, null);
  const rows = await dataOf(
    alice.user
      .from("outfit_item")
      .select("item_id, zone, layer_index, deleted_at")
      .eq("outfit_id", outfitId)
      .is("deleted_at", null),
  );
  assert.equal(rows.length, 3);
  assert.deepEqual(
    rows.map(({ item_id }) => item_id).sort(),
    [dress, tights, shoes].sort(),
  );
  const version = changed.data.version;

  const invalidUpdate = await save(
    alice,
    outfitId,
    [slot(shirt, "upper", 1), slot(shoes, "feet", 0)],
    { p_thumbnail_version_id: thumbnailVersion },
  );
  assert.ok(invalidUpdate.error);
  const afterFailure = await dataOf(
    alice.user.from("outfit").select("version").eq("id", outfitId).single(),
  );
  assert.equal(afterFailure.version, version);
  assert.equal(
    (
      await dataOf(
        alice.user
          .from("outfit_item")
          .select("item_id")
          .eq("outfit_id", outfitId)
          .is("deleted_at", null),
      )
    ).length,
    3,
  );

  const hidden = await dataOf(
    bob.user.from("outfit_item").select("id").eq("outfit_id", outfitId),
  );
  assert.deepEqual(hidden, []);

  // Bob can neither overwrite Alice's outfit through the save function nor
  // change it directly.
  const takeover = await save(bob, outfitId, [], { p_name: "Taken" });
  assert.ok(takeover.error);
  const directUpdate = await bob.user
    .from("outfit")
    .update({ name: "Taken" })
    .eq("id", outfitId)
    .select("id");
  assert.ok(directUpdate.error || directUpdate.data.length === 0);
  const directDelete = await bob.user
    .from("outfit_item")
    .delete()
    .eq("outfit_id", outfitId)
    .select("id");
  assert.ok(directDelete.error || directDelete.data.length === 0);
  const untouched = await dataOf(
    alice.user
      .from("outfit")
      .select("name, version")
      .eq("id", outfitId)
      .single(),
  );
  assert.equal(untouched.name, "Blue outfit");
  assert.equal(untouched.version, version);

  // A save retried after a lost response reuses the outfit id, so it updates
  // the same outfit instead of creating a second one.
  const retrySlots = [
    slot(dress, "whole", 1),
    slot(tights, "lower", 0),
    slot(shoes, "feet", 0),
  ];
  for (let attempt = 0; attempt < 2; attempt++) {
    const retried = await save(alice, outfitId, retrySlots, {
      p_thumbnail_version_id: thumbnailVersion,
    });
    assert.equal(retried.error, null);
  }
  const owned = await dataOf(
    alice.user.from("outfit").select("id").is("deleted_at", null),
  );
  assert.deepEqual(
    owned.map(({ id }) => id),
    [outfitId],
  );
  assert.equal(
    (
      await dataOf(
        alice.user
          .from("outfit_item")
          .select("item_id")
          .eq("outfit_id", outfitId)
          .is("deleted_at", null),
      )
    ).length,
    3,
  );

  database(`delete from public.item where id = '${dress}'`);
  const retainedSlot = await dataOf(
    alice.user
      .from("outfit_item")
      .select("item_id, zone, layer_index, deleted_at")
      .eq("outfit_id", outfitId)
      .eq("zone", "whole")
      .single(),
  );
  assert.equal(retainedSlot.item_id, null);
  assert.equal(retainedSlot.zone, "whole");
  assert.equal(retainedSlot.layer_index, 1);
  assert.equal(retainedSlot.deleted_at, null);
  return { alice, outfitId, thumbnailVersion };
}

async function testThumbnailCleanup(alice, outfitId, thumbnailVersion) {
  const imagePath = `${alice.id}/${outfitId}/${thumbnailVersion}/thumb.webp`;
  const orphanPath = `${alice.id}/${randomUUID()}/${randomUUID()}/thumb.webp`;
  for (const path of [imagePath, orphanPath]) {
    const { error } = await alice.user.storage
      .from(bucket)
      .upload(path, testImage, { contentType: "image/webp" });
    if (error) throw error;
    uploaded.push(path);
  }
  database(
    `update storage.objects set created_at = now() - interval '25 hours' where bucket_id = '${bucket}' and name in ('${imagePath}', '${orphanPath}')`,
  );
  const orphans = await dataOf(alice.user.rpc("wardrobe_orphan_images"));
  const orphanNames = orphans.map(({ object_name }) => object_name);
  assert.ok(!orphanNames.includes(imagePath));
  assert.ok(orphanNames.includes(orphanPath));
}

try {
  const alice = await createUser();
  const bob = await createUser();
  const saved = await testOutfitPersistence(alice, bob);
  await testThumbnailCleanup(
    saved.alice,
    saved.outfitId,
    saved.thumbnailVersion,
  );
  console.log(
    "Outfit schema, atomic save, isolation, idempotent retry and cleanup checks passed.",
  );
} finally {
  if (uploaded.length) {
    const removed = await admin.storage.from(bucket).remove(uploaded);
    if (removed.error) throw removed.error;
  }
  for (const id of users) {
    const deleted = await admin.auth.admin.deleteUser(id);
    if (deleted.error) throw deleted.error;
  }
}
