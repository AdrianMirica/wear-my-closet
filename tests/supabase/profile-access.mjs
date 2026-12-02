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
const admin = client(serviceKey);
const userIds = [];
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
const safeUuid = (id) => {
  assert.match(id, /^[0-9a-f-]{36}$/);
  return id;
};

async function createUser() {
  const email = `profile-${randomBytes(12).toString("hex")}@example.com`;
  const password = randomBytes(24).toString("base64url");
  const created = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (created.error) throw created.error;
  const id = safeUuid(created.data.user.id);
  userIds.push(id);
  const user = client();
  const signedIn = await user.auth.signInWithPassword({ email, password });
  if (signedIn.error) throw signedIn.error;
  return { id, user, token: signedIn.data.session.access_token };
}

async function readProfiles(user) {
  const result = await user.from("profile").select("id,display_name");
  if (result.error) throw result.error;
  return result.data;
}

try {
  const alice = await createUser();
  const bob = await createUser();
  assert.deepEqual(await readProfiles(alice.user), []);
  const beforeConfirmation = await alice.user
    .from("profile")
    .insert({ id: alice.id, display_name: "Alice" });
  assert.ok(beforeConfirmation.error);

  database(`insert into app_private.account_security
    (user_id, recovery_code_hash, recovery_confirmed)
    values ('${alice.id}', decode(repeat('01', 32), 'hex'), true),
           ('${bob.id}', decode(repeat('02', 32), 'hex'), true)`);

  for (const [user, displayName] of [
    [alice, "Alice"],
    [bob, "Bob"],
  ]) {
    const result = await user.user
      .from("profile")
      .insert({ id: user.id, display_name: displayName });
    if (result.error) throw result.error;
  }
  assert.deepEqual(await readProfiles(alice.user), [
    { id: alice.id, display_name: "Alice" },
  ]);
  assert.deepEqual(await readProfiles(bob.user), [
    { id: bob.id, display_name: "Bob" },
  ]);

  const apiRead = await fetch(
    `${url}/rest/v1/profile?id=eq.${bob.id}&select=id`,
    { headers: { apikey: key, Authorization: `Bearer ${alice.token}` } },
  );
  assert.equal(apiRead.status, 200);
  assert.deepEqual(await apiRead.json(), []);
  const apiWrite = await fetch(`${url}/rest/v1/profile?id=eq.${bob.id}`, {
    method: "PATCH",
    headers: {
      apikey: key,
      Authorization: `Bearer ${alice.token}`,
      "Content-Type": "application/json",
      Prefer: "return=representation",
    },
    body: JSON.stringify({ display_name: "not allowed" }),
  });
  assert.equal(apiWrite.status, 200);
  assert.deepEqual(await apiWrite.json(), []);
  const anonymousRead = await client().from("profile").select("id");
  assert.ok(anonymousRead.error);
  const ownUpdate = await alice.user
    .from("profile")
    .update({ display_name: "Alice updated" })
    .eq("id", alice.id)
    .select("id");
  assert.deepEqual(ownUpdate.data, [{ id: alice.id }]);
  const otherUpdate = await alice.user
    .from("profile")
    .update({ display_name: "not allowed" })
    .eq("id", bob.id)
    .select("id");
  assert.deepEqual(otherUpdate.data, []);
  const otherInsert = await alice.user
    .from("profile")
    .insert({ id: randomUUID(), display_name: "not allowed" });
  assert.ok(otherInsert.error);
  assert.deepEqual(await readProfiles(bob.user), [
    { id: bob.id, display_name: "Bob" },
  ]);

  const privateRead = await fetch(`${url}/rest/v1/account_security`, {
    headers: {
      apikey: key,
      Authorization: `Bearer ${alice.token}`,
      "Accept-Profile": "app_private",
    },
  });
  assert.equal(privateRead.status, 406);
  assert.equal(
    database(`select has_schema_privilege('authenticated', 'app_private', 'USAGE')
      or has_table_privilege('authenticated', 'app_private.account_security', 'SELECT')
      or has_table_privilege('authenticated', 'app_private.account_security', 'INSERT')
      or has_table_privilege('authenticated', 'app_private.account_security', 'UPDATE')
      or has_table_privilege('authenticated', 'app_private.account_security', 'DELETE')
      or has_table_privilege('anon', 'app_private.account_security', 'SELECT')`),
    "f",
  );
  assert.equal(
    database(`select prosecdef and array_to_string(proconfig, ',') = 'search_path=""'
      and not has_function_privilege('anon', 'public.can_access_private_data()', 'EXECUTE')
      from pg_proc where oid = 'public.can_access_private_data()'::regprocedure`),
    "t",
  );
  assert.ok((await alice.user.from("household").select()).error);
  assert.ok((await alice.user.from("household_member").select()).error);

  database(`update app_private.account_security set password_reset_required = true
    where user_id = '${alice.id}'`);
  assert.deepEqual(await readProfiles(alice.user), []);
  const restrictedUpdate = await alice.user
    .from("profile")
    .update({ display_name: "not allowed" })
    .eq("id", alice.id)
    .select("id");
  assert.deepEqual(restrictedUpdate.data, []);
  assert.deepEqual(await readProfiles(bob.user), [
    { id: bob.id, display_name: "Bob" },
  ]);
  database(`update app_private.account_security set password_reset_required = false,
    recovery_operation_id = '${randomUUID()}', recovery_started_at = now(),
    recovery_operation_kind = 'password_recovery'
    where user_id = '${alice.id}'`);
  assert.deepEqual(await readProfiles(alice.user), []);
  database(`update app_private.account_security set recovery_operation_id = null,
    recovery_started_at = null, recovery_operation_kind = null
    where user_id = '${alice.id}'`);
  assert.equal((await readProfiles(alice.user)).length, 1);

  const logout = await alice.user.auth.signOut();
  if (logout.error) throw logout.error;
  const revokedRead = await fetch(`${url}/rest/v1/profile?select=id`, {
    headers: { apikey: key, Authorization: `Bearer ${alice.token}` },
  });
  assert.equal(revokedRead.status, 200);
  assert.deepEqual(await revokedRead.json(), []);
  const revokedWrite = await fetch(`${url}/rest/v1/profile?id=eq.${alice.id}`, {
    method: "PATCH",
    headers: {
      apikey: key,
      Authorization: `Bearer ${alice.token}`,
      "Content-Type": "application/json",
      Prefer: "return=representation",
    },
    body: JSON.stringify({ display_name: "not allowed" }),
  });
  assert.equal(revokedWrite.status, 200);
  assert.deepEqual(await revokedWrite.json(), []);
  console.log("Profile isolation and revoked-session checks passed.");
} finally {
  for (const id of userIds) {
    const deleted = await admin.auth.admin.deleteUser(id);
    if (deleted.error) throw deleted.error;
  }
}
