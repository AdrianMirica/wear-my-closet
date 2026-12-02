import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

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

try {
  const alice = await createUser();
  const bob = await createUser();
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
  const blocked = imagePath(alice.id);
  paths.push(blocked);
  assert.equal(
    (await objectRequest(another, "authenticated", alice.session.access_token))
      .ok,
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
  console.log(
    "Wardrobe Storage isolation, signed URL and session checks passed.",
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
