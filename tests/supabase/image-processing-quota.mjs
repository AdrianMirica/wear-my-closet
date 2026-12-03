import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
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
const admin = client(serviceKey);
const userIds = [];

async function createUser() {
  const email = `image-quota-${randomBytes(12).toString("hex")}@example.com`;
  const password = randomBytes(24).toString("base64url");
  const created = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (created.error) throw created.error;
  const id = created.data.user.id;
  userIds.push(id);
  const user = client();
  const signedIn = await user.auth.signInWithPassword({ email, password });
  if (signedIn.error) throw signedIn.error;
  const generated = await user.rpc("create_recovery_setup_code");
  if (generated.error) throw generated.error;
  const confirmed = await user.rpc("confirm_recovery_setup_code", {
    code: generated.data,
  });
  if (confirmed.error) throw confirmed.error;
  return user;
}

async function waitForNextMinute() {
  await delay(60_000 - (Date.now() % 60_000) + 250);
}

try {
  const firstUser = await createUser();
  const secondUser = await createUser();
  await waitForNextMinute();

  for (let request = 0; request < 10; request++) {
    const { data, error } = await firstUser.rpc(
      "consume_image_processing_quota",
    );
    if (error) throw error;
    assert.equal(data, true, `request ${request + 1} should be allowed`);
  }
  const exhausted = await firstUser.rpc("consume_image_processing_quota");
  if (exhausted.error) throw exhausted.error;
  assert.equal(
    exhausted.data,
    false,
    "the 11th request should be rate-limited",
  );

  const independent = await secondUser.rpc("consume_image_processing_quota");
  if (independent.error) throw independent.error;
  assert.equal(independent.data, true, "quotas are isolated per user");
  console.log("Image processing per-user quota checks passed.");
} finally {
  for (const id of userIds) {
    const deleted = await admin.auth.admin.deleteUser(id);
    if (deleted.error && deleted.error.status !== 404) throw deleted.error;
  }
}
