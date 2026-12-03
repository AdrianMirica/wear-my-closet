import {
  OutfitExportError,
  renderOutfitExport,
  type OutfitExportReply,
  type OutfitExportRequest,
  type OutfitExportResult,
} from "./outfit-export-render";

function inWorker(request: OutfitExportRequest) {
  return new Promise<OutfitExportReply | null>((resolve) => {
    let worker: Worker;
    try {
      worker = new Worker(
        new URL("./outfit-export.worker.ts", import.meta.url),
        { type: "module" },
      );
    } catch {
      resolve(null);
      return;
    }
    const finish = (reply: OutfitExportReply | null) => {
      worker.terminate();
      resolve(reply);
    };
    worker.onmessage = ({ data }: MessageEvent<OutfitExportReply>) =>
      finish(data);
    worker.onerror = (event) => {
      console.error("Outfit export worker failed", event.message);
      finish(null);
    };
    worker.onmessageerror = () => finish(null);
    try {
      worker.postMessage(request);
    } catch {
      finish(null);
    }
  });
}

// Browsers without a 2D OffscreenCanvas in workers render on the main thread.
function onMainThread(request: OutfitExportRequest) {
  return renderOutfitExport(request, {
    createCanvas: (width, height) => {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      return canvas;
    },
    toBlob: (canvas, type, quality) =>
      new Promise((resolve, reject) =>
        (canvas as HTMLCanvasElement).toBlob(
          (blob) =>
            blob
              ? resolve(blob)
              : reject(new OutfitExportError("export-failed")),
          type,
          quality,
        ),
      ),
  });
}

export async function exportOutfit(
  request: OutfitExportRequest,
): Promise<OutfitExportResult> {
  const reply = typeof Worker === "undefined" ? null : await inWorker(request);
  if (reply?.ok) return reply.result;
  if (reply && reply.code !== "browser-unsupported") {
    throw new OutfitExportError(reply.code);
  }
  try {
    return await onMainThread(request);
  } catch (error) {
    console.error("Outfit export failed", error);
    throw error instanceof OutfitExportError
      ? error
      : new OutfitExportError("export-failed");
  }
}
