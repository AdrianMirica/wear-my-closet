/// <reference lib="webworker" />

import {
  OutfitExportError,
  renderOutfitExport,
  type OutfitExportReply,
  type OutfitExportRequest,
} from "./outfit-export-render";

function supported() {
  if (
    typeof OffscreenCanvas === "undefined" ||
    typeof createImageBitmap !== "function"
  ) {
    return false;
  }
  // Safari before 16.4 has OffscreenCanvas without a 2D context.
  return new OffscreenCanvas(1, 1).getContext("2d") !== null;
}

self.onmessage = async ({ data }: MessageEvent<OutfitExportRequest>) => {
  if (!supported()) {
    self.postMessage({
      ok: false,
      code: "browser-unsupported",
    } satisfies OutfitExportReply);
    return;
  }
  try {
    const result = await renderOutfitExport(data, {
      createCanvas: (width, height) => new OffscreenCanvas(width, height),
      toBlob: (canvas, type, quality) =>
        (canvas as OffscreenCanvas).convertToBlob({ type, quality }),
    });
    self.postMessage({ ok: true, result } satisfies OutfitExportReply);
  } catch (error) {
    console.error("Outfit export failed", error);
    self.postMessage({
      ok: false,
      code: error instanceof OutfitExportError ? error.code : "export-failed",
    } satisfies OutfitExportReply);
  }
};
