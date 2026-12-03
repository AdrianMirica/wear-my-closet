import "server-only";

import { createClient } from "@supabase/supabase-js";
import {
  BackgroundRemovalError,
  removeImageBackground,
} from "@/features/wardrobe/background-removal";
import {
  privateResponse,
  verifiedRequestIdentity,
} from "@/features/auth/server/http";

const maxRequestBytes = 4 * 1024 * 1024;
const maxResponseBytes = maxRequestBytes - 1024;

type ReadImageResult =
  { ok: true; bytes: Uint8Array } | { ok: false; status: number; code: string };

async function readImage(request: Request): Promise<ReadImageResult> {
  if (request.headers.get("content-type")?.toLowerCase() !== "image/webp") {
    return { ok: false, status: 415, code: "unsupported-type" };
  }
  const contentEncoding = request.headers.get("content-encoding");
  if (contentEncoding && contentEncoding.toLowerCase() !== "identity") {
    return { ok: false, status: 415, code: "unsupported-encoding" };
  }
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    const length = Number(contentLength);
    if (!Number.isSafeInteger(length) || length < 0) {
      return { ok: false, status: 400, code: "invalid-request" };
    }
    if (length > maxRequestBytes) {
      return { ok: false, status: 413, code: "input-too-large" };
    }
  }
  if (!request.body) {
    return { ok: false, status: 400, code: "invalid-request" };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > maxRequestBytes) {
      await reader.cancel();
      return { ok: false, status: 413, code: "input-too-large" };
    }
    chunks.push(value);
  }
  if (contentLength !== null && length !== Number(contentLength)) {
    return { ok: false, status: 400, code: "invalid-request" };
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, bytes };
}

function outputResponse(
  result: Awaited<ReturnType<typeof removeImageBackground>>,
) {
  const body = new FormData();
  body.set(
    "image",
    new Blob([new Uint8Array(result.image)], { type: "image/webp" }),
  );
  body.set(
    "thumbnail",
    new Blob([new Uint8Array(result.thumbnail)], { type: "image/webp" }),
  );
  body.set("width", String(result.width));
  body.set("height", String(result.height));
  body.set("thumbnailWidth", String(result.thumbnailWidth));
  body.set("thumbnailHeight", String(result.thumbnailHeight));
  body.set("colors", JSON.stringify(result.colors));
  return new Response(body, {
    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function POST(request: Request) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) {
    console.error("Image processing is not configured.");
    return privateResponse("unavailable", 503);
  }

  let identity: Awaited<ReturnType<typeof verifiedRequestIdentity>>;
  try {
    identity = await verifiedRequestIdentity(request, url, key);
  } catch {
    console.error("Image processing could not verify the account session.");
    return privateResponse("unavailable", 503);
  }
  if (!identity) return privateResponse("unauthorized", 401);

  let input: ReadImageResult;
  try {
    input = await readImage(request);
  } catch {
    return privateResponse("invalid-request", 400);
  }
  if (!input.ok) return privateResponse(input.code, input.status);

  try {
    const supabase = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: `Bearer ${identity.token}` } },
    });
    const { data: allowed, error } = await supabase
      .rpc("consume_image_processing_quota")
      .abortSignal(AbortSignal.timeout(8000));
    if (error) {
      if (error.code === "42501") return privateResponse("unavailable", 403);
      console.error("Image processing quota could not be checked.");
      return privateResponse("unavailable", 503);
    }
    if (allowed !== true) return privateResponse("rate-limited", 429);

    const result = await removeImageBackground(Buffer.from(input.bytes));
    if (
      result.image.byteLength + result.thumbnail.byteLength >
      maxResponseBytes
    ) {
      return privateResponse("output-too-large", 413);
    }
    return outputResponse(result);
  } catch (error) {
    if (error instanceof BackgroundRemovalError) {
      const status = error.code === "no-subject" ? 422 : 400;
      return privateResponse(error.code, status);
    }
    console.error(
      "Image processing failed.",
      error instanceof Error ? error.message : "Unknown error",
    );
    return privateResponse("unavailable", 503);
  }
}
