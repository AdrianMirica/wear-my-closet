/// <reference lib="webworker" />

import {
  maxInputPixels,
  maxPreparedBytes,
  maxPreparedDimension,
  type ImagePreparationReply,
} from "./image-preparation-contract";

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
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    return { ok: false, code: "invalid-image" };
  }
  try {
    if (bitmap.width * bitmap.height > maxInputPixels) {
      return { ok: false, code: "image-dimensions-too-large" };
    }
    const scale = Math.min(
      1,
      maxPreparedDimension / Math.max(bitmap.width, bitmap.height),
    );
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d");
    if (!context || typeof canvas.convertToBlob !== "function") {
      return { ok: false, code: "browser-unsupported" };
    }
    context.drawImage(bitmap, 0, 0, width, height);
    const encoded = await canvas.convertToBlob({
      type: "image/webp",
      quality: 0.8,
    });
    if (encoded.type !== "image/webp") {
      return { ok: false, code: "browser-unsupported" };
    }
    const encodedBytes = new Uint8Array(await encoded.arrayBuffer());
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
    const output = removeIccProfile(encodedBytes, chunks);
    if (output.byteLength > maxPreparedBytes) {
      return { ok: false, code: "output-too-large" };
    }
    const image = new Blob([output], { type: "image/webp" });
    const digest = await self.crypto.subtle.digest("SHA-256", output);
    const sha256 = Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    return { ok: true, result: { image, width, height, sha256 } };
  } finally {
    bitmap.close();
  }
}

self.onmessage = async ({ data }: MessageEvent<File>) => {
  try {
    self.postMessage(await prepare(data));
  } catch {
    self.postMessage({
      ok: false,
      code: "processing-failed",
    } satisfies ImagePreparationReply);
  }
};
