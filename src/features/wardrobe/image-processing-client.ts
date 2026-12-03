import type { ImageVariant } from "./image-preparation-contract";
import { wardrobeColorPalette, type WardrobeColorKey } from "./color-palette";
import type { DominantColor } from "./dominant-colors";

const maxImageBytes = 4 * 1024 * 1024;
const allowedColorKeys = new Set<WardrobeColorKey>(
  wardrobeColorPalette.map(({ key }) => key),
);

export type BackgroundProcessingFailure =
  "rate-limited" | "output-too-large" | "no-subject" | "unavailable";

export class BackgroundProcessingError extends Error {
  constructor(readonly code: BackgroundProcessingFailure) {
    super(code);
    this.name = "BackgroundProcessingError";
  }
}

export type ProcessedImage = {
  display: ImageVariant;
  thumbnail: ImageVariant;
  colors: DominantColor[] | null;
};

function readVariant(
  form: FormData,
  field: "image" | "thumbnail",
  widthField: string,
  heightField: string,
  maxDimension: number,
): ImageVariant {
  const image = form.get(field);
  const width = Number(form.get(widthField));
  const height = Number(form.get(heightField));
  if (
    !(image instanceof Blob) ||
    image.type !== "image/webp" ||
    image.size === 0 ||
    image.size > maxImageBytes ||
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1 ||
    Math.max(width, height) > maxDimension
  ) {
    throw new BackgroundProcessingError("unavailable");
  }
  return { image, width, height };
}

function readColors(value: FormDataEntryValue | null): DominantColor[] | null {
  if (typeof value !== "string") {
    throw new BackgroundProcessingError("unavailable");
  }
  let colors: unknown;
  try {
    colors = JSON.parse(value);
  } catch {
    throw new BackgroundProcessingError("unavailable");
  }
  if (colors === null) return null;
  if (!Array.isArray(colors) || colors.length < 1 || colors.length > 3) {
    throw new BackgroundProcessingError("unavailable");
  }
  const parsed = colors.flatMap((entry): DominantColor[] => {
    if (!entry || typeof entry !== "object") return [];
    const color = entry as Record<string, unknown>;
    if (
      typeof color.paletteKey !== "string" ||
      !allowedColorKeys.has(color.paletteKey as WardrobeColorKey) ||
      typeof color.hex !== "string" ||
      !/^#[0-9a-f]{6}$/i.test(color.hex) ||
      typeof color.percentage !== "number" ||
      !Number.isFinite(color.percentage) ||
      color.percentage < 0 ||
      color.percentage > 100
    ) {
      return [];
    }
    return [
      {
        paletteKey: color.paletteKey as WardrobeColorKey,
        hex: color.hex,
        percentage: color.percentage,
      },
    ];
  });
  if (parsed.length !== colors.length) {
    throw new BackgroundProcessingError("unavailable");
  }
  return parsed;
}

export async function processImageOnServer(
  image: Blob,
  accessToken: string,
  signal?: AbortSignal,
): Promise<ProcessedImage> {
  let response: Response;
  try {
    response = await fetch("/api/items/process", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": image.type,
      },
      body: image,
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new BackgroundProcessingError("unavailable");
  }

  if (!response.ok) {
    let status: unknown;
    try {
      status = (await response.json()).status;
    } catch {
      status = null;
    }
    if (status === "rate-limited") {
      throw new BackgroundProcessingError("rate-limited");
    }
    if (status === "no-subject") {
      throw new BackgroundProcessingError("no-subject");
    }
    if (status === "output-too-large") {
      throw new BackgroundProcessingError("output-too-large");
    }
    throw new BackgroundProcessingError("unavailable");
  }

  let form: FormData;
  try {
    form = await response.formData();
  } catch {
    throw new BackgroundProcessingError("unavailable");
  }
  return {
    display: readVariant(form, "image", "width", "height", 1200),
    thumbnail: readVariant(
      form,
      "thumbnail",
      "thumbnailWidth",
      "thumbnailHeight",
      400,
    ),
    colors: readColors(form.get("colors")),
  };
}
