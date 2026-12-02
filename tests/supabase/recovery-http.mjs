import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";
import http from "node:http";
import path from "node:path";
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
const appDir = process.env.SUPABASE_TEST_APP_DIR ?? process.cwd();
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
const digest = (value) => createHash("sha256").update(value).digest("hex");

async function createUser() {
  const email = `http-recovery-${randomBytes(12).toString("hex")}@example.com`;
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
  const signedIn = await user.auth.signInWithPassword({ email, password });
  if (signedIn.error) throw signedIn.error;
  const generated = await user.rpc("create_recovery_setup_code");
  if (generated.error) throw generated.error;
  const confirmed = await user.rpc("confirm_recovery_setup_code", {
    code: generated.data,
  });
  if (confirmed.error) throw confirmed.error;
  const profile = await user
    .from("profile")
    .insert({ id, display_name: "Test" });
  if (profile.error) throw profile.error;
  return { id, email, password, code: generated.data, user };
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

function close(server) {
  return new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
}

let authFailure;
let rotationFailure;
let deletionFailure;
let storageFailure;
let deletionBucket;
let deletionBucketCreated = false;
let deletionOperation;
const deletionObjects = [];
const proxy = http.createServer((request, response) => {
  const isAuthUpdate =
    request.method === "PUT" &&
    (request.url.startsWith("/auth/v1/admin/users/") ||
      request.url === "/auth/v1/user");
  const isRotation =
    request.method === "POST" &&
    request.url === "/rest/v1/rpc/rotate_recovery_code";
  const isDeletion =
    request.method === "DELETE" &&
    request.url.startsWith("/auth/v1/admin/users/");
  const isStorageDeletion =
    request.method === "DELETE" &&
    request.url.startsWith("/storage/v1/object/");
  const failure = isAuthUpdate
    ? authFailure
    : isRotation
      ? rotationFailure
      : isDeletion
        ? deletionFailure
        : isStorageDeletion
          ? storageFailure
          : undefined;
  if (failure && isAuthUpdate) authFailure = undefined;
  if (failure && isRotation) rotationFailure = undefined;
  if (failure && isDeletion) deletionFailure = undefined;
  if (failure && isStorageDeletion) storageFailure = undefined;

  if (failure === "rejected") {
    request.resume();
    response.writeHead(isStorageDeletion ? 500 : 422, {
      "Content-Type": "application/json",
    });
    response.end(
      JSON.stringify({
        error_code: "weak_password",
        message: "Synthetic validation failure",
      }),
    );
    return;
  }
  const target = new URL(request.url, url);
  const upstream = http.request(
    target,
    {
      method: request.method,
      headers: { ...request.headers, host: target.host },
    },
    (upstreamResponse) => {
      if (failure === "lost") {
        upstreamResponse.resume();
        upstreamResponse.on("end", () => response.socket.destroy());
        return;
      }
      response.writeHead(upstreamResponse.statusCode, upstreamResponse.headers);
      upstreamResponse.pipe(response);
    },
  );
  upstream.on("error", () => response.destroy());
  request.pipe(upstream);
});

let app;
let probeServer;
try {
  const proxyPort = await listen(proxy);
  probeServer = http.createServer();
  const appPort = await listen(probeServer);
  await close(probeServer);
  probeServer = undefined;
  app = spawn(
    process.execPath,
    [
      path.join(appDir, "node_modules/next/dist/bin/next"),
      "dev",
      "--hostname",
      "127.0.0.1",
      "--port",
      String(appPort),
    ],
    {
      cwd: appDir,
      env: {
        ...process.env,
        NODE_ENV: "development",
        VERCEL: "1",
        NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${proxyPort}`,
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: key,
        SUPABASE_SERVICE_ROLE_KEY: serviceKey,
        ENABLE_PASSWORD_RECOVERY: "true",
      },
      stdio: "ignore",
    },
  );

  const endpoint = `http://127.0.0.1:${appPort}/api/auth/recover`;
  let ready = false;
  for (let attempt = 0; attempt < 120; attempt++) {
    if (app.exitCode !== null) throw new Error("Isolated app failed to start.");
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "x-forwarded-for": testIp },
        body: "{}",
      });
      if (response.status === 400) {
        ready = true;
        break;
      }
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
    }
    await delay(500);
  }
  if (!ready)
    throw new Error("Isolated recovery endpoint did not become ready.");

  async function recover(email, code) {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-forwarded-for": testIp,
      },
      body: JSON.stringify({ email, code }),
    });
    assert.equal(response.headers.get("cache-control"), "no-store");
    return { status: response.status, body: await response.json() };
  }

  async function changePassword(
    token,
    currentPassword,
    newPassword,
    confirmPassword,
    mode = "required",
  ) {
    const response = await fetch(
      `http://127.0.0.1:${appPort}/api/auth/change-required-password`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          currentPassword,
          newPassword,
          confirmPassword,
          mode,
        }),
      },
    );
    assert.equal(response.headers.get("cache-control"), "no-store");
    return { status: response.status, body: await response.json() };
  }

  async function rotateCode(token, password) {
    const response = await fetch(
      `http://127.0.0.1:${appPort}/api/auth/rotate-recovery-code`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ password }),
      },
    );
    assert.equal(response.headers.get("cache-control"), "no-store");
    return { status: response.status, body: await response.json() };
  }

  async function deleteAccount(input, token) {
    const response = await fetch(
      `http://127.0.0.1:${appPort}/api/auth/delete-account`,
      {
        method: "POST",
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          "Content-Type": "application/json",
        },
        body: JSON.stringify(input),
      },
    );
    assert.equal(response.headers.get("cache-control"), "no-store");
    return { status: response.status, body: await response.json() };
  }

  const alice = await createUser();
  const invalid = await recover(alice.email, "0".repeat(32));
  const absentEmail = `missing-${randomBytes(12).toString("hex")}@example.com`;
  accountHashes.push(digest(absentEmail));
  const missing = await recover(absentEmail, "0".repeat(32));
  assert.deepEqual(invalid, missing);
  assert.equal(invalid.status, 400);
  const first = await recover(alice.email, alice.code);
  assert.equal(first.status, 200);
  assert.match(first.body.temporaryPassword, /^[0-9a-f]{48}$/);
  const second = await recover(alice.email, alice.code);
  assert.equal(second.status, 200);
  assert.notEqual(first.body.temporaryPassword, second.body.temporaryPassword);
  const oldLogin = await client().auth.signInWithPassword({
    email: alice.email,
    password: first.body.temporaryPassword,
  });
  assert.equal(oldLogin.error?.code, "invalid_credentials");
  const newLogin = await client().auth.signInWithPassword({
    email: alice.email,
    password: second.body.temporaryPassword,
  });
  if (newLogin.error) throw newLogin.error;
  assert.deepEqual((await alice.user.from("profile").select()).data, []);
  const token = newLogin.data.session.access_token;
  const newPassword = randomBytes(24).toString("base64url");
  assert.equal(
    (
      await changePassword(
        token,
        second.body.temporaryPassword,
        newPassword,
        "mismatch",
      )
    ).status,
    400,
  );
  assert.equal(
    (await changePassword(token, "incorrect", newPassword, newPassword)).status,
    400,
  );
  const changedPassword = await changePassword(
    token,
    second.body.temporaryPassword,
    newPassword,
    newPassword,
  );
  assert.equal(changedPassword.status, 200);
  assert.match(changedPassword.body.recoveryCode, /^[0-9a-f]{32}$/);
  const aliceNewSession = client();
  const changedLogin = await aliceNewSession.auth.signInWithPassword({
    email: alice.email,
    password: newPassword,
  });
  if (changedLogin.error) throw changedLogin.error;
  assert.deepEqual((await aliceNewSession.from("profile").select()).data, []);
  const codeConfirmed = await aliceNewSession.rpc(
    "confirm_recovery_setup_code",
    {
      code: changedPassword.body.recoveryCode,
    },
  );
  if (codeConfirmed.error) throw codeConfirmed.error;
  assert.equal((await aliceNewSession.from("profile").select()).data.length, 1);
  const settingsToken = changedLogin.data.session.access_token;
  const settingsPassword = randomBytes(24).toString("base64url");
  assert.equal(
    (
      await changePassword(
        settingsToken,
        "incorrect",
        settingsPassword,
        settingsPassword,
        "settings",
      )
    ).status,
    400,
  );
  assert.equal(
    (await aliceNewSession.rpc("get_account_access_state")).data,
    "ready",
  );
  const settingsChanged = await changePassword(
    settingsToken,
    newPassword,
    settingsPassword,
    settingsPassword,
    "settings",
  );
  assert.equal(settingsChanged.status, 200);
  assert.match(settingsChanged.body.recoveryCode, /^[0-9a-f]{32}$/);
  assert.notEqual(
    settingsChanged.body.recoveryCode,
    changedPassword.body.recoveryCode,
  );
  assert.deepEqual((await aliceNewSession.from("profile").select()).data, []);
  const settingsSession = client();
  const settingsLogin = await settingsSession.auth.signInWithPassword({
    email: alice.email,
    password: settingsPassword,
  });
  if (settingsLogin.error) throw settingsLogin.error;
  assert.equal(
    (await settingsSession.rpc("get_account_access_state")).data,
    "rotation_required",
  );
  const settingsConfirmed = await settingsSession.rpc(
    "confirm_recovery_setup_code",
    {
      code: settingsChanged.body.recoveryCode,
    },
  );
  if (settingsConfirmed.error) throw settingsConfirmed.error;
  assert.equal((await settingsSession.from("profile").select()).data.length, 1);
  assert.equal(
    (await recover(alice.email, changedPassword.body.recoveryCode)).status,
    400,
  );
  const activeSessions = database(
    `select count(*) from auth.sessions where user_id = '${alice.id}'`,
  );
  const rotateToken = settingsLogin.data.session.access_token;
  const directRotation = await fetch(
    `${url}/rest/v1/rpc/rotate_recovery_code`,
    {
      method: "POST",
      headers: {
        apikey: key,
        Authorization: `Bearer ${rotateToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        account_id: alice.id,
        session_id: randomBytes(16).toString("hex"),
      }),
    },
  );
  assert.equal(directRotation.status, 403);
  assert.equal((await rotateCode(rotateToken, "incorrect")).status, 400);
  assert.equal(
    (await settingsSession.rpc("get_account_access_state")).data,
    "ready",
  );
  const rotated = await rotateCode(rotateToken, settingsPassword);
  assert.equal(rotated.status, 200);
  assert.match(rotated.body.recoveryCode, /^[0-9a-f]{32}$/);
  assert.notEqual(rotated.body.recoveryCode, settingsChanged.body.recoveryCode);
  assert.equal(
    database(
      `select count(*) from auth.sessions where user_id = '${alice.id}'`,
    ),
    activeSessions,
  );
  assert.equal(
    (await settingsSession.rpc("get_account_access_state")).data,
    "rotation_required",
  );
  assert.deepEqual((await settingsSession.from("profile").select()).data, []);
  const rotatedConfirmed = await settingsSession.rpc(
    "confirm_recovery_setup_code",
    {
      code: rotated.body.recoveryCode,
    },
  );
  if (rotatedConfirmed.error) throw rotatedConfirmed.error;
  assert.equal((await settingsSession.from("profile").select()).data.length, 1);
  assert.equal(
    (await recover(alice.email, settingsChanged.body.recoveryCode)).status,
    400,
  );

  const interruptedRotation = await createUser();
  const interruptedSession = await interruptedRotation.user.auth.getSession();
  rotationFailure = "lost";
  assert.deepEqual(
    await rotateCode(
      interruptedSession.data.session.access_token,
      interruptedRotation.password,
    ),
    { status: 503, body: { status: "unavailable" } },
  );
  assert.equal(
    (await interruptedRotation.user.rpc("get_account_access_state")).data,
    "rotation_required",
  );
  assert.deepEqual(
    (await interruptedRotation.user.from("profile").select()).data,
    [],
  );
  const replacement = await interruptedRotation.user.rpc(
    "create_recovery_setup_code",
  );
  if (replacement.error) throw replacement.error;
  const replacementConfirmed = await interruptedRotation.user.rpc(
    "confirm_recovery_setup_code",
    { code: replacement.data },
  );
  if (replacementConfirmed.error) throw replacementConfirmed.error;
  assert.equal(
    (await interruptedRotation.user.from("profile").select()).data.length,
    1,
  );

  const bob = await createUser();
  authFailure = "lost";
  const uncertain = await recover(bob.email, bob.code);
  assert.deepEqual(uncertain, { status: 503, body: { status: "pending" } });
  assert.equal(
    database(`select password_reset_required and recovery_operation_id is not null
      from app_private.account_security where user_id = '${bob.id}'`),
    "t",
  );
  assert.deepEqual(await recover(bob.email, bob.code), uncertain);
  const bobOldLogin = await client().auth.signInWithPassword({
    email: bob.email,
    password: bob.password,
  });
  assert.equal(bobOldLogin.error?.code, "invalid_credentials");

  const carol = await createUser();
  authFailure = "rejected";
  assert.deepEqual(await recover(carol.email, carol.code), {
    status: 503,
    body: { status: "unavailable" },
  });
  assert.equal(
    database(`select password_reset_required and recovery_operation_id is null
      from app_private.account_security where user_id = '${carol.id}'`),
    "t",
  );
  assert.equal((await recover(carol.email, carol.code)).status, 200);

  const dave = await createUser();
  const daveRecovery = await recover(dave.email, dave.code);
  assert.equal(daveRecovery.status, 200);
  const daveLogin = await client().auth.signInWithPassword({
    email: dave.email,
    password: daveRecovery.body.temporaryPassword,
  });
  if (daveLogin.error) throw daveLogin.error;
  const daveNewPassword = randomBytes(24).toString("base64url");
  authFailure = "lost";
  assert.deepEqual(
    await changePassword(
      daveLogin.data.session.access_token,
      daveRecovery.body.temporaryPassword,
      daveNewPassword,
      daveNewPassword,
    ),
    { status: 503, body: { status: "pending" } },
  );
  assert.equal(
    database(`select password_reset_required and recovery_operation_kind = 'password_change'
      from app_private.account_security where user_id = '${dave.id}'`),
    "t",
  );
  const daveNewLogin = await client().auth.signInWithPassword({
    email: dave.email,
    password: daveNewPassword,
  });
  if (daveNewLogin.error) throw daveNewLogin.error;
  assert.deepEqual((await dave.user.from("profile").select()).data, []);

  const erin = await createUser();
  const erinSession = await erin.user.auth.getSession();
  const erinPassword = randomBytes(24).toString("base64url");
  authFailure = "lost";
  assert.deepEqual(
    await changePassword(
      erinSession.data.session.access_token,
      erin.password,
      erinPassword,
      erinPassword,
      "settings",
    ),
    { status: 503, body: { status: "pending" } },
  );
  assert.equal(
    database(`select password_reset_required and recovery_operation_kind = 'settings_password_change'
      from app_private.account_security where user_id = '${erin.id}'`),
    "t",
  );
  assert.deepEqual((await erin.user.from("profile").select()).data, []);

  const deleting = await createUser();
  const remainingUser = await createUser();
  const deletingSession = await deleting.user.auth.getSession();
  const deletionAccessToken = deletingSession.data.session.access_token;
  deletionBucket = `deletion-test-${randomBytes(8).toString("hex")}`;
  const createdBucket = await admin.storage.createBucket(deletionBucket, {
    public: false,
  });
  if (createdBucket.error) throw createdBucket.error;
  deletionBucketCreated = true;
  for (const user of [deleting, remainingUser]) {
    const name = `${user.id}/synthetic.txt`;
    const uploaded = await admin.storage
      .from(deletionBucket)
      .upload(name, Buffer.from("synthetic"), { contentType: "text/plain" });
    if (uploaded.error) throw uploaded.error;
    deletionObjects.push(name);
    database(`update storage.objects set owner_id = '${user.id}', owner = '${user.id}'
      where bucket_id = '${deletionBucket}' and name = '${name}'`);
  }
  const unownedName = `${deleting.id}/unowned.txt`;
  const unowned = await admin.storage
    .from(deletionBucket)
    .upload(unownedName, Buffer.from("synthetic"), {
      contentType: "text/plain",
    });
  if (unowned.error) throw unowned.error;
  deletionObjects.push(unownedName);
  const conflictName = `${deleting.id}/other-owner.txt`;
  const conflict = await admin.storage
    .from(deletionBucket)
    .upload(conflictName, Buffer.from("synthetic"), {
      contentType: "text/plain",
    });
  if (conflict.error) throw conflict.error;
  deletionObjects.push(conflictName);
  database(`update storage.objects set owner_id = '${remainingUser.id}', owner = '${remainingUser.id}'
    where bucket_id = '${deletionBucket}' and name = '${conflictName}'`);
  assert.equal(
    (
      await deleteAccount(
        { action: "prepare", password: "incorrect" },
        deletionAccessToken,
      )
    ).status,
    400,
  );
  assert.equal(
    (await deleting.user.rpc("get_account_access_state")).data,
    "ready",
  );
  const prepared = await deleteAccount(
    { action: "prepare", password: deleting.password },
    deletionAccessToken,
  );
  assert.equal(prepared.status, 200);
  assert.equal(prepared.body.status, "prepared");
  deletionOperation = JSON.parse(
    Buffer.from(prepared.body.token.split(".")[0], "base64url").toString(
      "utf8",
    ),
  ).operationId;
  assert.match(deletionOperation, /^[0-9a-f-]{36}$/);
  assert.equal(
    (await deleting.user.rpc("get_account_access_state")).data,
    "deletion_pending",
  );
  assert.deepEqual((await deleting.user.from("profile").select()).data, []);
  assert.equal(
    (await remainingUser.user.from("profile").select()).data.length,
    1,
  );
  assert.equal(
    (
      await deleteAccount({
        action: "execute",
        token: `${prepared.body.token}x`,
      })
    ).status,
    400,
  );
  const expiredPayload = Buffer.from(
    JSON.stringify({
      userId: deleting.id,
      operationId: deletionOperation,
      expiresAt: Date.now() - 1,
    }),
  ).toString("base64url");
  const expiredSignature = createHmac("sha256", serviceKey)
    .update(`account-deletion.v1.${expiredPayload}`)
    .digest("base64url");
  assert.deepEqual(
    await deleteAccount({
      action: "execute",
      token: `${expiredPayload}.${expiredSignature}`,
    }),
    { status: 410, body: { status: "expired" } },
  );
  assert.equal((await admin.auth.admin.getUserById(deleting.id)).error, null);
  assert.equal(
    (await deleteAccount({ action: "execute", token: prepared.body.token }))
      .status,
    503,
  );
  assert.equal(
    database(
      `select count(*) from storage.objects where bucket_id = '${deletionBucket}' and name = '${conflictName}'`,
    ),
    "1",
  );
  const removedConflict = await admin.storage
    .from(deletionBucket)
    .remove([conflictName]);
  if (removedConflict.error) throw removedConflict.error;
  storageFailure = "rejected";
  assert.equal(
    (await deleteAccount({ action: "execute", token: prepared.body.token }))
      .status,
    503,
  );
  assert.equal((await admin.auth.admin.getUserById(deleting.id)).error, null);
  deletionFailure = "lost";
  assert.equal(
    (await deleteAccount({ action: "execute", token: prepared.body.token }))
      .status,
    503,
  );
  assert.deepEqual(
    await deleteAccount({ action: "execute", token: prepared.body.token }),
    {
      status: 200,
      body: { status: "completed" },
    },
  );
  assert.equal(
    database(
      `select count(*) from storage.objects where bucket_id = '${deletionBucket}' and owner_id = '${deleting.id}'`,
    ),
    "0",
  );
  assert.equal(
    database(
      `select count(*) from storage.objects where bucket_id = '${deletionBucket}' and name = '${unownedName}'`,
    ),
    "0",
  );
  assert.equal(
    database(
      `select count(*) from storage.objects where bucket_id = '${deletionBucket}' and owner_id = '${remainingUser.id}'`,
    ),
    "1",
  );
  assert.equal(
    (await remainingUser.user.from("profile").select()).data.length,
    1,
  );

  const limitedEmail = `limited-${randomBytes(12).toString("hex")}@example.com`;
  accountHashes.push(digest(limitedEmail));
  for (let attempt = 0; attempt < 5; attempt++) {
    assert.equal((await recover(limitedEmail, "0".repeat(32))).status, 400);
  }
  assert.deepEqual(await recover(limitedEmail, "0".repeat(32)), {
    status: 429,
    body: { status: "rate_limited" },
  });
  const noTrustedIp = await fetch(endpoint, {
    method: "POST",
    headers: { "x-forwarded-for": "not-an-ip" },
    body: JSON.stringify({ email: alice.email, code: alice.code }),
  });
  assert.equal(noTrustedIp.status, 503);
  assert.equal(noTrustedIp.headers.get("cache-control"), "no-store");
  const oversized = await fetch(endpoint, {
    method: "POST",
    headers: { "x-forwarded-for": testIp },
    body: "x".repeat(2049),
  });
  assert.equal(oversized.status, 400);
  console.log("Recovery HTTP success, retry and Auth failure checks passed.");
} finally {
  if (app && app.exitCode === null) {
    const exited = new Promise((resolve) => app.once("exit", resolve));
    app.kill("SIGTERM");
    await exited;
  }
  if (probeServer) await close(probeServer);
  if (proxy.listening) await close(proxy);
  if (deletionBucketCreated) {
    const removed = await admin.storage
      .from(deletionBucket)
      .remove(deletionObjects);
    if (removed.error) throw removed.error;
    const deletedBucket = await admin.storage.deleteBucket(deletionBucket);
    if (deletedBucket.error) throw deletedBucket.error;
  }
  for (const id of userIds) {
    const deleted = await admin.auth.admin.deleteUser(id);
    if (deleted.error && deleted.error.status !== 404) throw deleted.error;
  }
  for (const hash of accountHashes) {
    database(`delete from app_private.recovery_attempt_window
      where scope = 'account' and identifier_hash = decode('${hash}', 'hex')`);
  }
  if (deletionOperation) {
    database(`delete from app_private.completed_deletions
      where operation_hash = extensions.digest('${deletionOperation}', 'sha256')`);
  }
  assert.match(testIp, /^[0-9a-f:]+$/);
  database(`delete from app_private.recovery_attempt_window
    where scope = 'ip' and identifier_hash = extensions.digest(host('${testIp}'::inet), 'sha256')`);
}
