import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import en from "../../src/i18n/messages/en.json" with { type: "json" };
import ro from "../../src/i18n/messages/ro.json" with { type: "json" };

let input = "";
for await (const chunk of process.stdin) input += chunk;
const {
  API_URL: url,
  PUBLISHABLE_KEY: key,
  SERVICE_ROLE_KEY: serviceKey,
} = JSON.parse(input);
if (
  !url ||
  !["127.0.0.1", "localhost"].includes(new URL(url).hostname) ||
  !key ||
  !serviceKey
) {
  throw new Error("An isolated local Supabase stack is required.");
}

const client = (apiKey = key) =>
  createClient(url, apiKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
const bucket = "wardrobe-images";
const admin = client(serviceKey);
const users = [];
const paths = [];
const image = Buffer.from(
  "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA",
  "base64",
);
const imagePath = (id) => `${id}/${randomUUID()}/${randomUUID()}/thumb.webp`;

async function createUser() {
  const email = `wardrobe-${randomUUID()}@example.com`;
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
  return {
    id,
    user,
    session: signedIn.data.session,
    files: user.storage.from(bucket),
  };
}

async function download(files, objectPath) {
  const downloaded = await files.download(objectPath);
  if (downloaded.error) throw downloaded.error;
  assert.deepEqual(Buffer.from(await downloaded.data.arrayBuffer()), image);
}

async function objectRequest(objectPath, kind, token) {
  return fetch(`${url}/storage/v1/object/${kind}/${bucket}/${objectPath}`, {
    headers: {
      apikey: key,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    signal: AbortSignal.timeout(8000),
  });
}

async function dataOf(request) {
  const { data, error } = await request;
  if (error) throw error;
  return data;
}

async function testWardrobeItems(alice, bob) {
  const [groups, categories] = await Promise.all([
    dataOf(alice.user.from("category_group").select("code")),
    dataOf(alice.user.from("category").select("*").is("owner_id", null)),
  ]);
  for (const { WardrobeTaxonomy: labels } of [en, ro]) {
    assert.deepEqual(
      groups.map(({ code }) => code).sort(),
      Object.keys(labels.groups).sort(),
    );
    assert.deepEqual(
      categories.map(({ code }) => code).sort(),
      Object.keys(labels.categories).sort(),
    );
  }
  const byCode = Object.fromEntries(
    categories.map((type) => [type.code, type]),
  );
  assert.deepEqual(byCode.shirt.allowed_layers, [1, 2]);
  assert.deepEqual(byCode.blazer.allowed_layers, [2, 3]);
  assert.deepEqual(byCode.dress.covers, ["upper", "lower"]);
  assert.equal(byCode["short-jumpsuit"].allows_hosiery, true);
  assert.equal(byCode.jeans.allows_hosiery, false);
  assert.deepEqual(byCode.tights.allowed_layers, [0]);

  const custom = await dataOf(
    alice.user.rpc("create_custom_category", {
      base_category_id: byCode.scarf.id,
      name: "  Test neckwear  ",
    }),
  );
  assert.equal(custom.custom_name, "Test neckwear");
  assert.equal(custom.group_code, "accessories");
  assert.equal(custom.zone, "neck");
  assert.deepEqual(custom.allowed_layers, byCode.scarf.allowed_layers);
  assert.deepEqual(
    await dataOf(bob.user.from("category").select("id").eq("id", custom.id)),
    [],
  );
  assert.ok(
    (
      await bob.user.rpc("create_custom_category", {
        base_category_id: custom.id,
        name: "Not a built-in template",
      })
    ).error,
  );
  assert.ok(
    (
      await alice.user.rpc("create_custom_category", {
        base_category_id: byCode.scarf.id,
        name: "test neckwear",
      })
    ).error,
  );

  const id = randomUUID();
  const version = randomUUID();
  const item = {
    id,
    category_id: custom.id,
    colors: [{ paletteKey: "navy", hex: "#101040", percentage: 100 }],
    seasons: ["autumn", "winter"],
    warmth: 3,
    image_version_id: version,
    image_is_cutout: true,
    image_hash: "0".repeat(64),
  };
  assert.ok((await bob.user.from("item").insert(item)).error);
  assert.ok(
    (await alice.user.from("item").insert({ ...item, owner_id: bob.id })).error,
  );
  assert.ok(
    (
      await alice.user.from("item").insert({
        ...item,
        sleeve_length: "long",
      })
    ).error,
  );
  assert.ok(
    (
      await alice.user.from("item").insert({
        ...item,
        colors: [{ paletteKey: "navy", percentage: 100 }],
      })
    ).error,
  );
  const inserted = await dataOf(
    alice.user.from("item").insert(item).select().single(),
  );
  assert.equal(inserted.owner_id, alice.id);
  assert.equal(inserted.visibility, "private");
  assert.equal(inserted.image_thumb, `${alice.id}/${id}/${version}/thumb.webp`);
  assert.equal(inserted.image_original, null);
  assert.equal(inserted.ai_suggested, null);
  const updated = await dataOf(
    alice.user
      .from("item")
      .update({ visibility: "shared", warmth: 2, seasons: ["spring"] })
      .eq("id", id)
      .select()
      .single(),
  );
  assert.equal(updated.version, inserted.version + 1);
  assert.ok(updated.updated_at >= inserted.updated_at);
  assert.equal(updated.warmth, 2);
  assert.deepEqual(updated.seasons, ["spring"]);
  assert.deepEqual(
    await dataOf(bob.user.from("item").select("id").eq("id", id)),
    [],
  );
  assert.deepEqual(
    await dataOf(
      bob.user
        .from("item")
        .update({ notes: "Not the owner" })
        .eq("id", id)
        .select("id"),
    ),
    [],
  );
  assert.ok(
    (await alice.user.from("item").update({ owner_id: bob.id }).eq("id", id))
      .error,
  );

  const deletedAt = new Date().toISOString();
  const tombstone = await dataOf(
    alice.user
      .from("item")
      .update({ deleted_at: deletedAt })
      .eq("id", id)
      .select("version, deleted_at, warmth, seasons")
      .single(),
  );
  assert.equal(tombstone.version, updated.version + 1);
  assert.equal(new Date(tombstone.deleted_at).toISOString(), deletedAt);
  assert.equal(tombstone.warmth, 2);
  assert.deepEqual(tombstone.seasons, ["spring"]);
  assert.ok((await alice.user.from("item").delete().eq("id", id)).error);
  return id;
}

try {
  const alice = await createUser();
  const bob = await createUser();
  const itemId = await testWardrobeItems(alice, bob);
  const own = imagePath(alice.id);
  const other = imagePath(bob.id);
  const invalid = `${alice.id}/thumb.webp`;
  const another = imagePath(alice.id);
  paths.push(own, other, invalid, another);
  const options = { contentType: "image/webp" };

  for (const [user, file] of [
    [alice, own],
    [bob, other],
  ]) {
    const uploaded = await user.files.upload(file, image, options);
    if (uploaded.error) throw uploaded.error;
    await download(user.files, file);
  }
  assert.equal(
    (await objectRequest(own, "info/authenticated", alice.session.access_token))
      .status,
    200,
  );
  assert.equal(
    (await objectRequest(own, "info/authenticated", bob.session.access_token))
      .ok,
    false,
  );
  assert.equal((await objectRequest(own, "info/authenticated")).ok, false);
  assert.ok((await bob.files.download(own)).error);
  assert.ok((await client().storage.from(bucket).download(own)).error);
  assert.equal((await objectRequest(own, "public")).ok, false);
  assert.ok((await bob.files.upload(another, image, options)).error);
  assert.ok((await alice.files.upload(invalid, image, options)).error);
  assert.ok((await alice.files.update(own, image, options)).error);
  assert.ok(
    (await alice.files.upload(own, image, { ...options, upsert: true })).error,
  );
  const crossDelete = await bob.files.remove([own]);
  assert.ok(crossDelete.error || crossDelete.data.length === 0);
  await download(alice.files, own);

  assert.ok((await alice.files.createSignedUrl(own, 60)).error);
  const signedMany = await alice.files.createSignedUrls([own], 60);
  assert.ok(
    signedMany.error || signedMany.data.every((file) => !file.signedUrl),
  );
  assert.ok((await alice.files.createSignedUploadUrl(another)).error);
  const listed = await alice.files.list(alice.id);
  assert.ok(listed.error || listed.data.length === 0);

  const removed = await alice.files.remove([own]);
  if (removed.error) throw removed.error;
  assert.ok((await alice.files.download(own)).error);
  const uploadedAgain = await alice.files.upload(another, image, options);
  if (uploadedAgain.error) throw uploadedAgain.error;

  const claims = await alice.user.auth.getClaims();
  if (claims.error) throw claims.error;
  const rotated = await admin.rpc("rotate_recovery_code", {
    account_id: alice.id,
    session_id: claims.data.claims.session_id,
  });
  if (rotated.error) throw rotated.error;
  assert.deepEqual(
    await dataOf(alice.user.from("item").select("id").eq("id", itemId)),
    [],
  );
  assert.ok(
    (
      await alice.user.rpc("create_custom_category", {
        base_category_id: randomUUID(),
        name: "Restricted",
      })
    ).error,
  );
  const blocked = imagePath(alice.id);
  paths.push(blocked);
  assert.equal(
    (await objectRequest(another, "authenticated", alice.session.access_token))
      .ok,
    false,
  );
  assert.equal(
    (
      await objectRequest(
        another,
        "info/authenticated",
        alice.session.access_token,
      )
    ).ok,
    false,
  );
  const lateUpload = await fetch(
    `${url}/storage/v1/object/${bucket}/${blocked}`,
    {
      method: "POST",
      headers: {
        apikey: key,
        Authorization: `Bearer ${alice.session.access_token}`,
        "Content-Type": "image/webp",
      },
      body: image,
      signal: AbortSignal.timeout(8000),
    },
  );
  assert.equal(lateUpload.ok, false);
  await download(bob.files, other);

  const signedOut = await bob.user.auth.signOut({ scope: "local" });
  if (signedOut.error) throw signedOut.error;
  assert.equal(
    (await objectRequest(other, "authenticated", bob.session.access_token)).ok,
    false,
  );
  assert.equal(
    (await objectRequest(other, "info/authenticated", bob.session.access_token))
      .ok,
    false,
  );
  console.log(
    "Wardrobe taxonomy, item isolation, tombstones and private Storage checks passed.",
  );
} finally {
  if (paths.length) {
    const removed = await admin.storage.from(bucket).remove(paths);
    if (removed.error) throw removed.error;
  }
  for (const id of users) {
    const deleted = await admin.auth.admin.deleteUser(id);
    if (deleted.error) throw deleted.error;
  }
}
