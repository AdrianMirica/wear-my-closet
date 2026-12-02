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
    "Local Supabase status and a valid test project ID are required.",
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
const bucket = "wardrobe-images";
const admin = client(serviceKey);
const users = [];
const uploaded = [];
const image = Buffer.from(
  "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA",
  "base64",
);

async function createUser() {
  const email = `orphans-${randomUUID()}@example.com`;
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

async function upload(owner, itemId, versionId, file = "thumb") {
  const path = `${owner.id}/${itemId}/${versionId}/${file}.webp`;
  const { error } = await owner.user.storage
    .from(bucket)
    .upload(path, image, { contentType: "image/webp" });
  if (error) throw error;
  uploaded.push(path);
  return path;
}

async function orphans(owner) {
  const { data, error } = await owner.user.rpc("wardrobe_orphan_images");
  if (error) throw error;
  return data.map((row) => row.object_name).sort();
}

try {
  const alice = await createUser();
  const bob = await createUser();
  const { data: category, error: categoryError } = await alice.user
    .from("category")
    .select("id")
    .eq("code", "sweater")
    .is("owner_id", null)
    .single();
  if (categoryError) throw categoryError;

  const insertItem = async (id, versionId) => {
    const { error } = await alice.user.from("item").insert({
      id,
      category_id: category.id,
      colors: [{ paletteKey: "navy", hex: "#101040", percentage: 100 }],
      seasons: ["winter"],
      warmth: 3,
      image_version_id: versionId,
      image_is_cutout: false,
      image_hash: "0".repeat(64),
    });
    if (error) throw error;
  };

  const activeId = randomUUID();
  const activeVersion = randomUUID();
  await insertItem(activeId, activeVersion);
  const active = [
    await upload(alice, activeId, activeVersion),
    await upload(alice, activeId, activeVersion, "cutout"),
  ];
  const replacedVersion = await upload(alice, activeId, randomUUID());

  const deletedId = randomUUID();
  const deletedVersion = randomUUID();
  await insertItem(deletedId, deletedVersion);
  const deleted = await upload(alice, deletedId, deletedVersion);
  const tombstone = await alice.user
    .from("item")
    .update({ deleted_at: new Date().toISOString() })
    .eq("id", deletedId);
  if (tombstone.error) throw tombstone.error;

  const interrupted = await upload(alice, randomUUID(), randomUUID());
  const recent = await upload(alice, randomUUID(), randomUUID());
  const othersOrphan = await upload(bob, randomUUID(), randomUUID());

  const old = [...active, replacedVersion, deleted, interrupted, othersOrphan];
  database(
    `update storage.objects set created_at = now() - interval '25 hours' where bucket_id = '${bucket}' and name in (${old
      .map((name) => `'${name}'`)
      .join(", ")})`,
  );

  const expected = [replacedVersion, deleted, interrupted].sort();
  assert.deepEqual(await orphans(alice), expected);
  assert.ok(!(await orphans(alice)).includes(recent));
  assert.deepEqual(await orphans(bob), [othersOrphan]);
  assert.ok((await client().rpc("wardrobe_orphan_images")).error);

  const removed = await alice.user.storage.from(bucket).remove(expected);
  if (removed.error) throw removed.error;
  assert.deepEqual(await orphans(alice), []);
  for (const path of active) {
    const { error } = await alice.user.storage.from(bucket).download(path);
    assert.equal(error, null, `${path} is still available`);
  }
  console.log("Wardrobe orphan image cleanup checks passed.");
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
