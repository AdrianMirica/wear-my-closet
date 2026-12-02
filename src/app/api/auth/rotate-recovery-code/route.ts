import "server-only";

import {
  createPrivateClient,
  privateResponse,
  readPrivateInput,
  verifyCurrentPassword,
  verifiedRequestIdentity,
} from "@/features/auth/server/http";

export async function POST(request: Request) {
  if (process.env.ENABLE_PASSWORD_RECOVERY === "false") {
    return privateResponse("unavailable", 503);
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key || !serviceKey) {
    console.error("Recovery code rotation is not configured.");
    return privateResponse("unavailable", 503);
  }
  if (!/^Bearer [^\s]+$/i.test(request.headers.get("authorization") ?? "")) {
    return privateResponse("unauthorized", 401);
  }
  try {
    const input = await readPrivateInput(request);
    if (
      !input ||
      typeof input !== "object" ||
      !("password" in input) ||
      typeof input.password !== "string" ||
      !input.password
    ) {
      return privateResponse("rejected", 400);
    }
    const identity = await verifiedRequestIdentity(request, url, key);
    if (!identity) return privateResponse("unauthorized", 401);

    const admin = createPrivateClient(url, serviceKey);
    if (
      !(await verifyCurrentPassword(
        url,
        key,
        admin,
        identity.userId,
        input.password,
      ))
    ) {
      return privateResponse("rejected", 400);
    }

    const rotation = await admin.rpc("rotate_recovery_code", {
      account_id: identity.userId,
      session_id: identity.sessionId,
    });
    if (rotation.error?.code === "42501") {
      return privateResponse("unavailable", 403);
    }
    if (
      rotation.error ||
      typeof rotation.data !== "string" ||
      !/^[0-9a-f]{32}$/.test(rotation.data)
    ) {
      throw new Error("Recovery code rotation failed.");
    }
    return privateResponse("completed", 200, { recoveryCode: rotation.data });
  } catch {
    console.error("Recovery code rotation could not be completed.");
    return privateResponse("unavailable", 503);
  }
}
