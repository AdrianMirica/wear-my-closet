import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import {
  BackgroundRemovalError,
  removeImageBackground,
} from "@/features/wardrobe/background-removal";

vi.mock("server-only", () => ({}));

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

// ONNX model loading and inference can be slow on shared CI runners.
describe("server background removal", { timeout: 30_000 }, () => {
  it("returns a cropped transparent WebP and colors from the garment", async () => {
    const result = await removeImageBackground(await syntheticGarment());
    const decoded = await sharp(result.image)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    expect(result.width).toBeLessThanOrEqual(1200);
    expect(result.height).toBeLessThanOrEqual(1200);
    expect(result.thumbnailWidth).toBeLessThanOrEqual(400);
    expect(result.thumbnailHeight).toBeLessThanOrEqual(400);
    expect((await sharp(result.image).metadata()).format).toBe("webp");
    expect((await sharp(result.thumbnail).metadata()).format).toBe("webp");
    expect(decoded.data[3]).toBeLessThan(32);
    const center =
      (Math.floor(decoded.info.height / 2) * decoded.info.width +
        Math.floor(decoded.info.width / 2)) *
      4;
    expect(decoded.data[center + 3]).toBeGreaterThan(160);
    expect(result.colors?.length).toBeGreaterThan(0);
    expect(
      result.colors?.reduce((sum, color) => sum + color.percentage, 0),
    ).toBeCloseTo(100);
  });

  it("rejects malformed or non-WebP inputs", async () => {
    await expect(
      removeImageBackground(Buffer.from("not an image")),
    ).rejects.toMatchObject({
      code: "invalid-image",
    });

    const png = await sharp({
      create: {
        width: 20,
        height: 20,
        channels: 3,
        background: "#ffffff",
      },
    })
      .png()
      .toBuffer();
    await expect(removeImageBackground(png)).rejects.toBeInstanceOf(
      BackgroundRemovalError,
    );
  });
});
