import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { isAuthWeakPasswordError } from "@supabase/supabase-js";
import {
  recoverPassword,
  type RecoveryReservation,
} from "@/features/auth/recovery";
import {
  createPrivateClient,
  privateResponse,
  readPrivateInput,
} from "@/features/auth/server/http";

function clientAddress(request: Request): string | null {
  if (process.env.VERCEL === "1") {
    const address = request.headers.get("x-forwarded-for");
    return address && isIP(address) ? address : null;
  }
  return process.env.NODE_ENV === "development" ? "127.0.0.1" : null;
}

function normalizeInput(
  value: unknown,
): { email: string; code: string } | null {
  if (!value || typeof value !== "object") return null;
  if (!("email" in value) || !("code" in value)) return null;
  if (typeof value.email !== "string" || typeof value.code !== "string") {
    return null;
  }
  const email = value.email.trim().toLowerCase();
  const code = value.code.trim().toLowerCase();
  if (
    email.length > 320 ||
    !/^[^\s@]+@[^\s@]+$/.test(email) ||
    !/^[0-9a-f]{32}$/.test(code)
  ) {
    return null;
  }
  return { email, code };
}

function parseReservation(
  value: unknown,
  expectedOperationId: string,
): RecoveryReservation {
  if (!value || typeof value !== "object" || !("status" in value)) {
    throw new Error("Invalid recovery reservation response.");
  }
  if (
    value.status === "rejected" ||
    value.status === "rate_limited" ||
    value.status === "pending"
  ) {
    return { status: value.status };
  }
  if (
    value.status !== "reserved" ||
    !("user_id" in value) ||
    typeof value.user_id !== "string" ||
    !/^[0-9a-f-]{36}$/.test(value.user_id) ||
    !("operation_id" in value) ||
    value.operation_id !== expectedOperationId ||
    !("temporary_password" in value) ||
    typeof value.temporary_password !== "string" ||
    !/^[0-9a-f]{48}$/.test(value.temporary_password)
  ) {
    throw new Error("Invalid recovery reservation response.");
  }
  return {
    status: "reserved",
    userId: value.user_id,
    operationId: value.operation_id,
    temporaryPassword: value.temporary_password,
  };
}

export async function POST(request: Request) {
  if (process.env.ENABLE_PASSWORD_RECOVERY === "false") {
    return privateResponse("unavailable", 503);
  }
  const address = clientAddress(request);
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!address || !url || !serviceKey) {
    console.error("Password recovery is not configured.");
    return privateResponse("unavailable", 503);
  }
  try {
    const input = normalizeInput(await readPrivateInput(request));
    if (!input) return privateResponse("rejected", 400);

    const supabase = createPrivateClient(url, serviceKey);
    const operationId = randomUUID();
    const result = await recoverPassword({
      async reserve() {
        const { data, error } = await supabase.rpc(
          "reserve_password_recovery",
          {
            account_email: input.email,
            code_hash: createHash("sha256").update(input.code).digest("hex"),
            client_ip: address,
            operation_id: operationId,
          },
        );
        if (error) throw new Error("Recovery reservation failed.");
        return parseReservation(data, operationId);
      },
      async updatePassword(userId, temporaryPassword) {
        try {
          const { error } = await supabase.auth.admin.updateUserById(userId, {
            password: temporaryPassword,
          });
          if (!error) return "confirmed";
          if (
            isAuthWeakPasswordError(error) &&
            (error.status === 400 || error.status === 422)
          ) {
            return "rejected";
          }
        } catch {
          console.error("Password recovery Auth request failed.");
        }
        console.error("Password recovery Auth outcome is unknown.");
        return "unknown";
      },
      async finish(userId, reservedOperationId) {
        const { error } = await supabase.rpc("finish_password_recovery", {
          account_id: userId,
          operation_id: reservedOperationId,
        });
        if (error) throw new Error("Recovery completion failed.");
      },
    });
    switch (result.status) {
      case "completed":
        return privateResponse("completed", 200, {
          temporaryPassword: result.temporaryPassword,
        });
      case "rejected":
        return privateResponse("rejected", 400);
      case "rate_limited":
        return privateResponse("rate_limited", 429);
      case "pending":
        return privateResponse("pending", 503);
      case "unavailable":
        console.error("Password recovery was rejected by Auth.");
        return privateResponse("unavailable", 503);
    }
  } catch {
    console.error("Password recovery could not be completed.");
    return privateResponse("unavailable", 503);
  }
}
