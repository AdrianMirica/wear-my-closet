import type { DominantColor } from "./dominant-colors";

export const acceptedImageTypes = [
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;
export const maxInputBytes = 25 * 1024 * 1024;
export const maxInputPixels = 64_000_000;
export const maxPreparedBytes = 4 * 1024 * 1024;
export const maxPreparedDimension = 1600;
export const maxDisplayDimension = 1200;
export const maxThumbnailDimension = 400;

export type ImagePreparationErrorCode =
  | "empty-image"
  | "input-too-large"
  | "unsupported-type"
  | "invalid-image"
  | "image-dimensions-too-large"
  | "worker-unavailable"
  | "browser-unsupported"
  | "output-too-large"
  | "metadata-present"
  | "processing-failed";

export type ImageVariant = { image: Blob; width: number; height: number };

export type PreparedImage = ImageVariant & {
  sha256: string;
  display: ImageVariant;
  thumbnail: ImageVariant;
  colors: DominantColor[] | null;
};

export type ImagePreparationReply =
  | { ok: true; result: PreparedImage }
  | { ok: false; code: ImagePreparationErrorCode };
