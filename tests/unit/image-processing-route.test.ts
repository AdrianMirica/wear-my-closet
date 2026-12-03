import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  identity: vi.fn(),
  quota: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ rpc: () => ({ abortSignal: mocks.quota }) }),
}));
vi.mock("@/features/auth/server/http", () => ({
  privateResponse: (status: string, httpStatus: number) =>
    Response.json(
      { status },
      {
        status: httpStatus,
        headers: {
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      },
    ),
  verifiedRequestIdentity: mocks.identity,
}));

import { POST } from "@/app/api/items/process/route";

async function syntheticGarment() {
  return sharp({
    create: {
      width: 320,
      height: 400,
      channels: 3,
      background: { r: 244, g: 242, b: 238 },
    },
  })
    .composite([
      {
        input: {
          create: {
            width: 180,
            height: 280,
            channels: 3,
            background: { r: 38, g: 54, b: 85 },
          },
        },
        left: 70,
        top: 60,
      },
    ])
    .webp()
    .toBuffer();
}

function request(body: BodyInit, contentType = "image/webp") {
  return new Request("http://localhost/api/items/process", {
    method: "POST",
    headers: {
      Authorization: "Bearer test-token",
      "Content-Type": contentType,
    },
    body,
  });
}

// ONNX model loading and inference can be slow on shared CI runners.
describe("POST /api/items/process", { timeout: 30_000 }, () => {
  beforeEach(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:54321";
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "test-key";
    mocks.identity.mockReset().mockResolvedValue({
      token: "test-token",
      userId: "5d4cb67d-2690-4b79-bc3d-a6aa30146af0",
      sessionId: "f54ef2e3-7d7f-4f3d-af8b-1f54f4aa0d06",
    });
    mocks.quota.mockReset().mockResolvedValue({ data: true, error: null });
  });

  it("requires a verified account and applies the per-user quota", async () => {
    mocks.identity.mockResolvedValueOnce(null);
    const unauthenticated = await POST(request(new Uint8Array()));
    expect(unauthenticated.status).toBe(401);
    expect(mocks.quota).not.toHaveBeenCalled();

    mocks.quota.mockResolvedValueOnce({ data: false, error: null });
    const limited = await POST(request(new Uint8Array()));
    expect(limited.status).toBe(429);
  });

  it("rejects unsupported content and oversized bodies before inference", async () => {
    const unsupported = await POST(request(new Uint8Array(), "image/png"));
    expect(unsupported.status).toBe(415);
    expect(mocks.quota).not.toHaveBeenCalled();

    const oversized = await POST(request(new Uint8Array(4 * 1024 * 1024 + 1)));
    expect(oversized.status).toBe(413);
    expect(mocks.quota).not.toHaveBeenCalled();
  });

  it("returns transparent cutout, thumbnail and garment colors", async () => {
    const response = await POST(
      request(new Uint8Array(await syntheticGarment())),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const form = await response.formData();
    const image = form.get("image");
    const thumbnail = form.get("thumbnail");
    expect(image).toBeInstanceOf(Blob);
    expect(thumbnail).toBeInstanceOf(Blob);
    if (!(image instanceof Blob) || !(thumbnail instanceof Blob)) {
      throw new Error("The image response is incomplete.");
    }
    const decoded = await sharp(Buffer.from(await image.arrayBuffer()))
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const cornerAlpha = decoded.data[3];
    const center =
      (Math.floor(decoded.info.height / 2) * decoded.info.width +
        Math.floor(decoded.info.width / 2)) *
      4;
    expect(cornerAlpha).toBeLessThan(32);
    expect(decoded.data[center + 3]).toBeGreaterThan(160);
    expect(JSON.parse(String(form.get("colors")))).not.toHaveLength(0);
    expect(Number(form.get("width"))).toBeLessThanOrEqual(1200);
    expect(Number(form.get("thumbnailWidth"))).toBeLessThanOrEqual(400);
  });
});
