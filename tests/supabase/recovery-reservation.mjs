import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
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
const accountHashes = new Set();
const ipAddresses = new Set();
const ipPrefix = Array.from({ length: 4 }, () =>
  randomBytes(2).toString("hex"),
).join(":");
const ip = (number) => `2001:db8:${ipPrefix}:1:${number}`;
const digest = (value) => createHash("sha256").update(value).digest("hex");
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
  const email = `recovery-${randomBytes(12).toString("hex")}@example.com`;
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
  const generated = await user.rpc("create_recovery_setup_code");
  if (generated.error) throw generated.error;
  const confirmed = await user.rpc("confirm_recovery_setup_code", {
    code: generated.data,
  });
  if (confirmed.error) throw confirmed.error;
  return {
    id,
    email,
    password,
    code: generated.data,
    user,
    token: signedIn.data.session.access_token,
  };
}

async function rpc(name, payload, apiKey = serviceKey, token = apiKey) {
  return fetch(`${url}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: {
      apikey: apiKey,
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
}

async function reserve(email, code, ip) {
  accountHashes.add(digest(email.trim().toLowerCase()));
  ipAddresses.add(ip);
  const response = await rpc("reserve_password_recovery", {
    account_email: email,
    code_hash: digest(code),
    client_ip: ip,
    operation_id: randomUUID(),
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  if (body.status === "reserved") {
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.match(body.temporary_password, /^[0-9a-f]{48}$/);
  }
  return body;
}

async function finish(userId, operationId) {
  return rpc("finish_password_recovery", {
    account_id: userId,
    operation_id: operationId,
  });
}

try {
  const alice = await createUser();
  const profile = await alice.user
    .from("profile")
    .insert({ id: alice.id, display_name: "Alice" });
  if (profile.error) throw profile.error;

  const denied = {
    account_email: alice.email,
    code_hash: digest(alice.code),
    client_ip: ip(1),
    operation_id: randomUUID(),
  };
  assert.equal(
    (await rpc("reserve_password_recovery", denied, key)).status,
    401,
  );
  assert.equal(
    (await rpc("reserve_password_recovery", denied, key, alice.token)).status,
    403,
  );
  assert.equal(
    (
      await rpc(
        "finish_password_recovery",
        { account_id: alice.id, operation_id: randomUUID() },
        key,
        alice.token,
      )
    ).status,
    403,
  );
  assert.equal(
    database(`select count(*) = 2 and bool_and(prosecdef)
      and bool_and(array_to_string(proconfig, ',') = 'search_path=""')
      and bool_and(not has_function_privilege('anon', oid, 'EXECUTE'))
      and bool_and(not has_function_privilege('authenticated', oid, 'EXECUTE'))
      and bool_and(has_function_privilege('service_role', oid, 'EXECUTE'))
      from pg_proc where oid in ('public.reserve_password_recovery(text,text,inet,uuid)'::regprocedure,
        'public.finish_password_recovery(uuid,uuid)'::regprocedure)`),
    "t",
  );

  assert.equal(
    (await reserve(alice.email, "incorrect", ip(1))).status,
    "rejected",
  );
  assert.equal((await alice.user.from("profile").select()).data.length, 1);
  const attempts = await Promise.all([
    reserve(` ${alice.email.toUpperCase()} `, alice.code, ip(1)),
    reserve(alice.email, alice.code, ip(1)),
  ]);
  assert.deepEqual(attempts.map((result) => result.status).sort(), [
    "pending",
    "reserved",
  ]);
  const operation = attempts.find((result) => result.status === "reserved");
  assert.equal(operation.user_id, alice.id);
  assert.equal((await alice.user.from("profile").select()).data.length, 0);
  assert.equal((await finish(alice.id, randomUUID())).status, 400);
  assert.equal(
    (await reserve(alice.email, alice.code, ip(1))).status,
    "pending",
  );

  const changed = await admin.auth.admin.updateUserById(alice.id, {
    password: operation.temporary_password,
  });
  if (changed.error) throw changed.error;
  assert.equal((await finish(alice.id, operation.operation_id)).status, 204);
  const oldLogin = await client().auth.signInWithPassword({
    email: alice.email,
    password: alice.password,
  });
  assert.equal(oldLogin.error?.code, "invalid_credentials");
  const temporaryLogin = await client().auth.signInWithPassword({
    email: alice.email,
    password: operation.temporary_password,
  });
  if (temporaryLogin.error) throw temporaryLogin.error;
  const temporarySessionId = JSON.parse(
    Buffer.from(
      temporaryLogin.data.session.access_token.split(".")[1],
      "base64url",
    ).toString(),
  ).session_id;
  assert.match(temporarySessionId, /^[0-9a-f-]{36}$/);
  const revoked = await fetch(`${url}/rest/v1/profile?select=id`, {
    headers: { apikey: key, Authorization: `Bearer ${alice.token}` },
  });
  assert.equal(revoked.status, 200);
  assert.deepEqual(await revoked.json(), []);

  const retry = await reserve(alice.email, alice.code, ip(1));
  assert.equal(retry.status, "reserved");
  const changedAgain = await admin.auth.admin.updateUserById(alice.id, {
    password: retry.temporary_password,
  });
  if (changedAgain.error) throw changedAgain.error;
  assert.equal((await finish(alice.id, retry.operation_id)).status, 204);
  assert.equal(
    database(
      `select count(*) from auth.sessions where id = '${temporarySessionId}'`,
    ),
    "0",
  );
  const priorTemporary = await client().auth.signInWithPassword({
    email: alice.email,
    password: operation.temporary_password,
  });
  assert.equal(priorTemporary.error?.code, "invalid_credentials");

  const bob = await createUser();
  for (let attempt = 0; attempt < 5; attempt++) {
    assert.equal(
      (await reserve(bob.email, "incorrect", ip(2))).status,
      "rejected",
    );
  }
  assert.equal(
    (await reserve(bob.email, bob.code, ip(3))).status,
    "rate_limited",
  );
  database(`update app_private.recovery_attempt_window
    set started_at = clock_timestamp() - interval '16 minutes'
    where scope = 'account' and identifier_hash = decode('${digest(bob.email)}', 'hex')`);
  assert.equal((await reserve(bob.email, bob.code, ip(3))).status, "reserved");

  const carol = await createUser();
  const failedOperation = await reserve(carol.email, carol.code, ip(5));
  assert.equal(failedOperation.status, "reserved");
  assert.equal(
    (await finish(carol.id, failedOperation.operation_id)).status,
    204,
  );
  const originalLogin = await client().auth.signInWithPassword({
    email: carol.email,
    password: carol.password,
  });
  if (originalLogin.error) throw originalLogin.error;
  assert.equal(
    (
      await rpc(
        "create_recovery_setup_code",
        {},
        key,
        originalLogin.data.session.access_token,
      )
    ).status,
    403,
  );
  assert.equal(
    (await reserve(carol.email, carol.code, ip(5))).status,
    "reserved",
  );

  const suffix = randomBytes(12).toString("hex");
  const ipAttempts = await Promise.all(
    Array.from({ length: 21 }, (_, attempt) =>
      reserve(`missing-${suffix}-${attempt}@example.com`, "incorrect", ip(4)),
    ),
  );
  assert.equal(
    ipAttempts.filter((result) => result.status === "rejected").length,
    20,
  );
  assert.equal(
    ipAttempts.filter((result) => result.status === "rate_limited").length,
    1,
  );
  console.log("Recovery reservation, rate limits and session checks passed.");
} finally {
  for (const id of userIds) {
    const deleted = await admin.auth.admin.deleteUser(id);
    if (deleted.error) throw deleted.error;
  }
  for (const hash of accountHashes) {
    database(`delete from app_private.recovery_attempt_window
      where scope = 'account' and identifier_hash = decode('${hash}', 'hex')`);
  }
  for (const address of ipAddresses) {
    assert.match(address, /^[0-9a-f:]+$/);
    database(`delete from app_private.recovery_attempt_window
      where scope = 'ip' and identifier_hash = extensions.digest(host('${address}'::inet), 'sha256')`);
  }
}
