import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

let input = "";
for await (const chunk of process.stdin) input += chunk;
const {
  API_URL: url,
  MAILPIT_URL: mailUrl,
  PUBLISHABLE_KEY: key,
  SERVICE_ROLE_KEY: serviceKey,
} = JSON.parse(input);
const projectId = process.env.SUPABASE_TEST_PROJECT_ID;
const signupEnabled = process.env.SUPABASE_TEST_SIGNUP_ENABLED === "true";
if (
  !url ||
  !mailUrl ||
  ![url, mailUrl].every((value) =>
    ["127.0.0.1", "localhost"].includes(new URL(value).hostname),
  ) ||
  !key ||
  !serviceKey ||
  !projectId ||
  !/^[a-z0-9][a-z0-9_-]*$/.test(projectId)
) {
  throw new Error(
    "Local Supabase status, mail collector and a valid test project ID are required.",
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
const user = client();
const localPart = `auth-test-${randomBytes(12).toString("hex")}`;
const email = `${localPart}@example.com`;
const password = randomBytes(6).toString("base64url");
const newPassword = randomBytes(24).toString("base64url");
let userId;

async function assertMailboxEmpty() {
  const response = await fetch(
    `${mailUrl}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`,
  );
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.total, 0);
}

try {
  assert.equal(
    database(`select has_function_privilege('supabase_auth_admin', 'public.hook_send_email(jsonb)', 'EXECUTE')
      and not has_function_privilege('anon', 'public.hook_send_email(jsonb)', 'EXECUTE')
      and not has_function_privilege('authenticated', 'public.hook_send_email(jsonb)', 'EXECUTE')
      and public.hook_send_email('{}'::jsonb) = '{}'::jsonb`),
    "t",
  );
  await assertMailboxEmpty();

  if (signupEnabled) {
    const shortSignup = await user.auth.signUp({ email, password: "abcd123" });
    assert.equal(shortSignup.error?.code, "weak_password");
    const signup = await user.auth.signUp({ email, password });
    if (signup.error) throw signup.error;
    userId = signup.data.user.id;
    assert.ok(signup.data.session);
    const unconfirmedProfile = await user
      .from("profile")
      .insert({ id: userId, display_name: "Unconfirmed" });
    assert.ok(unconfirmedProfile.error);
  } else {
    const signup = await user.auth.signUp({ email, password });
    assert.ok(signup.error);
    const created = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });
    if (created.error) throw created.error;
    userId = created.data.user.id;
    const signedIn = await user.auth.signInWithPassword({ email, password });
    if (signedIn.error) throw signedIn.error;
  }

  const directHook = await user.rpc("hook_send_email", { event: {} });
  assert.ok(directHook.error);
  const anonymousHook = await client().rpc("hook_send_email", { event: {} });
  assert.ok(anonymousHook.error);

  const withoutCurrent = await user.auth.updateUser({ password: newPassword });
  assert.ok(withoutCurrent.error);
  const wrongCurrent = await user.auth.updateUser({
    current_password: "incorrect-password",
    password: newPassword,
  });
  assert.ok(wrongCurrent.error);
  const shortPassword = await user.auth.updateUser({
    current_password: password,
    password: "abcd123",
  });
  assert.equal(shortPassword.error?.code, "weak_password");
  const updated = await user.auth.updateUser({
    current_password: password,
    password: newPassword,
  });
  if (updated.error) throw updated.error;
  const oldLogin = await client().auth.signInWithPassword({ email, password });
  assert.ok(oldLogin.error);
  const newLogin = await client().auth.signInWithPassword({
    email,
    password: newPassword,
  });
  if (newLogin.error) throw newLogin.error;
  const reset = await client().auth.resetPasswordForEmail(email);
  if (reset.error) throw reset.error;
  await new Promise((resolve) => setTimeout(resolve, 1000));
  await assertMailboxEmpty();
  console.log("Auth password settings and no-email hook checks passed.");
} finally {
  if (userId) {
    const deleted = await admin.auth.admin.deleteUser(userId);
    if (deleted.error) throw deleted.error;
  }
}
