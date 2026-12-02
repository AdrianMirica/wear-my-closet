import "server-only";

import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import {
  createPrivateClient,
  privateResponse,
  readPrivateInput,
  verifiedRequestIdentity,
  verifyCurrentPassword,
} from "@/features/auth/server/http";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function deletionToken(userId: string, operationId: string, key: string) {
  const payload = Buffer.from(
    JSON.stringify({
      userId,
      operationId,
      expiresAt: Date.now() + 24 * 60 * 60 * 1000,
    }),
  ).toString("base64url");
  const signature = createHmac("sha256", key)
    .update(`account-deletion.v1.${payload}`)
    .digest("base64url");
  return `${payload}.${signature}`;
}

function parseDeletionToken(token: string, key: string) {
  const parts = token.split(".");
  if (
    parts.length !== 2 ||
    !/^[A-Za-z0-9_-]+$/.test(parts[0]) ||
    !/^[A-Za-z0-9_-]{43}$/.test(parts[1])
  ) {
    return null;
  }
  const expected = createHmac("sha256", key)
    .update(`account-deletion.v1.${parts[0]}`)
    .digest();
  const supplied = Buffer.from(parts[1], "base64url");
  if (
    supplied.length !== expected.length ||
    !timingSafeEqual(supplied, expected)
  ) {
    return null;
  }
  try {
    const payload: unknown = JSON.parse(
      Buffer.from(parts[0], "base64url").toString("utf8"),
    );
    if (
      !payload ||
      typeof payload !== "object" ||
      !("userId" in payload) ||
      typeof payload.userId !== "string" ||
      !uuid.test(payload.userId) ||
      !("operationId" in payload) ||
      typeof payload.operationId !== "string" ||
      !uuid.test(payload.operationId) ||
      !("expiresAt" in payload) ||
      typeof payload.expiresAt !== "number" ||
      !Number.isSafeInteger(payload.expiresAt)
    ) {
      return null;
    }
    return {
      userId: payload.userId,
      operationId: payload.operationId,
      expired: payload.expiresAt <= Date.now(),
    };
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

function storageObjects(value: unknown) {
  if (!Array.isArray(value)) throw new Error("Invalid account object list.");
  const buckets = new Map<string, string[]>();
  for (const object of value) {
    if (
      !object ||
      typeof object !== "object" ||
      !("bucket_id" in object) ||
      typeof object.bucket_id !== "string" ||
      !("object_name" in object) ||
      typeof object.object_name !== "string"
    ) {
      throw new Error("Invalid account object.");
    }
    const names = buckets.get(object.bucket_id) ?? [];
    names.push(object.object_name);
    buckets.set(object.bucket_id, names);
  }
  return buckets;
}

export async function POST(request: Request) {
  if (process.env.ENABLE_PASSWORD_RECOVERY === "false") {
    return privateResponse("unavailable", 503);
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key || !serviceKey) {
    console.error("Account deletion is not configured.");
    return privateResponse("unavailable", 503);
  }

  try {
    const input = await readPrivateInput(request);
    if (!input || typeof input !== "object" || !("action" in input)) {
      return privateResponse("rejected", 400);
    }
    const admin = createPrivateClient(url, serviceKey);
    if (input.action === "prepare") {
      if (
        !("password" in input) ||
        typeof input.password !== "string" ||
        !input.password
      ) {
        return privateResponse("rejected", 400);
      }
      const identity = await verifiedRequestIdentity(request, url, key);
      if (!identity) return privateResponse("unauthorized", 401);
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
      const operationId = randomUUID();
      const prepared = await admin.rpc("prepare_account_deletion", {
        account_id: identity.userId,
        session_id: identity.sessionId,
        operation_id: operationId,
      });
      if (prepared.error?.code === "42501") {
        return privateResponse("unavailable", 403);
      }
      if (
        prepared.error ||
        typeof prepared.data !== "string" ||
        !uuid.test(prepared.data)
      )
        throw new Error("Account deletion preparation failed.");
      return privateResponse("prepared", 200, {
        token: deletionToken(identity.userId, prepared.data, serviceKey),
      });
    }
    if (
      input.action !== "execute" ||
      !("token" in input) ||
      typeof input.token !== "string"
    ) {
      return privateResponse("rejected", 400);
    }
    const operation = parseDeletionToken(input.token, serviceKey);
    if (!operation) return privateResponse("rejected", 400);
    if (operation.expired) return privateResponse("expired", 410);

    const identityMissing = (
      error: { status?: number; code?: string } | null,
    ) => error?.status === 404 && error.code === "user_not_found";
    const verifyCompleted = async () => {
      const verified = await admin.rpc("account_deletion_was_ready", {
        operation_id: operation.operationId,
      });
      if (verified.error || verified.data !== true) {
        throw new Error("Account deletion completion could not be verified.");
      }
      return privateResponse("completed", 200);
    };
    const unavailableOrCompleted = async () => {
      const current = await admin.auth.admin.getUserById(operation.userId);
      if (identityMissing(current.error)) return verifyCompleted();
      if (current.error)
        throw new Error("Account deletion identity lookup failed.");
      return privateResponse("unavailable", 403);
    };

    const existing = await admin.auth.admin.getUserById(operation.userId);
    if (identityMissing(existing.error)) {
      return await verifyCompleted();
    }
    if (existing.error || !existing.data.user) {
      throw new Error("Account deletion identity lookup failed.");
    }
    const list = () =>
      admin.rpc("account_deletion_objects", {
        account_id: operation.userId,
        operation_id: operation.operationId,
      });
    const objects = await list();
    if (objects.error?.code === "42501") return await unavailableOrCompleted();
    if (objects.error) throw new Error("Account object lookup failed.");
    for (const [bucket, names] of storageObjects(objects.data)) {
      for (let index = 0; index < names.length; index += 100) {
        const removed = await admin.storage
          .from(bucket)
          .remove(names.slice(index, index + 100));
        if (removed.error) throw new Error("Account object removal failed.");
      }
    }
    const remaining = await list();
    if (remaining.error?.code === "42501")
      return await unavailableOrCompleted();
    if (remaining.error || storageObjects(remaining.data).size !== 0) {
      throw new Error("Account object removal remains incomplete.");
    }
    const ready = await admin.rpc("mark_account_deletion_ready", {
      account_id: operation.userId,
      operation_id: operation.operationId,
    });
    if (ready.error?.code === "42501") return await unavailableOrCompleted();
    if (ready.error)
      throw new Error("Account deletion readiness check failed.");
    const deleted = await admin.auth.admin.deleteUser(operation.userId);
    if (identityMissing(deleted.error)) return await verifyCompleted();
    if (deleted.error) throw new Error("Account identity removal failed.");
    return privateResponse("completed", 200);
  } catch {
    console.error("Account deletion could not be completed.");
    return privateResponse("unavailable", 503);
  }
}
