/// <reference lib="webworker" />

import {
  type DominantColor,
  extractDominantColors,
  NoVisiblePixelsError,
} from "./dominant-colors";
import {
  maxDisplayDimension,
  maxInputPixels,
  maxPreparedBytes,
  maxPreparedDimension,
  maxThumbnailDimension,
  type ImagePreparationErrorCode,
  type ImagePreparationReply,
  type ImageVariant,
} from "./image-preparation-contract";

const colorSampleSize = 64;
const colorSampleRatio = 0.6;

declare const self: DedicatedWorkerGlobalScope;

type Dimensions = { width: number; height: number };

function matches(
  bytes: Uint8Array,
  offset: number,
  expected: readonly number[],
) {
  return expected.every((value, index) => bytes[offset + index] === value);
}

function jpegDimensions(bytes: Uint8Array, view: DataView): Dimensions | null {
  if (!matches(bytes, 0, [0xff, 0xd8, 0xff])) return null;
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset++] !== 0xff) return null;
    while (bytes[offset] === 0xff) offset += 1;
    const marker = bytes[offset++];
    if (marker === 0xd9 || marker === 0xda) return null;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > bytes.length) return null;
    const length = view.getUint16(offset);
    if (length < 2 || offset + length > bytes.length) return null;
    if (
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc
    ) {
      if (length < 7) return null;
      return {
        height: view.getUint16(offset + 3),
        width: view.getUint16(offset + 5),
      };
    }
    offset += length;
  }
  return null;
}

function pngDimensions(bytes: Uint8Array, view: DataView): Dimensions | null {
  if (
    bytes.length < 24 ||
    !matches(bytes, 0, [137, 80, 78, 71, 13, 10, 26, 10]) ||
    view.getUint32(8) !== 13 ||
    !matches(bytes, 12, [73, 72, 68, 82])
  ) {
    return null;
  }
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

function webpChunks(bytes: Uint8Array, view: DataView) {
  if (
    bytes.length < 20 ||
    !matches(bytes, 0, [82, 73, 70, 70]) ||
    !matches(bytes, 8, [87, 69, 66, 80]) ||
    view.getUint32(4, true) + 8 !== bytes.length
  ) {
    return null;
  }
  const chunks: { name: string; offset: number; size: number }[] = [];
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const name = String.fromCharCode(...bytes.subarray(offset, offset + 4));
    const size = view.getUint32(offset + 4, true);
    const start = offset + 8;
    if (start + size + (size % 2) > bytes.length) return null;
    chunks.push({ name, offset: start, size });
    offset = start + size + (size % 2);
  }
  return offset === bytes.length ? chunks : null;
}

function webpDimensions(bytes: Uint8Array, view: DataView): Dimensions | null {
  const chunks = webpChunks(bytes, view);
  if (!chunks) return null;
  for (const { name, offset, size } of chunks) {
    if (name === "VP8X" && size >= 10) {
      return {
        width:
          1 +
          bytes[offset + 4] +
          (bytes[offset + 5] << 8) +
          (bytes[offset + 6] << 16),
        height:
          1 +
          bytes[offset + 7] +
          (bytes[offset + 8] << 8) +
          (bytes[offset + 9] << 16),
      };
    }
    if (
      name === "VP8 " &&
      size >= 10 &&
      matches(bytes, offset + 3, [0x9d, 0x01, 0x2a])
    ) {
      return {
        width: view.getUint16(offset + 6, true) & 0x3fff,
        height: view.getUint16(offset + 8, true) & 0x3fff,
      };
    }
    if (name === "VP8L" && size >= 5 && bytes[offset] === 0x2f) {
      const packed = view.getUint32(offset + 1, true);
      return {
        width: (packed & 0x3fff) + 1,
        height: ((packed >>> 14) & 0x3fff) + 1,
      };
    }
  }
  return null;
}

function removeIccProfile(
  bytes: Uint8Array<ArrayBuffer>,
  chunks: NonNullable<ReturnType<typeof webpChunks>>,
): Uint8Array<ArrayBuffer> {
  const profileSize = chunks
    .filter(({ name }) => name === "ICCP")
    .reduce((total, { size }) => total + 8 + size + (size % 2), 0);
  if (!profileSize) return bytes;

  const cleaned = new Uint8Array(bytes.length - profileSize);
  cleaned.set(bytes.subarray(0, 12));
  let destination = 12;
  for (const { name, offset, size } of chunks) {
    if (name === "ICCP") continue;
    const chunk = bytes.subarray(offset - 8, offset + size + (size % 2));
    cleaned.set(chunk, destination);
    // VP8X bit 5 declares the ICCP chunk removed above.
    if (name === "VP8X") cleaned[destination + 8] &= ~0x20;
    destination += chunk.length;
  }
  new DataView(cleaned.buffer).setUint32(4, cleaned.length - 8, true);
  return cleaned;
}

async function prepare(file: File): Promise<ImagePreparationReply> {
  if (
    typeof createImageBitmap !== "function" ||
    typeof OffscreenCanvas === "undefined" ||
    !self.crypto?.subtle
  ) {
    return { ok: false, code: "browser-unsupported" };
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(bytes.buffer);
  let dimensions: Dimensions | null;
  switch (file.type.toLowerCase()) {
    case "image/jpeg":
      dimensions = jpegDimensions(bytes, view);
      break;
    case "image/png":
      dimensions = pngDimensions(bytes, view);
      break;
    case "image/webp":
      dimensions = webpDimensions(bytes, view);
      break;
    default:
      return { ok: false, code: "unsupported-type" };
  }
  if (!dimensions || !dimensions.width || !dimensions.height) {
    return { ok: false, code: "invalid-image" };
  }
  if (dimensions.width * dimensions.height > maxInputPixels) {
    return { ok: false, code: "image-dimensions-too-large" };
  }

  let bitmap: ImageBitmap;
  try {
    // Decoding straight to a smaller size keeps phones within their memory
    // limits. Only the width is given, so the aspect ratio holds whether the
    // browser applies the EXIF rotation before or after resizing.
    bitmap = await createImageBitmap(file, {
      imageOrientation: "from-image",
      ...(Math.min(dimensions.width, dimensions.height) > maxPreparedDimension
        ? { resizeWidth: maxPreparedDimension, resizeQuality: "high" }
        : {}),
    });
  } catch {
    return { ok: false, code: "invalid-image" };
  }
  try {
    if (bitmap.width * bitmap.height > maxInputPixels) {
      return { ok: false, code: "image-dimensions-too-large" };
    }
    const prepared = await encodeWebp(bitmap, maxPreparedDimension, 0.8);
    if (!prepared.ok) return prepared;
    if (prepared.bytes.byteLength > maxPreparedBytes) {
      return { ok: false, code: "output-too-large" };
    }
    const display = await encodeWebp(bitmap, maxDisplayDimension, 0.8);
    if (!display.ok) return display;
    const thumbnail = await encodeWebp(bitmap, maxThumbnailDimension, 0.75);
    if (!thumbnail.ok) return thumbnail;
    const digest = await self.crypto.subtle.digest("SHA-256", prepared.bytes);
    const sha256 = Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    return {
      ok: true,
      result: {
        image: prepared.blob,
        width: prepared.width,
        height: prepared.height,
        sha256,
        display: variant(display),
        thumbnail: variant(thumbnail),
        colors: sampleColors(bitmap),
      },
    };
  } finally {
    bitmap.close();
  }
}

type Encoded =
  | {
      ok: true;
      bytes: Uint8Array<ArrayBuffer>;
      blob: Blob;
      width: number;
      height: number;
    }
  | { ok: false; code: ImagePreparationErrorCode };

function variant({
  blob,
  width,
  height,
}: Extract<Encoded, { ok: true }>): ImageVariant {
  return { image: blob, width, height };
}

let nativeWebp: Promise<boolean> | undefined;

// Safari cannot encode WebP from a canvas and silently returns PNG instead.
function canEncodeWebp() {
  if (!nativeWebp) {
    const probe = new OffscreenCanvas(1, 1);
    probe.getContext("2d");
    nativeWebp = probe.convertToBlob({ type: "image/webp" }).then(
      (blob) => blob.type === "image/webp",
      () => false,
    );
  }
  return nativeWebp;
}

// The WebAssembly encoder is only downloaded by browsers without native WebP.
async function encodeWithLibwebp(
  image: ImageData,
  quality: number,
): Promise<Uint8Array<ArrayBuffer> | null> {
  try {
    const { default: encode } = await import("@jsquash/webp/encode");
    return new Uint8Array(
      await encode(image, { quality: Math.round(quality * 100) }),
    );
  } catch (error) {
    console.error("WebP encoder failed", error);
    return null;
  }
}

// iOS caps the memory all canvases may hold and frees it only after garbage
// collection, so canvases are emptied as soon as their pixels are no longer
// needed.
function release(canvas: OffscreenCanvas) {
  canvas.width = 0;
  canvas.height = 0;
}

async function encodeWebp(
  bitmap: ImageBitmap,
  maxDimension: number,
  quality: number,
): Promise<Encoded> {
  const scale = Math.min(
    1,
    maxDimension / Math.max(bitmap.width, bitmap.height),
  );
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = new OffscreenCanvas(width, height);
  let encodedBytes: Uint8Array<ArrayBuffer>;
  try {
    const context = canvas.getContext("2d");
    if (!context || typeof canvas.convertToBlob !== "function") {
      return { ok: false, code: "browser-unsupported" };
    }
    context.drawImage(bitmap, 0, 0, width, height);
    if (await canEncodeWebp()) {
      const encoded = await canvas.convertToBlob({
        type: "image/webp",
        quality,
      });
      if (encoded.type !== "image/webp") {
        return { ok: false, code: "browser-unsupported" };
      }
      encodedBytes = new Uint8Array(await encoded.arrayBuffer());
    } else {
      const pixels = context.getImageData(0, 0, width, height);
      release(canvas);
      const encoded = await encodeWithLibwebp(pixels, quality);
      if (!encoded) return { ok: false, code: "browser-unsupported" };
      encodedBytes = encoded;
    }
  } finally {
    release(canvas);
  }
  const encodedView = new DataView(encodedBytes.buffer);
  const chunks = webpChunks(encodedBytes, encodedView);
  const encodedDimensions = webpDimensions(encodedBytes, encodedView);
  if (
    !chunks ||
    !encodedDimensions ||
    encodedDimensions.width !== width ||
    encodedDimensions.height !== height ||
    chunks.some(({ name, size }) => name === "VP8X" && size < 10)
  ) {
    return { ok: false, code: "processing-failed" };
  }
  if (
    chunks.some(
      ({ name }) => !["VP8X", "VP8 ", "VP8L", "ALPH", "ICCP"].includes(name),
    )
  ) {
    return { ok: false, code: "metadata-present" };
  }
  const bytes = removeIccProfile(encodedBytes, chunks);
  return {
    ok: true,
    bytes,
    blob: new Blob([bytes], { type: "image/webp" }),
    width,
    height,
  };
}

// Without background removal, the garment is usually centred, so colours are
// sampled from the central area to reduce the influence of the background.
function sampleColors(bitmap: ImageBitmap): DominantColor[] | null {
  const canvas = new OffscreenCanvas(colorSampleSize, colorSampleSize);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  const cropWidth = bitmap.width * colorSampleRatio;
  const cropHeight = bitmap.height * colorSampleRatio;
  context.drawImage(
    bitmap,
    (bitmap.width - cropWidth) / 2,
    (bitmap.height - cropHeight) / 2,
    cropWidth,
    cropHeight,
    0,
    0,
    colorSampleSize,
    colorSampleSize,
  );
  try {
    return extractDominantColors(
      context.getImageData(0, 0, colorSampleSize, colorSampleSize).data,
    );
  } catch (error) {
    if (error instanceof NoVisiblePixelsError) return null;
    throw error;
  } finally {
    release(canvas);
  }
}

self.onmessage = async ({ data }: MessageEvent<File>) => {
  try {
    self.postMessage(await prepare(data));
  } catch (error) {
    console.error("Image preparation failed", error);
    self.postMessage({
      ok: false,
      code: "processing-failed",
    } satisfies ImagePreparationReply);
  }
};
