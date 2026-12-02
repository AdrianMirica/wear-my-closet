import "server-only";

import { randomUUID } from "node:crypto";
import {
  createPrivateClient,
  privateFetch,
  privateResponse,
  readPrivateInput,
  verifiedRequestIdentity,
} from "@/features/auth/server/http";

function passwordInput(value: unknown): {
  currentPassword: string;
  newPassword: string;
  mode: "required" | "settings";
} | null {
  if (!value || typeof value !== "object") return null;
  if (
    !("currentPassword" in value) ||
    !("newPassword" in value) ||
    !("confirmPassword" in value) ||
    typeof value.currentPassword !== "string" ||
    typeof value.newPassword !== "string" ||
    typeof value.confirmPassword !== "string" ||
    ("mode" in value &&
      value.mode !== "required" &&
      value.mode !== "settings") ||
    !value.currentPassword ||
    [...value.newPassword].length < 8 ||
    value.newPassword !== value.confirmPassword
  ) {
    return null;
  }
  return {
    currentPassword: value.currentPassword,
    newPassword: value.newPassword,
    mode:
      "mode" in value && value.mode === "settings" ? "settings" : "required",
  };
}

async function updatePassword(
  url: string,
  key: string,
  token: string,
  userId: string,
  input: { currentPassword: string; newPassword: string },
): Promise<"confirmed" | "rejected" | "unknown"> {
  try {
    const result = await privateFetch(`${url}/auth/v1/user`, {
      method: "PUT",
      headers: {
        apikey: key,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "X-Supabase-Api-Version": "2024-01-01",
      },
      body: JSON.stringify({
        current_password: input.currentPassword,
        password: input.newPassword,
      }),
    });
    const body: unknown = await result.json();
    if (result.ok) {
      if (
        body &&
        typeof body === "object" &&
        "id" in body &&
        body.id === userId
      ) {
        return "confirmed";
      }
      return "unknown";
    }
    if (
      (result.status === 400 || result.status === 422) &&
      body &&
      typeof body === "object" &&
      "code" in body &&
      (body.code === "current_password_invalid" ||
        body.code === "weak_password" ||
        body.code === "same_password")
    ) {
      return "rejected";
    }
  } catch {
    console.error("Required password change Auth request failed.");
  }
  return "unknown";
}

export async function POST(request: Request) {
  if (process.env.ENABLE_PASSWORD_RECOVERY === "false") {
    return privateResponse("unavailable", 503);
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !publishableKey || !serviceKey) {
    console.error("Required password change is not configured.");
    return privateResponse("unavailable", 503);
  }
  if (!/^Bearer [^\s]+$/i.test(request.headers.get("authorization") ?? "")) {
    return privateResponse("unauthorized", 401);
  }
  try {
    const input = passwordInput(await readPrivateInput(request));
    if (!input) return privateResponse("rejected", 400);

    const identity = await verifiedRequestIdentity(
      request,
      url,
      publishableKey,
    );
    if (!identity) return privateResponse("unauthorized", 401);
    const { userId, sessionId, token } = identity;
    const operationId = randomUUID();
    const admin = createPrivateClient(url, serviceKey);
    const reservation = await admin.rpc(
      input.mode === "settings"
        ? "reserve_settings_password_change"
        : "reserve_required_password_change",
      {
        account_id: userId,
        session_id: sessionId,
        operation_id: operationId,
      },
    );
    if (reservation.error) {
      if (reservation.error.code === "42501") {
        return privateResponse("unavailable", 403);
      }
      throw new Error("Password change reservation failed.");
    }

    const outcome = await updatePassword(
      url,
      publishableKey,
      token,
      userId,
      input,
    );
    if (outcome === "unknown") {
      console.error("Required password change Auth outcome is unknown.");
      return privateResponse("pending", 503);
    }
    if (outcome === "rejected") {
      const cancelled = await admin.rpc(
        input.mode === "settings"
          ? "cancel_settings_password_change"
          : "cancel_required_password_change",
        {
          account_id: userId,
          operation_id: operationId,
        },
      );
      if (cancelled.error)
        throw new Error("Password change cancellation failed.");
      return privateResponse("rejected", 400);
    }

    const finished = await admin.rpc("finish_required_password_change", {
      account_id: userId,
      operation_id: operationId,
    });
    if (
      finished.error ||
      typeof finished.data !== "string" ||
      !/^[0-9a-f]{32}$/.test(finished.data)
    ) {
      throw new Error("Password change completion failed.");
    }
    return privateResponse("completed", 200, { recoveryCode: finished.data });
  } catch {
    console.error("Required password change could not be completed.");
    return privateResponse("unavailable", 503);
  }
}
