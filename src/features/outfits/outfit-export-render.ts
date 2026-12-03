import {
  compositionSize,
  drawComposition,
  exportHeight,
  outfitThumbnailDimension,
  type CompositionScene,
} from "./outfit-composition";

export type OutfitExportFormat = "png" | "thumbnail";

export type OutfitExportRequest = {
  scene: CompositionScene;
  // One image per scene box, in the same order.
  images: Blob[];
  formats: OutfitExportFormat[];
};

export type OutfitExportErrorCode =
  "image-unavailable" | "browser-unsupported" | "export-failed";

export type OutfitExportResult = Partial<Record<OutfitExportFormat, Blob>>;

export type OutfitExportReply =
  | { ok: true; result: OutfitExportResult }
  | { ok: false; code: OutfitExportErrorCode };

export class OutfitExportError extends Error {
  constructor(readonly code: OutfitExportErrorCode) {
    super(code);
    this.name = "OutfitExportError";
  }
}

type AnyCanvas = OffscreenCanvas | HTMLCanvasElement;

export type CanvasEnvironment = {
  createCanvas(width: number, height: number): AnyCanvas;
  toBlob(canvas: AnyCanvas, type: string, quality?: number): Promise<Blob>;
};

function context2d(canvas: AnyCanvas) {
  const context = canvas.getContext("2d") as
    CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  if (!context) throw new OutfitExportError("browser-unsupported");
  return context;
}

// iOS frees canvas memory only after garbage collection, so canvases are
// emptied as soon as their pixels are no longer needed.
function release(canvas: AnyCanvas) {
  canvas.width = 0;
  canvas.height = 0;
}

// Safari cannot encode WebP from a canvas and silently returns PNG instead;
// the WebAssembly encoder is only downloaded in that case.
async function encodeWebp(
  canvas: AnyCanvas,
  environment: CanvasEnvironment,
  quality: number,
) {
  const native = await environment
    .toBlob(canvas, "image/webp", quality)
    .catch(() => null);
  if (native?.type === "image/webp") return native;
  const pixels = context2d(canvas).getImageData(
    0,
    0,
    canvas.width,
    canvas.height,
  );
  try {
    const { default: encode } = await import("@jsquash/webp/encode");
    const bytes = await encode(pixels, { quality: Math.round(quality * 100) });
    return new Blob([bytes], { type: "image/webp" });
  } catch (error) {
    console.error("WebP encoder failed", error);
    throw new OutfitExportError("browser-unsupported");
  }
}

async function decode(images: readonly Blob[]) {
  if (typeof createImageBitmap !== "function") {
    throw new OutfitExportError("browser-unsupported");
  }
  const bitmaps: ImageBitmap[] = [];
  try {
    for (const image of images) bitmaps.push(await createImageBitmap(image));
    return bitmaps;
  } catch {
    for (const bitmap of bitmaps) bitmap.close();
    throw new OutfitExportError("image-unavailable");
  }
}

export async function renderOutfitExport(
  { scene, images, formats }: OutfitExportRequest,
  environment: CanvasEnvironment,
): Promise<OutfitExportResult> {
  if (images.length !== scene.boxes.length) {
    throw new OutfitExportError("image-unavailable");
  }
  const bitmaps = await decode(images);
  const result: OutfitExportResult = {};
  try {
    for (const format of formats) {
      const size = compositionSize(
        format === "png" ? exportHeight : outfitThumbnailDimension,
      );
      const canvas = environment.createCanvas(size.width, size.height);
      try {
        drawComposition(context2d(canvas), scene, bitmaps, size.scale);
        result[format] =
          format === "png"
            ? await environment.toBlob(canvas, "image/png")
            : await encodeWebp(canvas, environment, 0.8);
      } finally {
        release(canvas);
      }
    }
  } finally {
    for (const bitmap of bitmaps) bitmap.close();
  }
  return result;
}
