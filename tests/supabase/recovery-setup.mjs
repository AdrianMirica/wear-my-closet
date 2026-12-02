import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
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

async function createUser() {
  const email = `setup-${randomBytes(12).toString("hex")}@example.com`;
  const password = randomBytes(24).toString("base64url");
  const created = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (created.error) throw created.error;
  const id = created.data.user.id;
  assert.match(id, /^[0-9a-f-]{36}$/);
  userIds.push(id);
  const user = client();
  const signedIn = await user.auth.signInWithPassword({ email, password });
  if (signedIn.error) throw signedIn.error;
  return { id, user, token: signedIn.data.session.access_token };
}

async function rpc(name, token, body = {}) {
  return fetch(`${url}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: {
      apikey: key,
      Authorization: `Bearer ${token ?? key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

async function createCode(token) {
  const response = await rpc("create_recovery_setup_code", token);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const code = await response.json();
  assert.match(code, /^[0-9a-f]{32}$/);
  return code;
}

try {
  const alice = await createUser();
  const bob = await createUser();

  assert.equal(
    database(`select count(*) = 2 and bool_and(prosecdef)
      and bool_and(array_to_string(proconfig, ',') = 'search_path=""')
      and bool_and(not has_function_privilege('anon', oid, 'EXECUTE'))
      and bool_and(has_function_privilege('authenticated', oid, 'EXECUTE'))
      from pg_proc where oid in ('public.create_recovery_setup_code()'::regprocedure,
        'public.confirm_recovery_setup_code(text)'::regprocedure)`),
    "t",
  );
  assert.equal((await rpc("create_recovery_setup_code")).status, 401);
  assert.equal((await rpc("get_account_access_state")).status, 401);
  const setupState = await rpc("get_account_access_state", alice.token);
  assert.equal(setupState.headers.get("cache-control"), "no-store");
  assert.equal(await setupState.json(), "setup_required");
  assert.ok(
    (
      await alice.user
        .from("profile")
        .insert({ id: alice.id, display_name: "Alice" })
    ).error,
  );

  const firstCode = await createCode(alice.token);
  const replacement = await createCode(alice.token);
  assert.notEqual(firstCode, replacement);
  assert.ok(
    (
      await alice.user
        .from("profile")
        .insert({ id: alice.id, display_name: "Alice" })
    ).error,
  );
  assert.equal(
    (
      await rpc("confirm_recovery_setup_code", alice.token, {
        code: firstCode,
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await rpc("confirm_recovery_setup_code", bob.token, {
        code: replacement,
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await rpc("confirm_recovery_setup_code", alice.token, {
        code: "invalid",
      })
    ).status,
    400,
  );
  const digest = createHash("sha256").update(replacement).digest("hex");
  assert.equal(
    database(`select encode(recovery_code_hash, 'hex') || ':' || recovery_confirmed
      from app_private.account_security where user_id = '${alice.id}'`),
    `${digest}:false`,
  );
  assert.equal(
    (
      await rpc("confirm_recovery_setup_code", alice.token, {
        code: replacement,
      })
    ).status,
    204,
  );
  const profile = await alice.user
    .from("profile")
    .insert({ id: alice.id, display_name: "Alice" });
  if (profile.error) throw profile.error;
  assert.equal(
    (await rpc("create_recovery_setup_code", alice.token)).status,
    403,
  );
  assert.equal(
    (
      await rpc("confirm_recovery_setup_code", alice.token, {
        code: replacement,
      })
    ).status,
    400,
  );

  const restrictedCode = await createCode(bob.token);
  database(`update app_private.account_security set password_reset_required = true
    where user_id = '${bob.id}'`);
  assert.equal(
    (await rpc("create_recovery_setup_code", bob.token)).status,
    403,
  );
  assert.equal(
    (
      await rpc("confirm_recovery_setup_code", bob.token, {
        code: restrictedCode,
      })
    ).status,
    400,
  );
  database(`update app_private.account_security set password_reset_required = false
    where user_id = '${bob.id}'`);
  const concurrent = await Promise.all([
    createCode(bob.token),
    createCode(bob.token),
  ]);
  const confirmations = await Promise.all(
    concurrent.map((code) =>
      rpc("confirm_recovery_setup_code", bob.token, { code }),
    ),
  );
  assert.deepEqual(
    confirmations.map((response) => response.status).sort(),
    [204, 400],
  );

  const charlie = await createUser();
  const charlieCode = await createCode(charlie.token);
  const logout = await charlie.user.auth.signOut();
  if (logout.error) throw logout.error;
  assert.equal(
    (await rpc("get_account_access_state", charlie.token)).status,
    403,
  );
  assert.equal(
    (await rpc("create_recovery_setup_code", charlie.token)).status,
    403,
  );
  assert.equal(
    (
      await rpc("confirm_recovery_setup_code", charlie.token, {
        code: charlieCode,
      })
    ).status,
    403,
  );
  assert.equal(
    database(`select recovery_confirmed from app_private.account_security
      where user_id = '${charlie.id}'`),
    "f",
  );
  console.log("Recovery setup and account isolation checks passed.");
} finally {
  for (const id of userIds) {
    const deleted = await admin.auth.admin.deleteUser(id);
    if (deleted.error) throw deleted.error;
  }
}
