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
const accountHashes = [];
const testIp = `2001:db8:${Array.from({ length: 6 }, () =>
  randomBytes(2).toString("hex"),
).join(":")}`;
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

async function createRestrictedUser() {
  const email = `change-${randomBytes(12).toString("hex")}@example.com`;
  const password = randomBytes(24).toString("base64url");
  accountHashes.push(digest(email));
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
  const login = await user.auth.signInWithPassword({ email, password });
  if (login.error) throw login.error;
  const generated = await user.rpc("create_recovery_setup_code");
  if (generated.error) throw generated.error;
  const confirmed = await user.rpc("confirm_recovery_setup_code", {
    code: generated.data,
  });
  if (confirmed.error) throw confirmed.error;
  assert.equal((await user.rpc("get_account_access_state")).data, "ready");
  const profile = await user
    .from("profile")
    .insert({ id, display_name: "Test" });
  if (profile.error) throw profile.error;

  const reservation = await rpc("reserve_password_recovery", {
    account_email: email,
    code_hash: digest(generated.data),
    client_ip: testIp,
    operation_id: randomUUID(),
  });
  assert.equal(reservation.status, 200);
  const recovery = await reservation.json();
  assert.equal(recovery.status, "reserved");
  const changed = await admin.auth.admin.updateUserById(id, {
    password: recovery.temporary_password,
  });
  if (changed.error) throw changed.error;
  assert.equal(
    (
      await rpc("finish_password_recovery", {
        account_id: id,
        operation_id: recovery.operation_id,
      })
    ).status,
    204,
  );
  const temporary = client();
  const temporaryLogin = await temporary.auth.signInWithPassword({
    email,
    password: recovery.temporary_password,
  });
  if (temporaryLogin.error) throw temporaryLogin.error;
  assert.equal(
    (await temporary.rpc("get_account_access_state")).data,
    "change_required",
  );
  const token = temporaryLogin.data.session.access_token;
  const sessionId = JSON.parse(
    Buffer.from(token.split(".")[1], "base64url").toString(),
  ).session_id;
  assert.match(sessionId, /^[0-9a-f-]{36}$/);
  return {
    id,
    email,
    code: generated.data,
    temporary,
    token,
    sessionId,
    recovery,
  };
}

async function reserveChange(user, operationId = randomUUID()) {
  const response = await rpc("reserve_required_password_change", {
    account_id: user.id,
    session_id: user.sessionId,
    operation_id: operationId,
  });
  return { response, operationId };
}

async function finishChange(user, operationId) {
  return rpc("finish_required_password_change", {
    account_id: user.id,
    operation_id: operationId,
  });
}

try {
  const alice = await createRestrictedUser();
  const candidate = randomBytes(24).toString("base64url");
  const directPassword = randomBytes(24).toString("base64url");
  const metadataUpdate = await alice.temporary.auth.updateUser({
    data: { synthetic: true },
  });
  if (metadataUpdate.error) throw metadataUpdate.error;
  const directUpdate = await alice.temporary.auth.updateUser({
    current_password: alice.recovery.temporary_password,
    password: directPassword,
  });
  if (directUpdate.error) throw directUpdate.error;
  assert.equal((await alice.temporary.from("profile").select()).data.length, 0);
  assert.equal(
    (await alice.temporary.rpc("get_account_access_state")).data,
    "change_required",
  );
  const directReservation = {
    account_id: alice.id,
    session_id: alice.sessionId,
    operation_id: randomUUID(),
  };
  assert.equal(
    (
      await rpc(
        "reserve_required_password_change",
        directReservation,
        key,
        alice.token,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await rpc("reserve_required_password_change", {
        ...directReservation,
        session_id: randomUUID(),
      })
    ).status,
    403,
  );
  const candidates = await Promise.all([
    reserveChange(alice),
    reserveChange(alice),
  ]);
  assert.deepEqual(
    candidates.map(({ response }) => response.status).sort(),
    [204, 403],
  );
  const active = candidates.find(({ response }) => response.status === 204);
  assert.equal(
    (await alice.temporary.rpc("get_account_access_state")).data,
    "pending",
  );
  assert.equal((await finishChange(alice, randomUUID())).status, 400);
  const wrongPassword = await alice.temporary.auth.updateUser({
    current_password: "wrong-current-password",
    password: candidate,
  });
  assert.equal(wrongPassword.error?.code, "current_password_invalid");
  assert.equal(
    (
      await rpc("cancel_required_password_change", {
        account_id: alice.id,
        operation_id: active.operationId,
      })
    ).status,
    204,
  );
  assert.equal((await alice.temporary.from("profile").select()).data.length, 0);

  const change = await reserveChange(alice);
  assert.equal(change.response.status, 204);
  const updated = await alice.temporary.auth.updateUser({
    current_password: directPassword,
    password: candidate,
  });
  if (updated.error) throw updated.error;
  const finished = await finishChange(alice, change.operationId);
  assert.equal(finished.status, 200);
  assert.equal(finished.headers.get("cache-control"), "no-store");
  const newCode = await finished.json();
  assert.match(newCode, /^[0-9a-f]{32}$/);
  assert.ok(
    (
      await alice.temporary.rpc("confirm_recovery_setup_code", {
        code: newCode,
      })
    ).error,
  );
  const oldRecovery = await rpc("reserve_password_recovery", {
    account_email: alice.email,
    code_hash: digest(alice.code),
    client_ip: testIp,
    operation_id: randomUUID(),
  });
  assert.equal((await oldRecovery.json()).status, "rejected");
  assert.equal((await alice.temporary.from("profile").select()).data.length, 0);

  const user = client();
  const login = await user.auth.signInWithPassword({
    email: alice.email,
    password: candidate,
  });
  if (login.error) throw login.error;
  assert.equal(
    (await user.rpc("get_account_access_state")).data,
    "rotation_required",
  );
  assert.equal((await user.from("profile").select()).data.length, 0);
  const confirmed = await user.rpc("confirm_recovery_setup_code", {
    code: newCode,
  });
  if (confirmed.error) throw confirmed.error;
  assert.equal((await user.rpc("get_account_access_state")).data, "ready");
  assert.equal((await user.from("profile").select()).data.length, 1);
  assert.equal(
    database(`select not password_reset_required and recovery_confirmed
      and not recovery_rotation_pending from app_private.account_security
      where user_id = '${alice.id}'`),
    "t",
  );

  const bob = await createRestrictedUser();
  const bobPassword = randomBytes(24).toString("base64url");
  const bobChange = await reserveChange(bob);
  assert.equal(bobChange.response.status, 204);
  const bobUpdated = await bob.temporary.auth.updateUser({
    current_password: bob.recovery.temporary_password,
    password: bobPassword,
  });
  if (bobUpdated.error) throw bobUpdated.error;
  const lostResponse = await finishChange(bob, bobChange.operationId);
  assert.equal(lostResponse.status, 200);
  const lostCode = await lostResponse.json();
  const bobNewSession = client();
  const bobLogin = await bobNewSession.auth.signInWithPassword({
    email: bob.email,
    password: bobPassword,
  });
  if (bobLogin.error) throw bobLogin.error;
  const replacement = await bobNewSession.rpc("create_recovery_setup_code");
  if (replacement.error) throw replacement.error;
  assert.notEqual(replacement.data, lostCode);
  assert.ok(
    (await bobNewSession.rpc("confirm_recovery_setup_code", { code: lostCode }))
      .error,
  );
  const bobConfirmed = await bobNewSession.rpc("confirm_recovery_setup_code", {
    code: replacement.data,
  });
  if (bobConfirmed.error) throw bobConfirmed.error;
  assert.equal((await bobNewSession.from("profile").select()).data.length, 1);
  console.log("Required password change and code rotation checks passed.");
} finally {
  for (const id of userIds) {
    const deleted = await admin.auth.admin.deleteUser(id);
    if (deleted.error) throw deleted.error;
  }
  for (const hash of accountHashes) {
    database(`delete from app_private.recovery_attempt_window
      where scope = 'account' and identifier_hash = decode('${hash}', 'hex')`);
  }
  assert.match(testIp, /^[0-9a-f:]+$/);
  database(`delete from app_private.recovery_attempt_window
    where scope = 'ip' and identifier_hash = extensions.digest(host('${testIp}'::inet), 'sha256')`);
}
