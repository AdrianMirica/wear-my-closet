import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { resolve } from "node:path";

let clientBundle: string;
let workerBundle: string;
let colorsBundle: string;

// Mimics Safari, which returns PNG when a canvas is asked for WebP.
const withoutNativeWebp = `{
  const convertToBlob = OffscreenCanvas.prototype.convertToBlob;
  OffscreenCanvas.prototype.convertToBlob = function (options) {
    return convertToBlob.call(
      this,
      options?.type === "image/webp" ? { type: "image/png" } : options,
    );
  };
}
`;

test.beforeAll(async () => {
  const [client, worker, colors] = await Promise.all([
    build({
      entryPoints: [resolve("src/features/wardrobe/image-preparation.ts")],
      bundle: true,
      format: "esm",
      platform: "browser",
      write: false,
    }),
    build({
      entryPoints: [
        resolve("src/features/wardrobe/image-preparation.worker.ts"),
      ],
      bundle: true,
      format: "esm",
      platform: "browser",
      write: false,
    }),
    build({
      entryPoints: [resolve("src/features/wardrobe/dominant-colors.ts")],
      bundle: true,
      format: "esm",
      platform: "browser",
      write: false,
    }),
  ]);
  clientBundle = client.outputFiles[0].text;
  workerBundle = worker.outputFiles[0].text;
  colorsBundle = colors.outputFiles[0].text;
});

test.beforeEach(async ({ page }) => {
  await Promise.all([
    page.route("**/__test-image-preparation.js", (route) =>
      route.fulfill({ contentType: "text/javascript", body: clientBundle }),
    ),
    page.route("**/image-preparation.worker.ts", (route) =>
      route.fulfill({ contentType: "text/javascript", body: workerBundle }),
    ),
    page.route("**/__test-dominant-colors.js", (route) =>
      route.fulfill({ contentType: "text/javascript", body: colorsBundle }),
    ),
  ]);
  await page.goto("/ro");
});

test("orients and resizes a photo, strips GPS metadata and hashes the result", async ({
  page,
}) => {
  const result = await page.evaluate(async () => {
    const url = "/__test-image-preparation.js";
    const { prepareImage } = await import(url);
    const canvas = document.createElement("canvas");
    canvas.width = 4000;
    canvas.height = 2000;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas is unavailable");
    context.fillStyle = "#ff0000";
    context.fillRect(0, 0, 2000, 2000);
    context.fillStyle = "#0000ff";
    context.fillRect(2000, 0, 2000, 2000);
    const jpeg = await new Promise<Blob>((resolveBlob, reject) =>
      canvas.toBlob(
        (blob) =>
          blob ? resolveBlob(blob) : reject(new Error("JPEG encoding failed")),
        "image/jpeg",
        0.9,
      ),
    );
    const jpegBytes = new Uint8Array(await jpeg.arrayBuffer());

    const tiff = new Uint8Array(140);
    const view = new DataView(tiff.buffer);
    tiff.set([0x49, 0x49], 0);
    view.setUint16(2, 42, true);
    view.setUint32(4, 8, true);
    view.setUint16(8, 2, true);
    view.setUint16(10, 0x0112, true);
    view.setUint16(12, 3, true);
    view.setUint32(14, 1, true);
    view.setUint16(18, 6, true);
    view.setUint16(22, 0x8825, true);
    view.setUint16(24, 4, true);
    view.setUint32(26, 1, true);
    view.setUint32(30, 38, true);
    view.setUint16(38, 4, true);
    for (const [offset, tag, type, count, value] of [
      [40, 1, 2, 2, 0x4e],
      [52, 2, 5, 3, 92],
      [64, 3, 2, 2, 0x45],
      [76, 4, 5, 3, 116],
    ]) {
      view.setUint16(offset, tag, true);
      view.setUint16(offset + 2, type, true);
      view.setUint32(offset + 4, count, true);
      view.setUint32(offset + 8, value, true);
    }
    for (const [index, value] of [51, 30, 0, 0, 7, 0].entries()) {
      view.setUint32(92 + index * 8, value, true);
      view.setUint32(96 + index * 8, 1, true);
    }
    const exif = new Uint8Array(10 + tiff.length);
    exif.set([0xff, 0xe1], 0);
    new DataView(exif.buffer).setUint16(2, exif.length - 2);
    exif.set([0x45, 0x78, 0x69, 0x66, 0, 0], 4);
    exif.set(tiff, 10);
    const photo = new File(
      [jpegBytes.subarray(0, 2), exif, jpegBytes.subarray(2)],
      "synthetic-gps.jpg",
      { type: "image/jpeg" },
    );
    const first = await prepareImage(photo);
    const second = await prepareImage(photo);
    const unrotated = await prepareImage(
      new File([jpeg], "unrotated.jpg", { type: "image/jpeg" }),
    );
    const output = new Uint8Array(await first.image.arrayBuffer());
    const readChunks = (bytes: Uint8Array) => {
      const view = new DataView(bytes.buffer);
      const found: string[] = [];
      for (let offset = 12; offset + 8 <= bytes.length;) {
        found.push(String.fromCharCode(...bytes.subarray(offset, offset + 4)));
        const size = view.getUint32(offset + 4, true);
        offset += 8 + size + (size % 2);
      }
      return found;
    };
    const chunks = readChunks(output);
    const variantChunks = [
      ...readChunks(new Uint8Array(await first.display.image.arrayBuffer())),
      ...readChunks(new Uint8Array(await first.thumbnail.image.arrayBuffer())),
    ];
    const bitmap = await createImageBitmap(first.image);
    const preview = document.createElement("canvas");
    preview.width = bitmap.width;
    preview.height = bitmap.height;
    const previewContext = preview.getContext("2d");
    if (!previewContext) throw new Error("Canvas is unavailable");
    previewContext.drawImage(bitmap, 0, 0);
    const top = Array.from(previewContext.getImageData(400, 200, 1, 1).data);
    const bottom = Array.from(
      previewContext.getImageData(400, 1400, 1, 1).data,
    );
    bitmap.close();
    return {
      width: first.width,
      height: first.height,
      type: first.image.type,
      sha256: first.sha256,
      repeatedSha256: second.sha256,
      differentSha256: unrotated.sha256,
      output: Array.from(output),
      chunks,
      variantChunks,
      display: [
        first.display.width,
        first.display.height,
        first.display.image.type,
      ],
      thumbnail: [
        first.thumbnail.width,
        first.thumbnail.height,
        first.thumbnail.image.type,
      ],
      colors: first.colors?.map(
        (color: { paletteKey: string }) => color.paletteKey,
      ),
      top,
      bottom,
    };
  });

  expect(result.width).toBe(800);
  expect(result.height).toBe(1600);
  expect(result.type).toBe("image/webp");
  expect(result.chunks).not.toContain("EXIF");
  expect(result.chunks).not.toContain("XMP ");
  expect(result.chunks).not.toContain("ICCP");
  expect(result.display).toEqual([600, 1200, "image/webp"]);
  expect(result.thumbnail).toEqual([200, 400, "image/webp"]);
  for (const chunk of ["EXIF", "XMP ", "ICCP"]) {
    expect(result.variantChunks).not.toContain(chunk);
  }
  expect(result.colors?.toSorted()).toEqual(["blue", "red"]);
  expect(result.sha256).toBe(
    createHash("sha256").update(Buffer.from(result.output)).digest("hex"),
  );
  expect(result.repeatedSha256).toBe(result.sha256);
  expect(result.differentSha256).not.toBe(result.sha256);
  expect(result.top[0]).toBeGreaterThan(200);
  expect(result.top[2]).toBeLessThan(50);
  expect(result.bottom[2]).toBeGreaterThan(200);
  expect(result.bottom[0]).toBeLessThan(50);
});

test("accepts PNG and WebP while preserving transparency", async ({ page }) => {
  const results = await page.evaluate(async () => {
    const url = "/__test-image-preparation.js";
    const { prepareImage } = await import(url);
    const canvas = document.createElement("canvas");
    canvas.width = 90;
    canvas.height = 140;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas is unavailable");
    context.fillStyle = "#008000";
    context.fillRect(20, 20, 40, 90);
    return Promise.all(
      ["image/png", "image/webp"].map(async (type) => {
        const blob = await new Promise<Blob>((resolveBlob, reject) =>
          canvas.toBlob(
            (value) =>
              value ? resolveBlob(value) : reject(new Error("Encoding failed")),
            type,
          ),
        );
        const prepared = await prepareImage(
          new File([blob], "photo", { type }),
        );
        const bitmap = await createImageBitmap(prepared.image);
        const output = document.createElement("canvas");
        output.width = bitmap.width;
        output.height = bitmap.height;
        const outputContext = output.getContext("2d");
        if (!outputContext) throw new Error("Canvas is unavailable");
        outputContext.drawImage(bitmap, 0, 0);
        const alpha = outputContext.getImageData(0, 0, 1, 1).data[3];
        bitmap.close();
        return {
          width: prepared.width,
          height: prepared.height,
          type: prepared.image.type,
          alpha,
        };
      }),
    );
  });

  expect(results).toEqual([
    { width: 90, height: 140, type: "image/webp", alpha: 0 },
    { width: 90, height: 140, type: "image/webp", alpha: 0 },
  ]);
});

test("encodes WebP itself when the browser cannot", async ({ page }) => {
  await page.route("**/image-preparation.worker.ts", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: withoutNativeWebp + workerBundle,
    }),
  );
  await page.route("**/webp_enc*.wasm", (route) =>
    route.fulfill({
      contentType: "application/wasm",
      path: resolve(
        "node_modules/@jsquash/webp/codec/enc",
        new URL(route.request().url()).pathname.split("/").pop()!,
      ),
    }),
  );
  const result = await page.evaluate(async () => {
    const url = "/__test-image-preparation.js";
    const { prepareImage } = await import(url);
    const canvas = document.createElement("canvas");
    canvas.width = 3000;
    canvas.height = 2000;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas is unavailable");
    context.fillStyle = "#0000ff";
    context.fillRect(0, 0, 3000, 2000);
    const jpeg = await new Promise<Blob>((resolveBlob, reject) =>
      canvas.toBlob(
        (blob) =>
          blob ? resolveBlob(blob) : reject(new Error("JPEG encoding failed")),
        "image/jpeg",
        0.9,
      ),
    );
    const prepared = await prepareImage(
      new File([jpeg], "photo.jpg", { type: "image/jpeg" }),
    );
    const bytes = new Uint8Array(await prepared.image.arrayBuffer());
    return {
      size: [prepared.width, prepared.height],
      types: [
        prepared.image,
        prepared.display.image,
        prepared.thumbnail.image,
      ].map((image: Blob) => image.type),
      riff: String.fromCharCode(...bytes.subarray(0, 4)),
      webp: String.fromCharCode(...bytes.subarray(8, 12)),
      colors: prepared.colors?.map(
        (color: { paletteKey: string }) => color.paletteKey,
      ),
    };
  });
  expect(result).toEqual({
    size: [1600, 1067],
    types: ["image/webp", "image/webp", "image/webp"],
    riff: "RIFF",
    webp: "WEBP",
    colors: ["blue"],
  });
});

test("accepts a lossless WebP photo", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const url = "/__test-image-preparation.js";
    const { prepareImage } = await import(url);
    const encoded = "UklGRhwAAABXRUJQVlA4TBAAAAAvA4AAEAdQvCxGAQMR0f8A";
    const bytes = Uint8Array.from(atob(encoded), (character) =>
      character.charCodeAt(0),
    );
    const prepared = await prepareImage(
      new File([bytes], "synthetic.webp", { type: "image/webp" }),
    );
    return {
      width: prepared.width,
      height: prepared.height,
      type: prepared.image.type,
    };
  });
  expect(result).toEqual({ width: 4, height: 3, type: "image/webp" });
});

test("extracts color suggestions locally from prepared transparent pixels", async ({
  page,
}) => {
  const colors = await page.evaluate(async () => {
    const imageUrl = "/__test-image-preparation.js";
    const colorUrl = "/__test-dominant-colors.js";
    const { prepareImage } = await import(imageUrl);
    const { extractDominantColors } = await import(colorUrl);
    const canvas = document.createElement("canvas");
    canvas.width = 100;
    canvas.height = 20;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas is unavailable");
    context.fillStyle = "#192e55";
    context.fillRect(0, 0, 70, 10);
    context.fillStyle = "#f6f7f8";
    context.fillRect(70, 0, 30, 10);
    const png = await new Promise<Blob>((resolveBlob, reject) =>
      canvas.toBlob((blob) =>
        blob ? resolveBlob(blob) : reject(new Error("PNG encoding failed")),
      ),
    );
    const prepared = await prepareImage(
      new File([png], "synthetic.png", { type: "image/png" }),
    );
    const bitmap = await createImageBitmap(prepared.image);
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    return extractDominantColors(
      context.getImageData(0, 0, canvas.width, canvas.height).data,
    );
  });
  expect(colors).toHaveLength(2);
  expect(colors[0].paletteKey).toBe("navy");
  expect(colors[0].percentage).toBeGreaterThan(65);
  expect(colors[1].paletteKey).toBe("white");
  expect(colors[1].percentage).toBeGreaterThan(25);
  expect(colors[0].percentage + colors[1].percentage).toBeCloseTo(100);
});

test("refuses an encoded image if the browser leaves metadata in it", async ({
  page,
}) => {
  await page.unroute("**/image-preparation.worker.ts");
  await page.route("**/image-preparation.worker.ts", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `
        {
          const encode = OffscreenCanvas.prototype.convertToBlob;
          OffscreenCanvas.prototype.convertToBlob = async function (options) {
            const encoded = await encode.call(this, options);
            const original = new Uint8Array(await encoded.arrayBuffer());
            const output = new Uint8Array(original.length + 12);
            output.set(original);
            output.set([69, 88, 73, 70, 4, 0, 0, 0, 71, 80, 83, 0], original.length);
            new DataView(output.buffer).setUint32(4, output.length - 8, true);
            return new Blob([output], { type: "image/webp" });
          };
        }
        ${workerBundle}
      `,
    }),
  );
  const errorCode = await page.evaluate(async () => {
    const url = "/__test-image-preparation.js";
    const { prepareImage } = await import(url);
    const canvas = document.createElement("canvas");
    const png = await new Promise<Blob>((resolveBlob, reject) =>
      canvas.toBlob((blob) =>
        blob ? resolveBlob(blob) : reject(new Error("PNG encoding failed")),
      ),
    );
    try {
      await prepareImage(new File([png], "photo.png", { type: "image/png" }));
      return "unexpected-success";
    } catch (error) {
      return error instanceof Error
        ? Reflect.get(error, "code")
        : "unexpected-error";
    }
  });
  expect(errorCode).toBe("metadata-present");
});

test("retries once with a fresh worker when the first one fails", async ({
  page,
}) => {
  let workerLoads = 0;
  await page.unroute("**/image-preparation.worker.ts");
  await page.route("**/image-preparation.worker.ts", (route) => {
    workerLoads += 1;
    return workerLoads === 1
      ? route.fulfill({ status: 503, body: "" })
      : route.fulfill({ contentType: "text/javascript", body: workerBundle });
  });
  const type = await page.evaluate(async () => {
    const url = "/__test-image-preparation.js";
    const { prepareImage } = await import(url);
    const canvas = document.createElement("canvas");
    const png = await new Promise<Blob>((resolveBlob, reject) =>
      canvas.toBlob((blob) =>
        blob ? resolveBlob(blob) : reject(new Error("PNG encoding failed")),
      ),
    );
    const prepared = await prepareImage(
      new File([png], "photo.png", { type: "image/png" }),
    );
    return prepared.image.type;
  });
  expect(type).toBe("image/webp");
  expect(workerLoads).toBe(2);
});

for (const { description, setup } of [
  {
    description: "OffscreenCanvas is unavailable",
    setup: 'Reflect.set(self, "OffscreenCanvas", undefined);',
  },
  {
    description: "neither the browser nor the fallback can encode WebP",
    setup: `
      OffscreenCanvas.prototype.convertToBlob = async () =>
        new Blob(["not-webp"], { type: "image/png" });
    `,
  },
]) {
  test(`reports an error when ${description}`, async ({ page }) => {
    await page.unroute("**/image-preparation.worker.ts");
    await page.route("**/image-preparation.worker.ts", (route) =>
      route.fulfill({
        contentType: "text/javascript",
        body: `${setup}\n${workerBundle}`,
      }),
    );
    const errorCode = await page.evaluate(async () => {
      const url = "/__test-image-preparation.js";
      const { prepareImage } = await import(url);
      const canvas = document.createElement("canvas");
      const png = await new Promise<Blob>((resolveBlob, reject) =>
        canvas.toBlob((blob) =>
          blob ? resolveBlob(blob) : reject(new Error("PNG encoding failed")),
        ),
      );
      try {
        await prepareImage(new File([png], "photo.png", { type: "image/png" }));
        return "unexpected-success";
      } catch (error) {
        return error instanceof Error
          ? Reflect.get(error, "code")
          : "unexpected-error";
      }
    });
    expect(errorCode).toBe("browser-unsupported");
  });
}

test("rejects unsupported, invalid, oversized and cancelled images", async ({
  page,
}) => {
  const results = await page.evaluate(async () => {
    const url = "/__test-image-preparation.js";
    const { prepareImage } = await import(url);
    const png = document.createElement("canvas");
    png.width = 1;
    png.height = 1;
    const validPng = await new Promise<Blob>((resolveBlob, reject) =>
      png.toBlob(
        (value) =>
          value ? resolveBlob(value) : reject(new Error("Encoding failed")),
        "image/png",
      ),
    );
    const oversizedDimensions = new Uint8Array(24);
    oversizedDimensions.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
    const view = new DataView(oversizedDimensions.buffer);
    view.setUint32(8, 13);
    oversizedDimensions.set([73, 72, 68, 82], 12);
    view.setUint32(16, 100_000);
    view.setUint32(20, 100_000);
    const errorFor = async (file: File, signal?: AbortSignal) => {
      try {
        await prepareImage(file, { signal });
        return "unexpected-success";
      } catch (error) {
        if (!(error instanceof Error)) return "unexpected-error";
        return error.name === "AbortError"
          ? error.name
          : Reflect.get(error, "code");
      }
    };
    const aborted = new AbortController();
    aborted.abort();
    const inFlight = new AbortController();
    const cancelled = errorFor(
      new File([validPng], "photo.png", { type: "image/png" }),
      inFlight.signal,
    );
    inFlight.abort();
    const withoutWorker = globalThis.Worker;
    Reflect.set(globalThis, "Worker", undefined);
    const workerUnavailable = await errorFor(
      new File([validPng], "photo.png", { type: "image/png" }),
    );
    Reflect.set(globalThis, "Worker", withoutWorker);
    return {
      empty: await errorFor(new File([], "empty.jpg", { type: "image/jpeg" })),
      unsupported: await errorFor(
        new File(["GIF"], "photo.gif", { type: "image/gif" }),
      ),
      tooLarge: await errorFor(
        new File([new Uint8Array(25 * 1024 * 1024 + 1)], "large.jpg", {
          type: "image/jpeg",
        }),
      ),
      spoofedType: await errorFor(
        new File([validPng], "photo.jpg", { type: "image/jpeg" }),
      ),
      tooManyPixels: await errorFor(
        new File([oversizedDimensions], "huge.png", { type: "image/png" }),
      ),
      alreadyCancelled: await errorFor(
        new File([validPng], "photo.png", { type: "image/png" }),
        aborted.signal,
      ),
      cancelled: await cancelled,
      workerUnavailable,
    };
  });
  expect(results).toEqual({
    empty: "empty-image",
    unsupported: "unsupported-type",
    tooLarge: "input-too-large",
    spoofedType: "invalid-image",
    tooManyPixels: "image-dimensions-too-large",
    alreadyCancelled: "AbortError",
    cancelled: "AbortError",
    workerUnavailable: "worker-unavailable",
  });
});
