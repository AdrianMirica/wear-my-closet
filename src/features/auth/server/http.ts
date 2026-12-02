import "server-only";

import { createClient } from "@supabase/supabase-js";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function privateResponse(
  status: string,
  httpStatus: number,
  extra?: object,
) {
  return Response.json(
    { status, ...extra },
    {
      status: httpStatus,
      headers: {
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    },
  );
}

export async function readPrivateInput(request: Request): Promise<unknown> {
  if (!request.body) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > 2048) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError) return null;
    throw error;
  }
}

export function privateFetch(
  resource: RequestInfo | URL,
  options?: RequestInit,
) {
  const timeout = AbortSignal.timeout(8000);
  const signal = options?.signal
    ? AbortSignal.any([options.signal, timeout])
    : timeout;
  return fetch(resource, { ...options, signal, cache: "no-store" });
}

export function createPrivateClient(url: string, key: string) {
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: privateFetch },
  });
}

export async function verifiedRequestIdentity(
  request: Request,
  url: string,
  key: string,
) {
  const token = request.headers
    .get("authorization")
    ?.match(/^Bearer ([^\s]+)$/i)?.[1];
  if (!token) return null;
  const { data, error } = await createPrivateClient(url, key).auth.getClaims(
    token,
  );
  if (
    error ||
    !data ||
    typeof data.claims.sub !== "string" ||
    !uuid.test(data.claims.sub) ||
    typeof data.claims.session_id !== "string" ||
    !uuid.test(data.claims.session_id)
  ) {
    return null;
  }
  return { token, userId: data.claims.sub, sessionId: data.claims.session_id };
}

export async function verifyCurrentPassword(
  url: string,
  key: string,
  admin: ReturnType<typeof createPrivateClient>,
  userId: string,
  password: string,
) {
  const { data: user, error: userError } =
    await admin.auth.admin.getUserById(userId);
  if (userError || !user.user.email) {
    throw new Error("Account identity could not be loaded.");
  }
  const client = createPrivateClient(url, key);
  const { data, error } = await client.auth.signInWithPassword({
    email: user.user.email,
    password,
  });
  if (error) {
    if (error.code === "invalid_credentials") return false;
    throw new Error("Account reauthentication failed.");
  }
  if (!data.session) {
    throw new Error("Account reauthentication returned an invalid session.");
  }
  const signedOut = await client.auth.signOut({ scope: "local" });
  if (signedOut.error)
    throw new Error("Reauthentication session cleanup failed.");
  if (data.user.id !== userId) {
    throw new Error("Account reauthentication returned an invalid identity.");
  }
  return true;
}
