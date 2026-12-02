import {
  acceptedImageTypes,
  maxInputBytes,
  type ImagePreparationErrorCode,
  type ImagePreparationReply,
  type PreparedImage,
} from "./image-preparation-contract";

export class ImagePreparationError extends Error {
  constructor(readonly code: ImagePreparationErrorCode) {
    super(code);
    this.name = "ImagePreparationError";
  }
}

export function prepareImage(
  file: File,
  { signal }: { signal?: AbortSignal } = {},
): Promise<PreparedImage> {
  if (signal?.aborted) {
    return Promise.reject(
      new DOMException("Image preparation cancelled", "AbortError"),
    );
  }
  if (file.size === 0) {
    return Promise.reject(new ImagePreparationError("empty-image"));
  }
  if (file.size > maxInputBytes) {
    return Promise.reject(new ImagePreparationError("input-too-large"));
  }
  if (!acceptedImageTypes.some((type) => type === file.type.toLowerCase())) {
    return Promise.reject(new ImagePreparationError("unsupported-type"));
  }
  if (typeof Worker === "undefined") {
    return Promise.reject(new ImagePreparationError("worker-unavailable"));
  }

  let worker: Worker;
  try {
    worker = new Worker(
      new URL("./image-preparation.worker.ts", import.meta.url),
      {
        type: "module",
      },
    );
  } catch {
    return Promise.reject(new ImagePreparationError("worker-unavailable"));
  }

  return new Promise((resolve, reject) => {
    const cleanup = () => {
      signal?.removeEventListener("abort", cancel);
      worker.terminate();
    };
    const cancel = () => {
      cleanup();
      reject(new DOMException("Image preparation cancelled", "AbortError"));
    };
    worker.onmessage = ({ data }: MessageEvent<ImagePreparationReply>) => {
      cleanup();
      if (data.ok) resolve(data.result);
      else reject(new ImagePreparationError(data.code));
    };
    worker.onerror = () => {
      cleanup();
      reject(new ImagePreparationError("processing-failed"));
    };
    worker.onmessageerror = () => {
      cleanup();
      reject(new ImagePreparationError("processing-failed"));
    };
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) {
      cancel();
      return;
    }
    try {
      worker.postMessage(file);
    } catch {
      cleanup();
      reject(new ImagePreparationError("processing-failed"));
    }
  });
}
