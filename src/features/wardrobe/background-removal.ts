import "server-only";

import * as ort from "onnxruntime-node";
import sharp, { type Metadata, type Sharp } from "sharp";
import { resolve } from "node:path";
import {
  extractDominantColors,
  NoVisiblePixelsError,
  type DominantColor,
} from "./dominant-colors";

const modelPath = resolve(
  process.cwd(),
  "src/features/wardrobe/models/u2netp.onnx",
);
const modelSize = 320;
const maxInputPixels = 2_560_000;
const maxInputDimension = 1600;
const maxDisplayDimension = 1200;
const maxThumbnailDimension = 400;
const cropAlphaThreshold = 18;

const mean = [0.485, 0.456, 0.406] as const;
const deviation = [0.229, 0.224, 0.225] as const;

export class BackgroundRemovalError extends Error {
  constructor(
    readonly code: "invalid-image" | "image-too-large" | "no-subject",
    message: string,
  ) {
    super(message);
    this.name = "BackgroundRemovalError";
  }
}

export type BackgroundRemovalResult = {
  image: Buffer;
  width: number;
  height: number;
  thumbnail: Buffer;
  thumbnailWidth: number;
  thumbnailHeight: number;
  colors: DominantColor[] | null;
};

let sessionPromise: Promise<ort.InferenceSession> | undefined;
let inferenceQueue: Promise<void> = Promise.resolve();

function getSession() {
  if (!sessionPromise) {
    sessionPromise = ort.InferenceSession.create(modelPath, {
      executionProviders: ["cpu"],
      graphOptimizationLevel: "all",
      intraOpNumThreads: 1,
    }).catch((error: unknown) => {
      sessionPromise = undefined;
      throw error;
    });
  }
  return sessionPromise;
}

async function infer(input: Float32Array) {
  let release = () => {};
  const previous = inferenceQueue;
  inferenceQueue = new Promise<void>((resolveQueue) => {
    release = resolveQueue;
  });
  await previous;
  try {
    const session = await getSession();
    const inputName = session.inputNames[0];
    const outputName = session.outputNames[0];
    if (!inputName || !outputName) {
      throw new Error("The background-removal model has no input or output.");
    }
    const output = await session.run({
      [inputName]: new ort.Tensor("float32", input, [
        1,
        3,
        modelSize,
        modelSize,
      ]),
    });
    const mask = output[outputName]?.data;
    if (!(mask instanceof Float32Array) || mask.length !== modelSize ** 2) {
      throw new Error("The background-removal model returned an invalid mask.");
    }
    return mask;
  } finally {
    release();
  }
}

function createModelInput(rgb: Uint8Array) {
  const planeSize = modelSize * modelSize;
  const input = new Float32Array(planeSize * 3);
  for (let pixel = 0; pixel < planeSize; pixel += 1) {
    const source = pixel * 3;
    input[pixel] = (rgb[source] / 255 - mean[0]) / deviation[0];
    input[planeSize + pixel] = (rgb[source + 1] / 255 - mean[1]) / deviation[1];
    input[planeSize * 2 + pixel] =
      (rgb[source + 2] / 255 - mean[2]) / deviation[2];
  }
  return input;
}

function normalizeMask(mask: Float32Array) {
  let minimum = Infinity;
  let maximum = -Infinity;
  for (const value of mask) {
    if (!Number.isFinite(value)) {
      throw new Error(
        "The background-removal model returned a non-finite mask.",
      );
    }
    minimum = Math.min(minimum, value);
    maximum = Math.max(maximum, value);
  }
  const range = maximum - minimum;
  if (range < 1e-6) {
    throw new BackgroundRemovalError(
      "no-subject",
      "No foreground was detected.",
    );
  }
  return Buffer.from(
    Array.from(mask, (value) => Math.round(((value - minimum) / range) * 255)),
  );
}

function garmentBounds(alpha: Buffer, width: number, height: number) {
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (alpha[y * width + x] <= cropAlphaThreshold) continue;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
    }
  }
  if (right < left || bottom < top) {
    throw new BackgroundRemovalError(
      "no-subject",
      "No foreground was detected.",
    );
  }

  const paddingX = Math.max(2, Math.round((right - left + 1) * 0.02));
  const paddingY = Math.max(2, Math.round((bottom - top + 1) * 0.02));
  left = Math.max(0, left - paddingX);
  top = Math.max(0, top - paddingY);
  right = Math.min(width - 1, right + paddingX);
  bottom = Math.min(height - 1, bottom + paddingY);
  return { left, top, width: right - left + 1, height: bottom - top + 1 };
}

async function encodeVariant(
  image: Sharp,
  maxDimension: number,
  quality: number,
) {
  return image
    .resize(maxDimension, maxDimension, {
      fit: "inside",
      withoutEnlargement: true,
    })
    .webp({ quality, alphaQuality: 100, effort: 4 })
    .toBuffer({ resolveWithObject: true });
}

export async function removeImageBackground(
  bytes: Buffer,
): Promise<BackgroundRemovalResult> {
  let source = sharp(bytes, {
    failOn: "error",
    limitInputPixels: maxInputPixels,
    animated: false,
  });
  let metadata: Metadata;
  try {
    metadata = await source.metadata();
  } catch {
    throw new BackgroundRemovalError(
      "invalid-image",
      "The image could not be decoded.",
    );
  }
  if (
    metadata.format !== "webp" ||
    !metadata.width ||
    !metadata.height ||
    (metadata.pages ?? 1) !== 1
  ) {
    throw new BackgroundRemovalError(
      "invalid-image",
      "A single-frame WebP image is required.",
    );
  }
  if (
    metadata.width * metadata.height > maxInputPixels ||
    Math.max(metadata.width, metadata.height) > maxInputDimension
  ) {
    throw new BackgroundRemovalError(
      "image-too-large",
      "The image dimensions exceed the processing limit.",
    );
  }

  source = source.rotate().toColourspace("srgb").removeAlpha();
  const [{ data: rgb, info }, { data: modelRgb, info: modelInfo }] =
    await Promise.all([
      source.clone().raw().toBuffer({ resolveWithObject: true }),
      source
        .clone()
        .resize(modelSize, modelSize, { fit: "fill" })
        .raw()
        .toBuffer({ resolveWithObject: true }),
    ]);
  if (
    info.channels !== 3 ||
    modelInfo.channels !== 3 ||
    !info.width ||
    !info.height ||
    info.width * info.height > maxInputPixels ||
    Math.max(info.width, info.height) > maxInputDimension
  ) {
    throw new BackgroundRemovalError(
      "invalid-image",
      "The image could not be decoded.",
    );
  }

  const mask = await infer(createModelInput(modelRgb));
  const maskBytes = normalizeMask(mask);
  const { data: resizedMask } = await sharp(maskBytes, {
    raw: { width: modelSize, height: modelSize, channels: 1 },
  })
    .resize(info.width, info.height, { fit: "fill" })
    .raw()
    .toBuffer({ resolveWithObject: true });

  const rgba = Buffer.allocUnsafe(info.width * info.height * 4);
  for (let pixel = 0; pixel < info.width * info.height; pixel += 1) {
    const sourceOffset = pixel * 3;
    const destinationOffset = pixel * 4;
    rgba[destinationOffset] = rgb[sourceOffset];
    rgba[destinationOffset + 1] = rgb[sourceOffset + 1];
    rgba[destinationOffset + 2] = rgb[sourceOffset + 2];
    rgba[destinationOffset + 3] = resizedMask[pixel];
  }

  const bounds = garmentBounds(resizedMask, info.width, info.height);
  const cutout = sharp(rgba, {
    raw: { width: info.width, height: info.height, channels: 4 },
  }).extract(bounds);
  const [
    { data: image, info: imageInfo },
    { data: thumbnail, info: thumbInfo },
  ] = await Promise.all([
    encodeVariant(cutout.clone(), maxDisplayDimension, 80),
    encodeVariant(cutout.clone(), maxThumbnailDimension, 75),
  ]);
  const sample = await cutout
    .clone()
    .resize(64, 64, {
      fit: "inside",
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .ensureAlpha()
    .raw()
    .toBuffer();

  let colors: DominantColor[] | null;
  try {
    colors = extractDominantColors(sample);
  } catch (error) {
    if (error instanceof NoVisiblePixelsError) colors = null;
    else throw error;
  }
  return {
    image,
    width: imageInfo.width,
    height: imageInfo.height,
    thumbnail,
    thumbnailWidth: thumbInfo.width,
    thumbnailHeight: thumbInfo.height,
    colors,
  };
}
